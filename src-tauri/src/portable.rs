//! Explicit operations under the active library lock and task lease. No
//! inactive catalog is opened to populate the manager.
pub use crate::library::Storage;
use crate::{
    library::{self, Library},
    organization::{batch, export},
    registry, storage,
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection,
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        Arc,
    },
    time::Instant,
};

pub(crate) mod backup;
#[cfg(test)]
mod tests;

fn check(cancel: &AtomicBool) -> Result<()> {
    ensure!(!cancel.load(Relaxed), "Library operation cancelled");
    Ok(())
}

struct Meter<'a> {
    cancel: &'a AtomicBool,
    send: &'a dyn Fn(u64, u64),
    last: Instant,
    done: u64,
    total: u64,
}
impl<'a> Meter<'a> {
    fn new(cancel: &'a AtomicBool, send: &'a dyn Fn(u64, u64)) -> Self {
        Self {
            cancel,
            send,
            last: Instant::now(),
            done: 0,
            total: 0,
        }
    }
    fn tick(&mut self, n: u64) {
        self.done = self.done.saturating_add(n);
        if self.last.elapsed().as_millis() >= 100 {
            (self.send)(self.done, self.total);
            self.last = Instant::now();
        }
    }
    fn advance(&mut self, n: u64) -> Result<()> {
        ensure!(self.done.checked_add(n).is_some(), "Library too large");
        self.tick(n);
        check(self.cancel)
    }
}

// Keep all traversals bounded even on malformed libraries. Never follow
// symlinks or reparse points. Files outside managed directories stay put.
fn walk(
    root: &Path,
    cancel: &AtomicBool,
    mut visit: impl FnMut(&str, &Path, Option<u64>) -> Result<()>,
) -> Result<()> {
    storage::folder(root)?;
    for dir in library::DIRS {
        let base = root.join(dir);
        storage::folder(&base)?;
        for item in walkdir::WalkDir::new(&base)
            .follow_root_links(false)
            .max_open(33)
        {
            check(cancel)?;
            let entry = item?;
            let path = entry.path();
            ensure!(
                entry.depth() <= 32 && !storage::linked(path),
                "Linked or deeply nested library entries are unsupported"
            );
            let meta = path.symlink_metadata()?;
            ensure!(
                meta.is_file() || meta.is_dir(),
                "Unexpected special file in library"
            );
            visit(dir, path, meta.is_file().then_some(meta.len()))?;
        }
    }
    Ok(())
}

fn cancellable<T>(
    db: &mut Connection,
    cancel: &Arc<AtomicBool>,
    f: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let stop = cancel.clone();
    crate::progress::scoped(
        db,
        |db| db,
        4096,
        false,
        move || stop.load(Relaxed),
        |db| {
            let result = f(db)?;
            check(cancel)?;
            Ok(result)
        },
    )
}

pub fn measure(
    lib: &mut Library,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(u64, u64),
) -> Result<Storage> {
    current(lib)?;
    let mut meter = Meter::new(cancel, &progress);
    let mut sizes = Storage::default();
    let manifest = lib.root.join("library.json");
    ensure!(!storage::linked(&manifest), "Invalid manifest");
    sizes.other = manifest.metadata()?.len();
    walk(&lib.root, cancel, |dir, _, len| {
        let category = match dir {
            "database" => &mut sizes.database,
            "originals" => &mut sizes.originals,
            "thumbnails" => &mut sizes.thumbnails,
            "previews" => &mut sizes.previews,
            _ => &mut sizes.other,
        };
        let bytes = len.unwrap_or(0);
        meter.advance(bytes)?;
        *category += bytes;
        Ok(())
    })?;
    // AI data lives in SQLite. Count only those B-trees, once. Physical
    // journals, free pages and shared catalog structures remain in database.
    cancellable(&mut lib.db, cancel, |db| {
        let ai: u64 = db.query_row(
            "SELECT coalesce(sum(d.pgsize),0) FROM main.sqlite_schema t CROSS JOIN dbstat('main') d
             WHERE t.tbl_name GLOB 'ai_*' AND t.rootpage>0 AND d.name=t.name",
            [],
            |r| r.get(0),
        )?;
        sizes.ai = ai.min(sizes.database);
        sizes.database -= sizes.ai;
        let trash:u64=db.query_row(
            "SELECT coalesce(sum(a.bytes),0) FROM assets a JOIN managed m ON m.asset=a.id WHERE a.trashed=1",[],|r|r.get(0))?;
        sizes.trash = trash.min(sizes.originals);
        sizes.originals -= sizes.trash;
        Ok(())
    })?;
    current(lib)?;
    Ok(sizes)
}

