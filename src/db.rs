use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{SaltString, rand_core::OsRng},
};
use rusqlite::{Connection, Result, params};
use serde_json::{Value, json};

pub fn open(path: &str) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS users (
           name TEXT PRIMARY KEY, hash TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS messages (
           id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(name),
           author TEXT NOT NULL REFERENCES users(name), body TEXT NOT NULL,
           sent INTEGER NOT NULL DEFAULT (unixepoch())
         );
         CREATE INDEX IF NOT EXISTS history ON messages(room,id);
         CREATE TABLE IF NOT EXISTS attachments (
           message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
           name TEXT NOT NULL, image_type TEXT, data BLOB NOT NULL
         );",
    )?;
    Ok(db)
}

pub fn valid(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && name.chars().count() <= 64
        && !name.chars().any(char::is_control)
}

pub fn add_user(db: &Connection, user: &str, password: &str) -> Result<(), String> {
    if !valid(user) || password.trim().is_empty() || password.len() > 1024 {
        return Err(
            "Supply a username of 1–64 characters and a nonempty password up to 1024 bytes.".into(),
        );
    }
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map_err(|e| e.to_string())?
        .to_string();
    if db
        .execute(
            "INSERT OR IGNORE INTO users VALUES (?1,?2)",
            params![user, hash],
        )
        .map_err(|e| e.to_string())?
        == 0
    {
        return Err("That username already exists.".into());
    }
    Ok(())
}

pub fn authenticate(path: &str, user: &str, password: &str) -> bool {
    let hash = Connection::open(path).and_then(|db| {
        db.query_row("SELECT hash FROM users WHERE name=?1", [user], |r| {
            r.get::<_, String>(0)
        })
    });
    let Ok(hash) = hash else {
        // Keep unknown-user attempts comparable in cost to a bad password.
        let _ =
            Argon2::default().hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng));
        return false;
    };
    PasswordHash::new(&hash).is_ok_and(|h| {
        Argon2::default()
            .verify_password(password.as_bytes(), &h)
            .is_ok()
    })
}

pub fn enter(db: &Connection, room: &str) -> Result<String> {
    if !room.is_empty() {
        db.execute("INSERT OR IGNORE INTO rooms VALUES (?1)", [room])?;
        return Ok(room.into());
    }
    // Never join an existing room on a random name collision.
    loop {
        let id: String = db.query_row("SELECT lower(hex(randomblob(6)))", [], |row| row.get(0))?;
        let name = format!("{}-{}-{}", &id[..4], &id[4..8], &id[8..]);
        if db.execute("INSERT OR IGNORE INTO rooms VALUES (?1)", [&name])? == 1 {
            return Ok(name);
        }
    }
}

fn message(row: &rusqlite::Row) -> Result<Value> {
    Ok(
        json!({"id":row.get::<_, i64>(0)?, "user":row.get::<_, String>(1)?,
        "body":row.get::<_, String>(2)?, "time":row.get::<_, i64>(3)?}),
    )
}

fn history_message(row: &rusqlite::Row) -> Result<Value> {
    let mut value = message(row)?;
    if let Some(name) = row.get::<_, Option<String>>(4)? {
        value["file"] = json!({"name": name, "image": row.get::<_, Option<String>>(5)?,
            "size": row.get::<_, i64>(6)?});
    }
    Ok(value)
}

pub fn save(db: &Connection, room: &str, user: &str, body: &str) -> Result<Value> {
    db.query_row(
        "INSERT INTO messages(room,author,body) VALUES (?1,?2,?3)
        RETURNING id,author,body,sent",
        params![room, user, body],
        message,
    )
}

pub fn save_file(
    db: &mut Connection,
    room: &str,
    user: &str,
    body: &str,
    name: &str,
    image: Option<&str>,
    data: &[u8],
) -> Result<Value> {
    let tx = db.transaction()?;
    let mut message = save(&tx, room, user, body)?;
    tx.execute(
        "INSERT INTO attachments(message,name,image_type,data) VALUES (last_insert_rowid(),?1,?2,?3)",
        params![name, image, data],
    )?;
    tx.commit()?;
    message["file"] = json!({"name":name, "image":image, "size":data.len()});
    Ok(message)
}

