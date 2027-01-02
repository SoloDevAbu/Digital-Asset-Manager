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

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Storage {
    pub originals: u64,
    pub database: u64,
    pub thumbnails: u64,
    pub previews: u64,
    pub ai: u64,
    pub trash: u64,
    pub other: u64,
}
impl Storage {
    #[cfg(test)]
    pub fn total(&self) -> u64 {
        [
            self.originals,
            self.database,
            self.thumbnails,
            self.previews,
            self.ai,
            self.trash,
            self.other,
        ]
        .into_iter()
        .fold(0, u64::saturating_add)
    }
}

pub struct Library {
    pub manager: Option<crate::registry::Entry>,
    pub root: PathBuf,
    _lock: fs::File,
    pub db: Connection,
    pub revision: i64,
    pub view: Option<crate::catalog::View>,
    pub recent: crate::catalog::Recent,
}

pub(crate) fn portable(name: &str) -> Result<()> {
    let key = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        key.as_str(),
        "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        key.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    ensure!(
        !reserved
            && !name.trim().is_empty()
            && name.len() <= 240
            && !name.ends_with(['.', ' '])
            && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
            && !name.chars().any(char::is_control),
        "Invalid or reserved filename"
    );
    Ok(())
}
pub fn valid_name(name: &str) -> Result<()> {
    ensure!(
        !name.starts_with(".dam-copy-"),
        "Reserved transfer folder name"
    );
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
    use rusqlite::functions::FunctionFlags;
    db.create_scalar_function(
        "fold",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            Ok(ctx
                .get::<Option<String>>(0)?
                .unwrap_or_default()
                .to_lowercase())
        },
    )?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8192;")?;
    let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
    ensure!(
        mode.eq_ignore_ascii_case("wal"),
        "This storage does not support SQLite WAL"
    );
    Ok(())
}

pub fn create(parent: &Path, name: &str) -> Result<Library> {
    let name = name.trim();
    valid_name(name)?;
    portable(name)?;
    for dir in parent.canonicalize()?.ancestors() {
        ensure!(
            !dir.join("library.json").try_exists()?
                && !dir.join(DB).try_exists()?
                && !dir.join(crate::storage::BACKUP_MARKER).try_exists()?,
            "Choose a location outside existing libraries"
        );
    }
    let root = parent.join(name);
    fs::create_dir(&root).context("Choose a new folder name in a writable location")?;
    for dir in DIRS {
        fs::create_dir(root.join(dir))?;
    }
    let lock = lock_library(&root)?;
    let mut db = Connection::open(root.join(DB))?;
    configure(&db)?;
    let tx = db.transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.execute_batch(include_str!("../migrations/002.sql"))?;
    tx.execute_batch(include_str!("../migrations/003.sql"))?;
    migrate_org(&tx)?;
    crate::discovery::install(&tx)?;
    tx.execute_batch(include_str!("../migrations/007.sql"))?;
    tx.execute_batch(include_str!("../migrations/008.sql"))?;
    tx.execute_batch(include_str!("../migrations/009.sql"))?;
    tx.execute_batch(include_str!("../migrations/010.sql"))?;
    tx.execute_batch(include_str!("../migrations/011.sql"))?;
    tx.execute_batch(include_str!("../migrations/012.sql"))?;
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
        manager: None,
        root,
        db,
        revision: 0,
        view: None,
        recent: Default::default(),
        _lock: lock,
    })
}