pub fn clean(
    lib: &mut Library,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(u64, u64),
) -> Result<()> {
    let used = |lib: &Library| {
        lib.db
            .query_row("SELECT bytes FROM cache_usage WHERE id=1", [], |r| {
                r.get::<_, u64>(0)
            })
    };
    let total = used(lib)?;
    let mut meter = Meter::new(cancel, &progress);
    meter.total = total;
    loop {
        check(cancel)?;
        current(lib)?;
        storage::folder(&lib.root.join("thumbnails"))?;
        let done = lib.trim_step(0, 64)?;
        meter.advance(total.saturating_sub(used(lib)?).saturating_sub(meter.done))?;
        if done {
            return Ok(());
        }
    }
}

const DB: &str = "database/catalog.sqlite";
fn sidecar(root: &Path, path: &Path) -> bool {
    path.parent() == Some(root.join("database").as_path())
        && matches!(
            path.file_name().and_then(|n| n.to_str()),
            Some(
                "catalog.sqlite"
                    | "catalog.sqlite-wal"
                    | "catalog.sqlite-shm"
                    | "catalog.sqlite-journal"
                    | ".dam-lock"
            )
        )
}

fn preflight(needed: u64, available: u64) -> Result<()> {
    export::room(needed.saturating_add(16 << 20), available)
}

fn snapshot(db: &Connection, stage: &Path, meter: &mut Meter) -> Result<()> {
    fs::create_dir(stage.join("database"))?;
    fs::File::create_new(stage.join(DB))?;
    let mut out = Connection::open(stage.join(DB))?;
    // Pin the WAL snapshot across incremental backup steps, even if another
    // indexer commits to the source between steps. No raw sidecar copies.
    let read = db.unchecked_transaction()?;
    let page_size: u64 = read.query_row("PRAGMA page_size", [], |r| r.get(0))?;
    let pages: u64 = read.query_row("PRAGMA page_count", [], |r| r.get(0))?;
    meter.total = meter
        .total
        .checked_add(pages * page_size)
        .context("Library too large")?;
    preflight(meter.total, fs2::available_space(stage)?)?;
    (meter.send)(0, meter.total);
    let backup = Backup::new(&read, &mut out)?;
    loop {
        check(meter.cancel)?;
        let done = match backup.step(128)? {
            StepResult::Done => true,
            StepResult::More => false,
            _ => bail!("Catalog busy, retry after other operations finish"),
        };
        let p = backup.progress();
        let copied = (p.pagecount - p.remaining) as u64 * page_size;
        meter.advance(
            copied
                .checked_sub(meter.done)
                .context("Snapshot restarted")?,
        )?;
        if done {
            break;
        }
    }
    Ok(())
}

pub(crate) fn digest(
    path: &Path,
    cancel: &AtomicBool,
    mut advance: impl FnMut(u64),
) -> Result<String> {
    ensure!(
        !storage::linked(path) && path.symlink_metadata()?.is_file(),
        "Expected a regular file"
    );
    let mut input = fs::File::open(path)?;
    let mut buffer = vec![0u8; 65536];
    let mut hash = Sha256::new();
    loop {
        check(cancel)?;
        let n = input.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        advance(n as u64);
    }
    Ok(storage::hex(hash))
}

fn transfer(
    src: &Path,
    dest: &Path,
    len: u64,
    buffer: &mut [u8],
    meter: &mut Meter,
) -> Result<String> {
    storage::folder(dest.parent().context("Missing parent")?)?;
    let mut input = fs::File::open(src)?;
    let before = input.metadata()?;
    ensure!(before.is_file() && before.len() == len, "Source changed");
    let mut output = fs::File::create_new(dest)?;
    let mut digest = Sha256::new();
    let mut left = len;
    while left > 0 {
        let chunk = &mut buffer[..left.min(65536) as usize];
        input.read_exact(chunk)?;
        output.write_all(chunk)?;
        digest.update(&*chunk);
        left -= chunk.len() as u64;
        meter.advance(chunk.len() as u64)?;
    }
    let after = input.metadata()?;
    ensure!(
        after.len() == len && before.modified().ok() == after.modified().ok(),
        "Source changed during copy"
    );
    // Match source mtimes for cached previews, including on Windows.
    if let Ok(time) = before.modified() {
        output.set_modified(time)?;
    }
    output.sync_all()?;
    drop(output);
    let mut file = fs::File::open(dest)?;
    let mut proof = Sha256::new();
    loop {
        check(meter.cancel)?;
        let n = file.read(buffer)?;
        if n == 0 {
            break;
        }
        proof.update(&buffer[..n]);
    }
    let hash = storage::hex(proof);
    ensure!(
        hash == storage::hex(digest),
        "Copied file verification failed"
    );
    Ok(hash)
}

