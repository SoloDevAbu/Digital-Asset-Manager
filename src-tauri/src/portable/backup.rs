//! A recovery point is a sealed, independently restorable directory. Shared
//! original bytes have one directory entry per point (native hard links).
use super::*;
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, BufWriter},
    time::{SystemTime, UNIX_EPOCH},
};
mod verify;
mod write;
use verify::safe_path;
#[cfg(test)]
mod tests;

const FORMAT: &str = "dam-recovery-v1";
const RECORD: &str = "snapshot.json";
const INVENTORY: &str = "inventory.jsonl";
const SOURCE: &str = "source.json";
const MARKER: &str = storage::BACKUP_MARKER;

pub(crate) fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Repository {
    format: String,
    source: String,
    id: String,
}

pub(crate) struct Vault {
    pub root: PathBuf,
    pub source: String,
    pub id: String,
    _lock: fs::File,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub id: String,
    pub library: String,
    pub source: String,
    pub mode: String,
    pub created: u64,
    serial: u64,
    pub count: u64,
    pub bytes: u64,
    pub added: u64,
    pub caches: bool,
    pub pinned: bool,
    pub status: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    version: u32,
    app: String,
    schema: u32,
    inventory: String,
    files: u64,
    point: Point,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    path: String,
    bytes: u64,
    digest: String,
}

fn sync_dir(root: &Path) -> Result<()> {
    #[cfg(unix)]
    fs::File::open(root)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = root;
    Ok(())
}

fn checked_dir(dir: &Path) -> Result<PathBuf> {
    ensure!(dir.is_absolute(), "Select a local folder");
    for ancestor in dir.ancestors().filter(|a| a.has_root()) {
        #[cfg(target_os = "macos")]
        if ancestor == Path::new("/var") || ancestor == Path::new("/tmp") {
            continue;
        }
        ensure!(!storage::linked(ancestor), "Linked folders are unsupported");
    }
    storage::folder(dir)?;
    Ok(dir.canonicalize()?)
}

pub(crate) fn outside(dir: &Path) -> Result<()> {
    for ancestor in dir.ancestors().filter(|a| a.has_root()) {
        ensure!(
            !ancestor.join(MARKER).try_exists()?
                && !ancestor.join("library.json").try_exists()?
                && !ancestor.join(DB).try_exists()?,
            "Choose a location outside libraries and backup repositories"
        );
    }
    Ok(())
}

fn file(path: &Path) -> Result<fs::Metadata> {
    let meta = path
        .symlink_metadata()
        .context("A required file is missing or unavailable")?;
    ensure!(
        meta.is_file() && !storage::linked(path),
        "Unsafe or linked backup entry"
    );
    Ok(meta)
}

fn sha(bytes: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(bytes);
    storage::hex(digest)
}

impl Vault {
    pub fn create(parent: &Path, source: &str) -> Result<Self> {
        ensure!(registry::valid_id(source), "Invalid source identity");
        let parent = checked_dir(parent)?;
        outside(&parent)?;
        let root = parent.join(format!("DAM Backup {source}"));
        if !root.try_exists()? {
            let stage = tempfile::Builder::new()
                .prefix(".dam-new-")
                .tempdir_in(&parent)?;
            let repo = Repository {
                format: FORMAT.into(),
                source: source.into(),
                id: registry::new_id()?,
            };
            registry::publish(stage.path(), MARKER, &serde_json::to_vec(&repo)?)?;
            fs::File::create_new(stage.path().join("repository.lock"))?.sync_all()?;
            sync_dir(stage.path())?;
            publish(stage.path(), &root)?;
            let _ = stage.keep();
            sync_dir(&parent)?;
        }
        let vault = Self::open(&root)?;
        ensure!(
            vault.source == source,
            "This backup location belongs to another library"
        );
        Ok(vault)
    }

