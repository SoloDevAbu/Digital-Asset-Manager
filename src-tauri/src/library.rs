use anyhow::{ensure, Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const DIRS: [&str; 6] = [
    "database",
    "originals",
    "thumbnails",
    "previews",
    "metadata",
    "backups",
];
const DB: &str = "database/catalog.sqlite";
const SCHEMA: &str = include_str!("../migrations/001.sql");

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: String,
    version: u32,
}

pub struct Library {
    pub root: PathBuf,
    pub db: Connection,
    pub view: Option<(crate::catalog::Query, Vec<i64>)>,
}

pub fn valid_name(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && name.len() <= 120
            && !name.ends_with('.')
            && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
            && !name.chars().any(char::is_control),
        "Enter a valid library name"
    );
    Ok(())
}

fn configure(db: &Connection) -> Result<()> {
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8192;")?;
    Ok(())
}

pub fn create(parent: &Path, name: &str) -> Result<Library> {
    let name = name.trim();
    valid_name(name)?;
    let root = parent.join(name);
    fs::create_dir(&root).context("Choose a new folder name in a writable location")?;
    for dir in DIRS {
        fs::create_dir(root.join(dir))?;
    }
    let mut db = Connection::open(root.join(DB))?;
    configure(&db)?;
    let tx = db.transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.execute("INSERT INTO libraries VALUES(1,?1,unixepoch())", [name])?;
    tx.commit()?;
    let file = fs::File::create_new(root.join("library.json"))?;
    serde_json::to_writer(
        file,
        &Manifest {
            format: "digital-asset-manager".into(),
            version: 1,
        },
    )?;
    Ok(Library {
        root,
        db,
        view: None,
    })
}

pub fn open(root: &Path) -> Result<Library> {
    ensure!(
        root.is_dir(),
        "Library unavailable. Reconnect its drive or choose another folder."
    );
    for dir in DIRS {
        let dir = root.join(dir);
        ensure!(
            dir.is_dir() && !dir.is_symlink(),
            "Missing or unsafe folder {}",
            dir.display()
        );
    }
    for file in [
        "library.json",
        DB,
        "database/catalog.sqlite-wal",
        "database/catalog.sqlite-shm",
        "database/catalog.sqlite-journal",
    ] {
        ensure!(
            !root.join(file).is_symlink(),
            "Linked library files are unsupported"
        );
    }
    let file = fs::File::open(root.join("library.json"))
        .context("Choose a folder containing library.json")?;
    ensure!(file.metadata()?.len() < 4096, "Invalid library manifest");
    let m: Manifest = serde_json::from_reader(file)?;
    ensure!(
        m.format == "digital-asset-manager" && m.version == 1,
        "Unknown library format"
    );
    let db = Connection::open_with_flags(root.join(DB), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .context("Cannot open catalog for writing")?;
    let id: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(
        id == 1145130289 && version == 1,
        "Unsupported database version. Keep the original and check backups."
    );
    configure(&db)?;
    db.execute_batch("BEGIN IMMEDIATE; ROLLBACK;")?;
    Ok(Library {
        root: root.to_owned(),
        db,
        view: None,
    })
}