fn payload(lib: &Library, stage: &Path, db: &Connection, meter: &mut Meter) -> Result<()> {
    // A disk-backed temporary inventory detects case collisions even on a
    // case-sensitive destination and joins actual copies to catalog digests.
    db.execute_batch(
        "PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-2048;
        CREATE TEMP TABLE proofs(key TEXT PRIMARY KEY,path TEXT,digest TEXT,bytes INTEGER) WITHOUT ROWID;",
    )?;
    let tx = db.unchecked_transaction()?;
    let mut add = tx.prepare("INSERT INTO temp.proofs VALUES (?,?,?,?)")?;
    let mut buffer = vec![0; 65536];
    walk(&lib.root, meter.cancel, |_, src, len| {
        if sidecar(&lib.root, src) {
            return Ok(());
        }
        batch::portable(
            src.file_name()
                .and_then(|n| n.to_str())
                .context("Invalid filename")?,
        )?;
        let rel = src.strip_prefix(&lib.root)?;
        let path = rel.to_str().context("Invalid path")?.replace('\\', "/");
        let dest = stage.join(rel);
        ensure!(
            !sidecar(&lib.root, &lib.root.join(path.to_ascii_lowercase())),
            "Conflicting catalog filename"
        );
        let digest = if let Some(bytes) = len {
            Some(transfer(src, &dest, bytes, &mut buffer, meter)?)
        } else {
            if path != "database" {
                fs::create_dir(&dest)?;
            }
            None
        };
        add.execute(rusqlite::params![path.to_lowercase(), path, digest, len])
            .context("Cannot verify file list. Check free space and case conflicts")?;
        Ok(())
    })?;
    check_proofs(&tx, meter.cancel)
}

// The same join protects transfers and backup inventories, including Trash.
fn check_proofs(tx: &Connection, cancel: &AtomicBool) -> Result<()> {
    let mut assets = tx.prepare(
        "SELECT m.digest,m.ext,a.path,v.path,v.digest,v.bytes=a.bytes FROM managed m
        JOIN assets a ON a.id=m.asset LEFT JOIN temp.proofs v ON v.key=lower(a.path)",
    )?;
    let mut rows = assets.query([])?;
    while let Some(r) = rows.next()? {
        check(cancel)?;
        let digest: String = r.get(0)?;
        let path = storage::relative(&digest, &r.get::<_, String>(1)?)?;
        ensure!(
            r.get::<_, String>(2)? == path
                && r.get::<_, Option<String>>(3)?.as_ref() == Some(&path)
                && r.get::<_, Option<String>>(4)?.as_ref() == Some(&digest)
                && r.get::<_, bool>(5)?,
            "Missing or modified managed original"
        );
    }
    // A managed-only join misses orphaned rows and legacy preview JPEGs.
    // The latter can be the only surviving pixels, including in Trash.
    ensure!(
        !tx.prepare(
            "SELECT 1 FROM assets a WHERE
              (a.preview<0 AND a.preview<>-a.id)
              OR ((a.preview<0 OR a.path GLOB 'originals/??/*')
               AND NOT EXISTS (SELECT 1 FROM managed m WHERE m.asset=a.id))
              OR (a.preview>=0 AND NOT EXISTS (
                SELECT 1 FROM temp.proofs v
                WHERE v.key='previews/'||a.preview||'.jpg' AND v.path=v.key AND v.bytes>0
              )) LIMIT 1"
        )?
        .exists([])?,
        "Missing or inconsistent managed file reference or legacy preview. Run Library Health."
    );
    Ok(())
}

