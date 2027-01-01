//! Device-local directory of libraries. Never enumerate inactive roots on load.
//! Callers serialize load → modify → save with lock(), and hold the library
//! lock when assigning or replacing an identity.
use crate::{catalog::Info, library::Storage, storage};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[cfg(test)]
#[path = "registry/tests.rs"]
mod tests;

const PRIMARY: &str = "libraries.json";
const MIRROR: &str = "libraries.backup.json";
const LIMIT: usize = 8 << 20;
const MANIFEST: &str = "library.json";
const DATABASE: &str = "database/catalog.sqlite";

pub fn new_id() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("Cannot allocate a library ID"))?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

// The length check also applies to files that grow between stat and read.
pub(crate) fn read(path: &Path, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        !storage::linked(path) && path.symlink_metadata()?.is_file(),
        "Expected a regular, unlinked file"
    );
    let mut bytes = Vec::new();
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "File exceeds the supported size");
    Ok(bytes)
}

pub(crate) fn publish(dir: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let dest = dir.join(name);
    ensure!(!storage::linked(&dest), "Linked settings are unsupported");
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(dest)?;
    #[cfg(unix)]
    if let Ok(fd) = File::open(dir) {
        // Some removable filesystems do not implement directory fsync.
        let _ = fd.sync_all();
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: String,
    version: u32,
    #[serde(default, deserialize_with = "present_id")]
    id: Option<String>,
    #[serde(flatten)]
    extra: BTreeMap<String, serde_json::Value>,
}

// Older manifests omit the ID. A present but malformed or null ID is damage.
fn present_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

impl Manifest {
    fn parse(root: &Path) -> Result<Self> {
        Self::decode(&read(&root.join(MANIFEST), 4095)?)
    }
    fn decode(bytes: &[u8]) -> Result<Self> {
        let m: Self = serde_json::from_slice(bytes).context("Invalid library manifest")?;
        ensure!(
            m.id.as_deref().is_none_or(valid_id),
            "Invalid library identifier"
        );
        Ok(m)
    }

    fn supported(&self) -> bool {
        self.format == "digital-asset-manager" && self.version == 1
    }
}

pub(crate) fn backup_identity(bytes: &[u8]) -> Result<String> {
    let m = Manifest::decode(bytes)?;
    ensure!(m.supported(), "Unsupported source manifest");
    m.id.context("Missing source ID")
}

pub fn identity(root: &Path) -> Result<Option<String>> {
    let m = Manifest::parse(root)?;
    ensure!(m.supported(), "Unknown library format");
    Ok(m.id)
}

pub fn write_identity(root: &Path, id: &str) -> Result<()> {
    let mut m = Manifest::parse(root)?;
    ensure!(
        m.supported() && valid_id(id),
        "Invalid library format or identifier"
    );
    m.id = Some(id.to_owned());
    let bytes = serde_json::to_vec(&m)?;
    ensure!(
        bytes.len() < 4096,
        "Library manifest is too large to upgrade"
    );
    publish(root, MANIFEST, &bytes)
}

pub fn lock(settings: &Path) -> Result<File> {
    fs::create_dir_all(settings)?;
    let path = settings.join("libraries.lock");
    ensure!(!storage::linked(&path), "Unsafe library manager lock");
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    lock.try_lock()
        .context("Library manager busy. Try again.")?;
    Ok(lock)
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Registry {
    pub entries: Vec<Entry>,
    pub last: Option<String>,
    pub default: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub path: PathBuf,
    pub name: String,
    pub pinned: bool,
    pub icon: String,
    pub color: String,
    pub opened: i64,
    pub count: i64,
    pub bytes: i64,
    #[serde(skip_deserializing, default = "cached")]
    pub status: String,
    pub schema: i64,
    pub storage: Option<Storage>,
    pub key: String,
    binding: String,
}

fn cached() -> String {
    "cached".into()
}

pub(crate) fn same_binding(entry: &Entry) -> Result<()> {
    ensure!(
        !storage::linked(&entry.path) && binding(&entry.path)? == entry.binding,
        "Library disconnected or changed. Reopen it before continuing."
    );
    Ok(())
}

pub fn attached(entry: &Entry) -> Result<()> {
    same_binding(entry)?;
    ensure!(
        identity(&entry.path)?.as_ref() == Some(&entry.id),
        "Library disconnected or changed. Reopen it before continuing."
    );
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    name: Option<String>,
    color: Option<String>,
    icon: Option<String>,
    pinned: Option<bool>,
}

fn validate(name: &str, color: &str, icon: &str) -> Result<()> {
    ensure!(
        !name.trim().is_empty() && name.len() <= 120 && !name.chars().any(char::is_control),
        "Use a short display name (up to 120 bytes)"
    );
    ensure!(
        color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
        "Choose a six-digit hex color"
    );
    ensure!(
        matches!(
            icon,
            "library" | "folder" | "camera" | "palette" | "briefcase" | "heart"
        ),
        "Unknown library icon"
    );
    Ok(())
}

impl Registry {
    fn validate(&self) -> Result<()> {
        let mut ids = HashSet::new();
        let mut paths = HashSet::new();
        let mut keys = HashSet::new();
        for entry in &self.entries {
            validate(&entry.name, &entry.color, &entry.icon)?;
            ensure!(
                valid_id(&entry.id)
                    && valid_id(&entry.key)
                    && entry.path.is_absolute()
                    && entry.path.to_str().is_some()
                    && !entry
                        .path
                        .components()
                        .any(|c| matches!(c, Component::ParentDir))
                    && ids.insert(&entry.id)
                    && paths.insert(&entry.path)
                    && keys.insert(&entry.key),
                "Invalid library registration"
            );
        }
        for id in [&self.last, &self.default].into_iter().flatten() {
            ensure!(ids.contains(id), "Invalid startup library");
        }
        Ok(())
    }

    pub fn load(settings: &Path) -> Result<Self> {
        let mut found = false;
        for name in [PRIMARY, MIRROR] {
            let path = settings.join(name);
            ensure!(!storage::linked(&path), "Linked library registry");
            if !path.try_exists()? {
                continue;
            }
            found = true;
            let bytes = read(&path, LIMIT)?;
            let Ok(mut v) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                continue;
            };
            if let Some(version) = v.get("version") {
                ensure!(
                    version == 1,
                    "This library manager requires a newer application"
                );
            } else {
                continue;
            }
            let Some(body) = v.get_mut("registry") else {
                continue;
            };
            if let Ok(registry) = serde_json::from_value::<Self>(body.take()) {
                if registry.validate().is_ok() {
                    return Ok(registry);
                }
            }
        }
        ensure!(
            !found,
            "Library registry and recovery copy are damaged. Preserve both files before recovery."
        );
        Ok(Self::default())
    }

    pub fn save(&self, settings: &Path) -> Result<()> {
        self.validate()?;
        let bytes = serde_json::to_vec(&serde_json::json!({"version":1,"registry":self}))?;
        ensure!(bytes.len() <= LIMIT, "Library registry is full");
        publish(settings, PRIMARY, &bytes)?;
        // The primary rename commits. A failed mirror refresh must not make
        // the caller roll back an already committed library switch.
        let _ = publish(settings, MIRROR, &bytes);
        Ok(())
    }

    pub fn entry(&self, id: &str) -> Result<&Entry> {
        self.entries
            .iter()
            .find(|e| e.id == id)
            .context("Unknown library")
    }
    pub fn entry_mut(&mut self, id: &str) -> Result<&mut Entry> {
        self.entries
            .iter_mut()
            .find(|e| e.id == id)
            .context("Unknown library")
    }
    pub fn update(&mut self, id: &str, patch: Patch) -> Result<()> {
        let entry = self.entry_mut(id)?;
        let name = patch.name.as_deref().unwrap_or(&entry.name).trim();
        let icon = patch.icon.as_deref().unwrap_or(&entry.icon);
        let color = patch.color.as_deref().unwrap_or(&entry.color);
        validate(name, color, icon)?;
        entry.name = name.into();
        entry.icon = icon.into();
        entry.color = color.into();
        entry.pinned = patch.pinned.unwrap_or(entry.pinned);
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<()> {
        self.entry(id)?;
        self.entries.retain(|e| e.id != id);
        for selection in [&mut self.default, &mut self.last] {
            if selection.as_deref() == Some(id) {
                *selection = None;
            }
        }
        Ok(())
    }

    pub fn check(&mut self, id: &str) -> Result<()> {
        let e = self.entry_mut(id)?;
        e.status = probe(e).to_owned();
        Ok(())
    }

    /// Called only after validating the destination catalog and taking its lock.
    /// A normal open cannot substitute another library at a registered path.
    pub fn register(&mut self, info: &Info, expected: Option<&str>, relink: bool) -> Result<Entry> {
        let path = Path::new(&info.path).canonicalize()?;
        let device = binding(&path)?;
        let mut id = identity(&path)?;
        if let Some(expected) = expected {
            let registered = self.entry(expected)?;
            ensure!(
                id.as_deref() == Some(expected),
                "Selected folder is not the registered library"
            );
            ensure!(
                relink || registered.path == path,
                "Library moved. Relink it first."
            );
        } else {
            ensure!(!relink, "Choose a library to relink");
        }
        if let Some(e) = self.entries.iter().find(|e| e.path == path) {
            ensure!(
                id.as_deref() == Some(&e.id),
                "A different library is registered here. Remove that registration first."
            );
        }

        if !relink {
            if let Some(previous) = id
                .as_deref()
                .and_then(|id| self.entry(id).ok())
                .filter(|e| e.path != path)
            {
                // A drive letter may have changed. Do not re-ID a library
                // just because its old location no longer resolves.
                ensure!(
                    attached(previous).is_ok(),
                    "This library may have moved. Relink its original entry first."
                );
                ensure!(
                    device != previous.binding,
                    "This location is already registered under another path"
                );
                id = None;
            }
        }
        let id = match id {
            Some(id) => id,
            None => {
                let id = new_id()?;
                write_identity(&path, &id)?;
                id
            }
        };

        let mut entry = if let Ok(existing) = self.entry(&id) {
            let mut e = existing.clone();
            if e.path != path || e.binding != device {
                // Never transfer a device permission namespace to a new root,
                // even if a byte-for-byte copy replaced the old directory.
                e.key = new_id()?;
                e.storage = None;
            }
            e.path = path;
            e.binding = device;
            e
        } else {
            let name = info.name.trim();
            Entry {
                id: id.clone(),
                path,
                binding: device,
                name: if name.is_empty() || name.len() > 120 || name.chars().any(char::is_control) {
                    "Untitled library".into()
                } else {
                    name.into()
                },
                pinned: false,
                icon: "library".into(),
                color: "#7164dc".into(),
                opened: 0,
                count: 0,
                bytes: 0,
                status: "available".into(),
                schema: 12,
                storage: None,
                key: new_id()?,
            }
        };
        entry.count = *info.counts.get("all").unwrap_or(&0);
        entry.bytes = info.original_bytes;
        entry.opened = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() as i64;
        entry.status = "available".into();
        entry.schema = 12;
        if let Ok(e) = self.entry_mut(&id) {
            *e = entry.clone();
        } else {
            self.entries.push(entry.clone());
        }
        self.last = Some(id);
        Ok(entry)
    }
}

// The portable ID identifies a library. This separate, device-local binding
// identifies which directory was allowed to use the current permissions.
fn binding(root: &Path) -> Result<String> {
    let db = root.join(DATABASE);
    ensure!(
        !storage::linked(&db) && !storage::linked(&root.join("database")),
        "Linked catalog"
    );
    Ok(format!("{}:{}", file_id(root)?, file_id(&db)?))
}

#[cfg(unix)]
pub(crate) fn file_id(path: &Path) -> Result<String> {
    use std::os::unix::fs::MetadataExt;
    let stat = path.metadata()?;
    Ok(format!("{}:{}", stat.dev(), stat.ino()))
}
#[cfg(windows)]
pub(crate) fn file_id(path: &Path) -> Result<String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
    };
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: dir keeps the directory handle alive for the call and info is
    // a writable, properly aligned output value of the required Windows type.
    if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(format!(
        "{}:{}:{}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

// Explicit status probe only. No SQLite connection or write, even for a
// disconnected, read-only or malformed destination.
fn probe(entry: &mut Entry) -> &'static str {
    let root = &entry.path;
    let mut readonly = false;
    let directory = root.join("database");
    let catalog = root.join(DATABASE);
    for p in [root, &directory, &catalog] {
        let meta = match p.symlink_metadata() {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::PermissionDenied => return "readOnly",
            Err(e) if p == root || e.kind() != ErrorKind::NotFound => return "missing",
            Err(_) => return "invalid",
        };
        if storage::linked(p)
            || (p == &catalog && !meta.is_file())
            || (p != &catalog && !meta.is_dir())
        {
            return "invalid";
        }
        readonly |= meta.permissions().readonly();
    }
    let Ok(m) = Manifest::parse(root) else {
        return "invalid";
    };
    if !m.supported() {
        return "unsupported";
    }
    if m.id.as_ref() != Some(&entry.id) || binding(root).as_ref().ok() != Some(&entry.binding) {
        return "changed";
    }
    if readonly {
        return "readOnly";
    }
    // Closing a descriptor on live SQLite files can release process-wide
    // POSIX locks. Read only an inactive main file under its existing lease,
    // and keep the cached version when a journal may supersede the header.
    let lock = directory.join(".dam-lock");
    if storage::linked(&lock) {
        return "invalid";
    }
    let Ok(lease) = File::open(&lock) else {
        return "cached";
    };
    if lease.try_lock().is_err()
        || ["catalog.sqlite-wal", "catalog.sqlite-journal"]
            .iter()
            .any(|name| directory.join(name).try_exists().unwrap_or(true))
    {
        return "cached";
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if !catalog.metadata().is_ok_and(|m| m.nlink() == 1) {
            return "invalid";
        }
    }
    let mut header = [0u8; 100];
    if File::open(catalog)
        .and_then(|mut f| f.read_exact(&mut header))
        .is_err()
        || &header[..16] != b"SQLite format 3\0"
        || header[68..72] != 1145130289_i32.to_be_bytes()
    {
        return "invalid";
    }
    entry.schema = i32::from_be_bytes(header[60..64].try_into().unwrap()) as i64;
    if !(1..=12).contains(&entry.schema) {
        return "unsupported";
    }
    "available"
}