pub fn open(root: &Path) -> Result<Library> {
    #[cfg(feature = "bench-ui")]
    let start = std::time::Instant::now();
    ensure!(
        root.is_dir(),
        "Library unavailable. Reconnect its drive or choose another folder."
    );
    for dir in DIRS {
        let dir = root.join(dir);
        ensure!(
            dir.is_dir() && !crate::storage::linked(&dir),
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
            !crate::storage::linked(&root.join(file)),
            "Linked library files are unsupported"
        );
    }
    crate::registry::identity(root).context("Choose a folder containing a valid library.json")?;
    ensure!(
        !root.metadata()?.permissions().readonly()
            && !root.join(DB).metadata()?.permissions().readonly(),
        "Read-only library. Reconnect with write access."
    );
    let lock = lock_library(root).context("Cannot acquire a writable library lock")?;
    #[cfg(feature = "bench-ui")]
    let validated = start.elapsed();
    let mut db = writer(root)?;
    #[cfg(feature = "bench-ui")]
    let connected = start.elapsed();
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 12 {
        let tx = db.transaction()?;
        if version == 1 {
            tx.execute_batch(include_str!("../migrations/002.sql"))?;
        }
        if version < 3 {
            tx.execute_batch(include_str!("../migrations/003.sql"))?;
        }
        if version < 4 {
            migrate_org(&tx)?;
        }
        if version < 5 {
            crate::discovery::install(&tx)?;
        } else if version < 6 {
            tx.execute_batch(include_str!("../migrations/006.sql"))?;
        }
        if version < 7 {
            tx.execute_batch(include_str!("../migrations/007.sql"))?;
        }
        if version < 8 {
            tx.execute_batch(include_str!("../migrations/008.sql"))?;
        }
        if version < 9 {
            tx.execute_batch(include_str!("../migrations/009.sql"))?;
        }
        if version < 10 {
            tx.execute_batch(include_str!("../migrations/010.sql"))?;
        }
        if version < 11 {
            tx.execute_batch(include_str!("../migrations/011.sql"))?;
        }
        tx.execute_batch(include_str!("../migrations/012.sql"))?;
        tx.commit()?;
    }
    crate::storage::recover(root, &db)?;
    db.execute_batch("BEGIN IMMEDIATE; ROLLBACK;")?;
    #[cfg(feature = "bench-ui")]
    if std::env::var_os("DAM_RESOURCE_TRACE").is_some() {
        println!(
            "OPEN validate_us={} connect_us={} recovery_us={}",
            validated.as_micros(),
            (connected - validated).as_micros(),
            (start.elapsed() - connected).as_micros()
        );
    }
    Ok(Library {
        manager: None,
        root: root.to_owned(),
        db,
        revision: 0,
        view: None,
        recent: Default::default(),
        _lock: lock,
    })
}

pub fn inactive_lock(root: &Path) -> Result<Option<fs::File>> {
    let path = root.join("database/.dam-lock");
    ensure!(!crate::storage::linked(&path), "Invalid lock file");
    let Ok(file) = fs::File::open(path) else {
        return Ok(None);
    };
    file.try_lock()
        .context("Close the library in other windows first")?;
    Ok(Some(file))
}

fn lock_library(root: &Path) -> Result<fs::File> {
    let path = root.join("database/.dam-lock");
    ensure!(!crate::storage::linked(&path), "Invalid lock file");
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    lock.try_lock().context("This library is already in use")?;
    Ok(lock)
}
pub fn writer(root: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(root.join(DB), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .context("Cannot open catalog for writing")?;
    let id: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(
        id == 1145130289 && matches!(version, 1..=12),
        "Unsupported catalog"
    );
    configure(&db)?;
    Ok(db)
}

pub fn clean_name(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

// Callers populate a temporary set of affected asset IDs. Match FTS rows
// through positions (archived rows are keyed directly by asset).
pub fn sync_tags(db: &Connection) -> Result<()> {
    for (table, keys) in [("search","SELECT p.pos+1 FROM affected x CROSS JOIN positions p ON p.asset=x.id AND p.ordering='added'"),("archived","SELECT id FROM affected")] {
        db.execute_batch(&format!("UPDATE {table} SET tags=(SELECT group_concat(t.name,' ') FROM asset_tags at JOIN tags t ON at.tag=t.id WHERE at.asset={table}.asset) WHERE rowid IN ({keys});"))?;
    }
    db.execute("DELETE FROM affected", [])?;
    Ok(())
}
fn migrate_org(db: &Connection) -> Result<()> {
    db.execute_batch(include_str!("../migrations/004.sql"))?;
    db.execute_batch("CREATE TEMP TABLE affected(id INTEGER PRIMARY KEY);")?;
    // Keyset iteration keeps upgrades bounded, including legacy case variants.
    let mut cursor = None::<i64>;
    loop {
        let batch=db.prepare("SELECT id,name FROM tags WHERE id>coalesce(?,-9223372036854775808) ORDER BY id LIMIT 512")?
            .query_map([cursor],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if batch.is_empty() {
            break;
        }
        for (id, name) in batch {
            cursor = Some(id);
            let key = clean_name(&name).to_lowercase();
            if db.execute(
                "UPDATE OR IGNORE tags SET normalized=? WHERE id=?",
                rusqlite::params![key, id],
            )? == 0
            {
                db.execute(
                    "INSERT OR IGNORE INTO affected SELECT asset FROM asset_tags WHERE tag=?",
                    [id],
                )?;
                db.execute("INSERT OR IGNORE INTO asset_tags SELECT asset,(SELECT id FROM tags WHERE normalized=?) FROM asset_tags WHERE tag=?",rusqlite::params![key,id])?;
                db.execute("DELETE FROM tags WHERE id=?", [id])?;
            }
        }
    }
    sync_tags(db)?;
    db.execute_batch("DROP TABLE affected;")?;
    Ok(())
}