#[cfg(unix)]
fn publish(stage: &Path, dest: &Path) -> Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, stage, CWD, dest, RenameFlags::NOREPLACE)?;
    Ok(())
}
#[cfg(windows)]
fn publish(stage: &Path, dest: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (from, to) = (wide(stage), wide(dest));
    // SAFETY: Both local, NUL-terminated UTF-16 paths live through this
    // synchronous call. MoveFileW rejects existing destinations.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

fn sync_dir(root: &Path) -> Result<()> {
    #[cfg(unix)]
    fs::File::open(root)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = root;
    Ok(())
}

// TempDir normally deletes by pathname on drop. If a removable drive
// disappears or is replaced, never publish or remove an unrelated folder
// that happens to occupy the old path.
struct Stage {
    dir: tempfile::TempDir,
    key: String,
}

impl Stage {
    fn new(parent: &Path, prefix: &str) -> Result<Self> {
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }

        let mut dir = builder.prefix(prefix).tempdir_in(parent)?;
        dir.disable_cleanup(true);
        let key = registry::file_id(dir.path())?;
        Ok(Self { dir, key })
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    fn attached(&self) -> Result<()> {
        storage::folder(self.path())?;
        ensure!(
            registry::file_id(self.path())? == self.key,
            "Staging directory changed"
        );
        Ok(())
    }

    fn sync(&self, cancel: &AtomicBool) -> Result<()> {
        self.attached()?;
        #[cfg(unix)]
        for entry in walkdir::WalkDir::new(self.path())
            .follow_root_links(false)
            .contents_first(true)
            .max_open(36)
        {
            check(cancel)?;
            let entry = entry?;
            if entry.file_type().is_dir() {
                storage::folder(entry.path())?;
                sync_dir(entry.path())?;
            }
        }
        check(cancel)
    }

    fn publish(self, target: &Path) -> Result<()> {
        self.attached()?;
        let parent = target.parent().context("Missing destination parent")?;
        publish(self.path(), target)?;
        sync_dir(parent)
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        if self.attached().is_ok() {
            self.dir.disable_cleanup(false);
        }
    }
}

fn current(lib: &Library) -> Result<String> {
    storage::folder(&lib.root)?;
    let id = registry::identity(&lib.root)?.context("Reopen this library before copying")?;
    if let Some(entry) = &lib.manager {
        ensure!(
            entry.id == id && lib.root.canonicalize()? == entry.path,
            "Library location changed"
        );
        registry::attached(entry)?;
    }
    Ok(id)
}

pub fn copy(
    lib: &Library,
    parent: &Path,
    name: &str,
    relocate: bool,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(u64, u64),
) -> Result<PathBuf> {
    check(cancel)?;
    library::valid_name(name)?;
    batch::portable(name)?;
    let id = current(lib)?;
    let parent = export::destination(parent, &lib.root)?;
    let dest = parent.join(name);
    ensure!(
        !storage::linked(&dest)
            && !dest.try_exists()?
            && !lib.root.canonicalize()?.starts_with(&dest),
        "Choose a new folder outside existing libraries"
    );
    let mut meter = Meter::new(cancel, &progress);
    walk(&lib.root, cancel, |_, src, len| {
        if !sidecar(&lib.root, src) {
            meter.advance(len.unwrap_or(0))?
        }
        Ok(())
    })?;
    // One extra unit keeps the bar below 100% until the directory is visible.
    meter.total = meter.done.checked_add(1).context("Library too large")?;
    meter.done = 0;
    let stage = Stage::new(&parent, ".dam-copy-")?;
    snapshot(&lib.db, stage.path(), &mut meter)?;
    progress(meter.done, meter.total);
    check(cancel)?;
    {
        let mut db = library::writer(stage.path())?;
        cancellable(&mut db, cancel, |db| {
            integrity(db)?;
            payload(lib, stage.path(), db, &mut meter)
        })?;
    }
    check(cancel)?;
    ensure!(
        current(lib)? == id && meter.done.checked_add(1) == Some(meter.total),
        "Library changed while copying"
    );
    let manifest = stage.path().join("library.json");
    let mut out = fs::File::create_new(&manifest)?;
    let input = fs::File::open(lib.root.join("library.json"))?;
    ensure!(
        std::io::copy(&mut input.take(4096), &mut out)? < 4096,
        "Invalid manifest"
    );
    out.sync_all()?;
    drop(out);
    ensure!(
        registry::identity(stage.path())?.as_ref() == Some(&id),
        "Library changed while copying"
    );
    if !relocate {
        registry::write_identity(stage.path(), &registry::new_id()?)?;
    }
    // Verify access, locking and WAL on the destination filesystem.
    drop(library::open(stage.path())?);
    ensure!(current(lib)? == id, "Library location changed");
    stage.sync(cancel)?;
    stage
        .publish(&dest)
        .context("Cannot confirm publication. Check the destination before retrying")?;
    progress(meter.total, meter.total);
    Ok(dest)
}

fn integrity(db: &Connection) -> Result<()> {
    let verdict: String = db.query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))?;
    ensure!(
        verdict == "ok"
            && db
                .prepare("PRAGMA foreign_key_check")?
                .query([])?
                .next()?
                .is_none(),
        "Snapshot catalog failed integrity checks"
    );
    ensure!(
        !db.query_row("SELECT EXISTS(SELECT 1 FROM pending)", [], |r| r
            .get::<_, bool>(0))?,
        "Complete pending recovery before copying"
    );
    Ok(())
}