pub fn download(db: &Connection, room: &str, id: i64) -> Result<Vec<u8>> {
    db.query_row(
        "SELECT data FROM attachments JOIN messages ON message=id WHERE room=?1 AND id=?2",
        params![room, id],
        |row| row.get(0),
    )
}

pub fn history(db: &Connection, room: &str, before: i64) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,author,body,sent,name,image_type,length(data)
        FROM messages LEFT JOIN attachments ON message=id
        WHERE room=?1 AND id<?2 ORDER BY id DESC LIMIT 51",
    )?;
    let mut rows = stmt
        .query_map(params![room, before], history_message)?
        .collect::<Result<Vec<_>>>()?;
    let more = rows.len() > 50;
    rows.truncate(50);
    rows.reverse();
    Ok(json!({"type":"history", "messages":rows, "more":more}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_is_ordered_paginated_and_room_scoped() {
        let db = open(":memory:").unwrap();
        db.execute("INSERT INTO users VALUES ('Sam','unused')", [])
            .unwrap();
        assert_eq!(enter(&db, "One").unwrap(), "One");
        assert_eq!(enter(&db, "One").unwrap(), "One");
        assert_eq!(enter(&db, "Two").unwrap(), "Two");
        assert_ne!(enter(&db, "").unwrap(), enter(&db, "").unwrap());
        for n in 1..=51 {
            save(&db, "One", "Sam", &n.to_string()).unwrap();
        }
        let newest = history(&db, "One", i64::MAX).unwrap();
        assert_eq!(newest["messages"][0]["body"], "2");
        assert_eq!(newest["messages"][49]["body"], "51");
        assert_eq!(newest["more"], true);
        let older = history(&db, "One", newest["messages"][0]["id"].as_i64().unwrap()).unwrap();
        assert_eq!(older["messages"][0]["body"], "1");
        assert_eq!(older["more"], false);
        assert_eq!(
            history(&db, "Two", i64::MAX).unwrap()["messages"],
            json!([])
        );
    }

    #[test]
    fn attachments_are_private_to_the_room_and_history_only_includes_metadata() {
        let mut db = open(":memory:").unwrap();
        db.execute("INSERT INTO users VALUES ('Sam','unused')", [])
            .unwrap();
        enter(&db, "One").unwrap();
        enter(&db, "Two").unwrap();
        let sent = save_file(
            &mut db,
            "One",
            "Sam",
            "hello",
            "photo.png",
            Some("image/png"),
            b"abc",
        )
        .unwrap();
        assert_eq!(
            sent["file"],
            json!({"name":"photo.png","image":"image/png","size":3})
        );
        assert_eq!(history(&db, "One", i64::MAX).unwrap()["messages"][0], sent);
        let id = sent["id"].as_i64().unwrap();
        assert_eq!(download(&db, "One", id).unwrap(), b"abc");
        assert!(matches!(
            download(&db, "Two", id),
            Err(rusqlite::Error::QueryReturnedNoRows)
        ));
    }

    #[test]
    fn accounts_survive_reopening_and_cannot_be_overwritten() {
        let file = std::env::temp_dir().join(format!(
            "jussy-{}.sqlite",
            SaltString::generate(&mut OsRng).as_str().replace('/', "_")
        ));
        let path = file.to_str().unwrap();
        let db = open(path).unwrap();
        add_user(&db, "Alex", "secret").unwrap();
        assert!(add_user(&db, "Alex", "other").is_err());
        assert!(add_user(&db, "", "password").is_err());
        assert!(add_user(&db, "Sam", "").is_err());
        enter(&db, "Studio").unwrap();
        save(&db, "Studio", "Alex", "hello").unwrap();
        drop(db);
        assert!(authenticate(path, "Alex", "secret"));
        assert!(!authenticate(path, "Alex", "other"));
        let db = open(path).unwrap();
        assert_eq!(
            history(&db, "Studio", i64::MAX).unwrap()["messages"][0]["body"],
            "hello"
        );
        drop(db);
        std::fs::remove_file(file).unwrap();
    }
}
