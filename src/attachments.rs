use crate::{App, Hub, db};
use axum::{
    extract::{Multipart, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde_json::json;
use std::sync::Arc;

fn session(app: &App, headers: &HeaderMap) -> Result<(String, u64), StatusCode> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    app.hub
        .lock()
        .unwrap()
        .sessions
        .get(token)
        .cloned()
        .ok_or(StatusCode::UNAUTHORIZED)
}

pub async fn upload(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    mut form: Multipart,
) -> Result<StatusCode, StatusCode> {
    let (room, id) = session(&app, &headers)?;
    let _permit = app
        .uploads
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut body = String::new();
    let mut file = None;
    while let Some(field) = form.next_field().await.map_err(|e| e.status())? {
        match field.name() {
            Some("body") => {
                body = field.text().await.map_err(|e| e.status())?;
                if body.chars().count() > 4000 {
                    return Err(StatusCode::BAD_REQUEST);
                }
            }
            Some("file") if file.is_none() => {
                let name = field.file_name().unwrap_or("").to_owned();
                if name.is_empty()
                    || name.len() > 1024
                    || name.contains(['/', '\\'])
                    || name.chars().any(char::is_control)
                {
                    return Err(StatusCode::BAD_REQUEST);
                }
                let image = field
                    .content_type()
                    .filter(|t| {
                        matches!(
                            *t,
                            "image/png"
                                | "image/jpeg"
                                | "image/gif"
                                | "image/webp"
                                | "image/avif"
                                | "image/bmp"
                        )
                    })
                    .map(str::to_owned);
                let bytes = field.bytes().await.map_err(|e| e.status())?;
                if bytes.len() > app.max_file_bytes {
                    return Err(StatusCode::PAYLOAD_TOO_LARGE);
                }
                file = Some((name, image, bytes));
            }
            _ => return Err(StatusCode::BAD_REQUEST),
        }
    }
    let (name, image, bytes) = file.ok_or(StatusCode::BAD_REQUEST)?;
    let state = app.clone();
    tokio::task::spawn_blocking(move || {
        let mut hub = state.hub.lock().unwrap();
        let Hub { db, rooms, .. } = &mut *hub;
        // The sender may have left while the file was in flight.
        let call = rooms.get(&room).ok_or(StatusCode::UNAUTHORIZED)?;
        let me = call.people.get(&id).ok_or(StatusCode::UNAUTHORIZED)?;
        let message = db::save_file(
            db,
            &room,
            &me.user,
            body.trim(),
            &name,
            image.as_deref(),
            &bytes,
        )
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        call.broadcast(json!({"type":"chat","id":id,"message":message}));
        Ok(StatusCode::CREATED)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

pub async fn download(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, StatusCode> {
    let (room, _) = session(&app, &headers)?;
    let bytes = tokio::task::spawn_blocking(move || {
        let db = rusqlite::Connection::open(&app.path)?;
        db::download(&db, &room, id)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    })?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    ))
}