    pub fn open(root: &Path) -> Result<Self> {
        let root = checked_dir(root)
            .context("Reconnect the backup drive or locate a recovery repository")?;
        outside(root.parent().context("Choose a backup repository folder")?)?;
        let repo: Repository = serde_json::from_slice(
            &registry::read(&root.join(MARKER), 4096)
                .context("Choose the DAM Backup folder containing dam-repository.json")?,
        )?;
        ensure!(
            repo.format == FORMAT
                && registry::valid_id(&repo.id)
                && registry::valid_id(&repo.source),
            "Unsupported backup repository"
        );
        let lock = root.join("repository.lock");
        file(&lock)?;
        let lock = fs::File::open(lock)?;
        lock.try_lock()
            .context("Backup repository busy or locking unsupported")?;
        Ok(Self {
            root,
            source: repo.source,
            id: repo.id,
            _lock: lock,
        })
    }
    fn path(&self, id: &str) -> Result<PathBuf> {
        ensure!(registry::valid_id(id), "Invalid recovery point");
        let path = self.root.join(id);
        storage::folder(&self.root)?;
        storage::folder(&path)?;
        Ok(path)
    }
    fn header(&self, path: &Path, id: &str) -> Result<Header> {
        file(&path.join(INVENTORY))?;
        file(&path.join(SOURCE))?;
        storage::folder(&path.join("data"))?;
        storage::folder(&path.join("data/database"))?;
        file(&path.join("data").join(DB))?;
        let bytes = registry::read(&path.join(RECORD), 8192)?;
        ensure!(
            sha(&bytes).as_bytes() == registry::read(&path.join("seal"), 64)?,
            "Damaged backup manifest"
        );
        let mut h: Header = serde_json::from_slice(&bytes)?;
        let p = &mut h.point;
        ensure!(
            h.version == 1
                && h.schema == 12
                && !h.app.is_empty()
                && p.source == self.source
                && p.id == id
                && matches!(p.mode.as_str(), "full" | "incremental")
                && p.created <= 253402300799
                && p.library.len() <= 512
                && p.bytes >= p.added
                && h.files >= 2
                && h.inventory.len() == 64,
            "Incompatible recovery point"
        );
        p.pinned = path.join("pin").try_exists()?;
        p.status = match registry::read(&path.join("check"), 32).as_deref() {
            Ok(b"verified") => "verified",
            Ok(b"partial") => "partial",
            Ok(b"damaged") => "damaged",
            _ => "unchecked",
        }
        .into();
        Ok(h)
    }

    pub fn list(&self) -> Result<Vec<Point>> {
        let mut points = Vec::new();
        for item in fs::read_dir(&self.root)? {
            let item = item?;
            let id = item.file_name().to_string_lossy().into_owned();
            let staging = id.starts_with(".creating-");
            if !registry::valid_id(&id) && !staging {
                continue;
            }
            let point = if staging {
                Point {
                    id,
                    status: "incomplete".into(),
                    ..Default::default()
                }
            } else {
                self.path(&id)
                    .and_then(|p| self.header(&p, &id))
                    .map(|h| h.point)
                    .unwrap_or_else(|_| Point {
                        id,
                        status: "damaged".into(),
                        ..Default::default()
                    })
            };
            points.push(point);
        }
        points.sort_by(|a, b| b.serial.cmp(&a.serial).then_with(|| b.id.cmp(&a.id)));
        Ok(points)
    }

    pub fn pin(&self, id: &str) -> Result<()> {
        let path = self.path(id)?;
        let pin = path.join("pin");
        if self.header(&path, id)?.point.pinned {
            file(&pin)?;
            fs::remove_file(pin)?;
        } else {
            fs::File::create_new(pin)?.sync_all()?;
        }
        sync_dir(&path)
    }

    /// A committed point is never edited in place. Retiring the directory
    /// first makes interrupted cleanup invisible to all restore requests.
    pub fn retain(&self, newest: &str, keep: usize, cancel: &Arc<AtomicBool>) -> Result<()> {
        if keep == 0 {
            return Ok(());
        }
        let points = self.list()?;
        let mut left = keep - 1;
        let mut victims = Vec::new();
        for p in points {
            if p.id == newest || p.pinned || p.status != "verified" {
                continue;
            }
            if left > 0 {
                left -= 1;
            } else {
                victims.push(p.id);
            }
        }
        if victims.is_empty() {
            return Ok(());
        }
        self.verify(newest, true, cancel, &|_, _| {})?;
        for id in victims {
            check(cancel)?;
            let dir = self.path(&id)?;
            let h = self.header(&dir, &id)?;
            if h.point.pinned || dir.join("pin").symlink_metadata().is_ok() {
                continue;
            }
            // Fail closed on added, missing or linked files. Never recurse
            // into unrelated user directories based on their name alone.
            self.inspect(&dir, &h, false, None, cancel, &|_, _| {})?;
            let mut count = 0;
            for entry in walkdir::WalkDir::new(&dir)
                .follow_root_links(false)
                .max_open(34)
            {
                check(cancel)?;
                let entry = entry?;
                ensure!(
                    entry.depth() <= 35 && !storage::linked(entry.path()),
                    "Unexpected folder in recovery point"
                );
                if !entry.file_type().is_dir() {
                    ensure!(entry.file_type().is_file(), "Unexpected backup entry");
                    count += 1;
                }
            }
            ensure!(
                count == h.files + 4,
                "Unrecognized files found. Retention stopped."
            );
            let retired = self.root.join(format!(".retired-{id}"));
            publish(&dir, &retired)?;
            sync_dir(&self.root)?;
            fs::remove_dir_all(retired)?;
        }
        Ok(())
    }
}
