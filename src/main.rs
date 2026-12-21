mod attachments;
mod db;

use axum::{
    Router,
    extract::{
        DefaultBodyLimit, MatchedPath, Request, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{Mutex as AsyncMutex, Semaphore, mpsc},
    time::timeout,
};
use tower_http::{
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};
use tracing::{debug, error, info, warn};
use tracing_subscriber::{filter::Targets, prelude::*};

type Error = Box<dyn std::error::Error>;
type Sender = mpsc::Sender<Value>;
type Party = Arc<AsyncMutex<Option<String>>>;

struct App {
    path: String,
    max_file_bytes: usize,
    uploads: Semaphore,
    turn_host: String,
    turn_key: hmac::Key,
    origin: String,
    party_base: String,
    client: reqwest::Client,
    auth_slots: Arc<Semaphore>,
    hub: Mutex<Hub>,
}

impl App {
    // Coturn's TURN REST authentication uses an expiring username and HMAC-SHA1.
    fn ice_servers(&self, id: u64) -> Value {
        let expires = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 86400;
        let username = format!("{expires}:{id}");
        let credential = STANDARD.encode(hmac::sign(&self.turn_key, username.as_bytes()).as_ref());
        let host = &self.turn_host;
        json!([
            { "urls": [format!("stun:{host}:3478")] },
            {
                "urls": [format!("turn:{host}:3478?transport=udp"), format!("turn:{host}:3478?transport=tcp")],
                "username": username, "credential": credential
            }
        ])
    }
}

struct Hub {
    db: rusqlite::Connection,
    rooms: HashMap<String, Room>,
    next_id: u64,
    sessions: HashMap<String, (String, u64)>,
}

#[derive(Default)]
struct Room {
    people: HashMap<u64, Person>,
    party: Party,
}

struct Person {
    user: String,
    media: Media,
    tx: Sender,
}

impl Room {
    fn broadcast(&self, event: Value) {
        for (id, p) in &self.people {
            if p.tx.try_send(event.clone()).is_err() {
                warn!(peer = id, "Dropped broadcast to unavailable peer");
            }
        }
    }
}

#[derive(Deserialize)]
struct Login {
    user: String,
    password: String,
    #[serde(default)]
    room: String,
    media: Media,
}

#[derive(Deserialize, serde::Serialize, Clone, Copy)]
struct Media {
    mic: bool,
    camera: bool,
    screen: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Event {
    Chat { body: String },
    History { before: Option<i64> },
    Signal { to: u64, data: Value },
    Media { media: Media },
    Party,
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    let level = env::var("JUSSY_LOG")
        .unwrap_or_else(|_| "info".into())
        .parse::<tracing::level_filters::LevelFilter>()?;
    tracing_subscriber::registry()
        .with(Targets::new().with_target("jussy", level))
        .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
        .init();
    let path = env::var("DATABASE")?;
    let db = db::open(&path)?;
    if let Some(command) = env::args().nth(1) {
        if command != "add-user" {
            return Err("Unknown command".into());
        }
        let name = env::args().nth(2).ok_or("Missing username")?;
        let mut password = String::new();
        std::io::stdin().read_line(&mut password)?;
        db::add_user(&db, &name, password.trim_end_matches(['\n', '\r']))?;
        println!("Added {name}");
        return Ok(());
    }

    let max_file_bytes = env::var("MAX_FILE_MB")
        .unwrap_or_else(|_| "10".into())
        .parse::<usize>()?
        .checked_mul(1024 * 1024)
        .filter(|n| *n > 0 && *n < 1_000_000_000)
        .ok_or("MAX_FILE_MB must be positive and fit in a SQLite blob")?;
    let secret = std::fs::read_to_string(
        env::var("TURN_SECRET_FILE").unwrap_or_else(|_| "/relay/secret".into()),
    )?;
    if secret.trim().len() < 32 {
        return Err("TURN secret is missing or incomplete".into());
    }
    let state = Arc::new(App {
        path,
        max_file_bytes,
        uploads: Semaphore::new(4),
        turn_host: env::var("TURN_HOST")?,
        turn_key: hmac::Key::new(
            hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
            secret.trim().as_bytes(),
        ),
        origin: env::var("PUBLIC_ORIGIN").unwrap_or_default(),
        party_base: env::var("WPARTY_URL")?.trim_end_matches('/').into(),
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(16))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        auth_slots: Arc::new(Semaphore::new(2)),
        hub: Mutex::new(Hub {
            db,
            rooms: HashMap::new(),
            next_id: 0,
            sessions: HashMap::new(),
        }),
    });
    let app = Router::new()
        .route("/_/live", get(upgrade))
        .route("/_/attachments", post(attachments::upload)
            .layer(DefaultBodyLimit::max(max_file_bytes + 32 * 1024)))
        .route("/_/attachments/{id}", get(attachments::download))
        .route_layer(middleware::from_fn(log_request))
        .nest_service("/_/assets", ServeDir::new("public"))
        .route_service("/", ServeFile::new("public/index.html"))
        .route_service("/{room}", ServeFile::new("public/index.html"))
        .layer(SetResponseHeaderLayer::overriding(header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")))
        .layer(SetResponseHeaderLayer::overriding(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind(env::var("LISTEN")?).await?;
    info!(address = %listener.local_addr()?, max_file_bytes, "Jussy listening");
    axum::serve(listener, app).await?;
    Ok(())
}

// Log route templates only. URLs and headers may contain private information.
async fn log_request(path: MatchedPath, request: Request, next: Next) -> Response {
    let started = Instant::now();
    let method = request.method().clone();
    let response = next.run(request).await;
    let status = response.status();
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let route = path.as_str();
    if status.is_server_error() {
        error!(%method, route, %status, elapsed_ms, "Request failed");
    } else if status.is_client_error() {
        warn!(%method, route, %status, elapsed_ms, "Request rejected");
    } else {
        info!(%method, route, %status, elapsed_ms, "Request completed");
    }
    response
}

async fn upgrade(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let host = headers
        .get("host")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    let origin = headers
        .get("origin")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    let allowed = if app.origin.is_empty() {
        origin == format!("http://{host}") || origin == format!("https://{host}")
    } else {
        origin == app.origin
    };
    if !allowed {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(65536)
        .max_frame_size(65536)
        .on_upgrade(move |socket| session(socket, app))
}

async fn login(
    socket: &mut WebSocket,
    app: &App,
    tx: Sender,
) -> Result<(String, u64, String), &'static str> {
    let Some(Ok(Message::Text(raw))) = socket.recv().await else {
        return Err("Connection closed.");
    };
    let Login {
        user,
        password,
        room,
        media,
    } = serde_json::from_str(&raw).map_err(|_| "Invalid request.")?;
    if (!room.is_empty() && !db::valid(&room)) || matches!(room.as_str(), "." | "..") {
        return Err("Choose a different room name.");
    }
    if !db::valid(&user) || password.len() > 1024 {
        return Err("Check your room name and credentials.");
    }
    let permit = app.auth_slots.clone().acquire_owned().await.unwrap();
    let path = app.path.clone();
    let name = user.clone();
    let ok = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        db::authenticate(&path, &name, &password)
    })
    .await
    .unwrap_or(false);
    if !ok {
        return Err("Incorrect username or password.");
    }

    // Only an active socket can authorize attachment transfers for its room.
    let mut random = [0; 32];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| "Session unavailable.")?;
    let token = STANDARD.encode(random);
    let mut hub = app.hub.lock().unwrap();
    let room = db::enter(&hub.db, &room).map_err(|_| "Room unavailable.")?;
    hub.next_id += 1;
    let id = hub.next_id;
    let call = hub.rooms.entry(room.clone()).or_default();
    let peers: Vec<_> = call
        .people
        .iter()
        .map(|(id, p)| json!({"id":id,"user":p.user,"media":p.media}))
        .collect();
    tx.try_send(
        json!({"type":"joined","room":room,"id":id,"peers":peers,"ice":app.ice_servers(id),
            "token":token,"maxFileBytes":app.max_file_bytes}),
    )
    .unwrap();
    call.broadcast(json!({"type":"enter","id":id,"user":user,"media":media}));
    call.people.insert(id, Person { user, media, tx });
    info!(peer = id, participants = call.people.len(), "Joined room");
    hub.sessions.insert(token.clone(), (room.clone(), id));
    Ok((room, id, token))
}

async fn session(mut socket: WebSocket, app: Arc<App>) {
    let (tx, mut rx) = mpsc::channel(128);
    let (name, id, token) = match timeout(
        Duration::from_secs(20),
        login(&mut socket, &app, tx.clone()),
    )
    .await
    {
        Ok(Ok(pair)) => pair,
        Ok(Err(message)) => {
            warn!(reason = message, "Sign-in failed");
            let _ = socket
                .send(Message::Text(
                    json!({"type":"error","message":message}).to_string().into(),
                ))
                .await;
            return;
        }
        Err(_) => {
            warn!("Sign-in timed out");
            return;
        }
    };
    let mut tick = tokio::time::interval(Duration::from_secs(20));
    let mut alive = true;
    loop {
        let outgoing = tokio::select! {
            item = socket.recv() => {
                match item {
                    Some(Ok(Message::Text(s))) => {
                        let Ok(event) = serde_json::from_str(&s) else { continue };
                        let history = matches!(event, Event::History { .. });
                        if let Err(err) = handle(&app,&name,id,event) {
                            error!(peer = id, code = ?err.sqlite_error_code(), "Chat database operation failed");
                            let _ = tx.try_send(json!({"type":"error","history":history,"message":"Could not access chat history."}));
                        }
                    }
                    Some(Ok(Message::Pong(_))) => alive = true,
                    Some(Ok(Message::Ping(_))) => (),
                    Some(Err(_)) => {
                        warn!(peer = id, "WebSocket receive failed");
                        break;
                    }
                    _ => break,
                }
                continue;
            }
            Some(value) = rx.recv() => Message::Text(value.to_string().into()),
            _ = tick.tick() => {
                if !alive {
                    warn!(peer = id, "Heartbeat timed out");
                    break;
                }
                alive = false;
                Message::Ping(Default::default())
            }
        };
        if !matches!(
            timeout(Duration::from_secs(10), socket.send(outgoing)).await,
            Ok(Ok(()))
        ) {
            warn!(peer = id, "WebSocket send failed or timed out");
            break;
        }
    }
    let mut hub = app.hub.lock().unwrap();
    hub.sessions.remove(&token);
    let call = hub.rooms.get_mut(&name).unwrap();
    call.people.remove(&id);
    info!(peer = id, participants = call.people.len(), "Left room");
    call.broadcast(json!({"type":"leave","id":id}));
    if call.people.is_empty() {
        hub.rooms.remove(&name);
    }
}

fn handle(app: &Arc<App>, name: &str, id: u64, event: Event) -> rusqlite::Result<()> {
    let mut hub = app.hub.lock().unwrap();
    let Hub { db, rooms, .. } = &mut *hub;
    let call = rooms.get_mut(name).unwrap();
    let me = call.people.get_mut(&id).unwrap();
    match event {
        Event::Chat { body } => {
            let body = body.trim();
            if !body.is_empty() && body.chars().count() <= 4000 {
                let message = db::save(db, name, &me.user, body)?;
                debug!(peer = id, "Chat message saved");
                call.broadcast(json!({"type":"chat","id":id,"message":message}));
            }
        }
        Event::History { before } => {
            let history = db::history(db, name, before.unwrap_or(i64::MAX))?;
            debug!(
                peer = id,
                earlier = before.is_some(),
                "Chat history requested"
            );
            let _ = me.tx.try_send(history);
        }
        Event::Signal { to, data } => {
            if let Some(peer) = call.people.get(&to) {
                let _ = peer
                    .tx
                    .try_send(json!({"type":"signal","id":id,"data":data}));
            }
        }
        Event::Media { media } => {
            me.media = media;
            call.broadcast(json!({"type":"media","id":id,"media":media}));
        }
        Event::Party => {
            tokio::spawn(party(app.clone(), call.party.clone(), me.tx.clone()));
        }
    }
    Ok(())
}

// The first click creates a session. Concurrent clicks wait for the same URL.
// The cache belongs to the active call, so an empty room drops it.
async fn party(app: Arc<App>, shared: Party, tx: Sender) {
    let mut link = shared.lock().await;
    if link.is_none() {
        let response = app
            .client
            .post(format!("{}/api/createRoom", app.party_base))
            .json(&json!({}))
            .send()
            .await
            .and_then(|r| r.error_for_status());
        if let Ok(response) = response
            && let Ok(body) = response.json::<Value>().await
            && let Some(key) = body["name"].as_str()
            && !key.is_empty()
            && key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            *link = Some(format!("{}/s/{key}", app.party_base));
            info!("Wparty session created");
        } else {
            warn!("Wparty session creation failed");
        }
    }
    let _ = tx.send(json!({"type":"party","url":*link})).await;
}
