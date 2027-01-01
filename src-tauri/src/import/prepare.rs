use super::Control;
use crate::{
    media::{self, Media},
    storage,
};
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use walkdir::WalkDir;

pub struct Prepared {
    pub name: String,
    pub ext: String,
    pub bytes: u64,
    pub created: u64,
    pub modified: u64,
    pub hash: String,
    pub file: Option<NamedTempFile>,
    pub media: Media,
    pub font: Option<crate::fonts::FaceInfo>,
}
fn date(t: std::io::Result<SystemTime>) -> u64 {
    t.ok()
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |v| v.as_secs())
}

pub fn room(bytes: u64, available: u64) -> Result<()> {
    ensure!(
        available.saturating_sub(16 << 20) >= bytes,
        "Insufficient free space"
    );
    Ok(())
}
pub fn copy(path: &Path, dir: &Path, control: &Control, buffer: &mut [u8]) -> Result<Prepared> {
    ensure!(!storage::linked(path), "Skipped symbolic link");
    let name = path
        .file_name()
        .context("Missing filename")?
        .to_string_lossy()
        .into_owned();
    let ext = path
        .extension()
        .context("No file extension")?
        .to_string_lossy()
        .to_ascii_lowercase();
    let mut src = fs::File::open(path)?;
    let meta = src.metadata()?;
    ensure!(meta.is_file(), "Expected regular file");
    let first_len = meta.len().min(buffer.len() as u64) as usize;
    src.read_exact(&mut buffer[..first_len])?;
    let media = media::inspect(path, &ext, &buffer[..first_len], meta.len())?;
    room(meta.len(), fs2::available_space(dir)?)?;
    let mut file = tempfile::Builder::new()
        .prefix("dam-")
        .rand_bytes(16)
        .suffix(".part")
        .tempfile_in(dir)?;
    let mut digest = Sha256::new();
    let mut bytes = 0;
    let mut n = first_len;
    loop {
        control.check()?;
        file.write_all(&buffer[..n])?;
        digest.update(&buffer[..n]);
        bytes += n as u64;
        if bytes == meta.len() {
            break;
        }
        n = (meta.len() - bytes).min(buffer.len() as u64) as usize;
        src.read_exact(&mut buffer[..n])?;
    }
    let after = src.metadata()?;
    ensure!(
        after.len() == meta.len() && meta.modified().ok() == after.modified().ok(),
        "Source changed during import"
    );
    file.as_file().sync_data()?;
    let font = if media.mime.starts_with("font/") {
        let _permit = crate::fonts::GATE.lock().unwrap();
        control.check()?;
        let face = crate::fonts::load(file.path())
            .and_then(|data| crate::fonts::parse(&data, &|| control.check()))
            .ok();
        control.check()?;
        face
    } else {
        None
    };
    Ok(Prepared {
        font,
        name,
        ext,
        bytes,
        created: date(meta.created()),
        modified: date(meta.modified()),
        hash: storage::hex(digest),
        file: Some(file),
        media,
    })
}
fn hidden(p: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if p.symlink_metadata()
            .is_ok_and(|m| m.file_attributes() & 2 != 0)
        {
            return true;
        }
    }
    p.file_name()
        .is_some_and(|s| s.to_string_lossy().starts_with('.'))
}
fn library(path: &Path) -> bool {
    path.join(storage::BACKUP_MARKER).is_file()
        || (path.join("library.json").is_file() && path.join("database/catalog.sqlite").is_file())
}
pub fn discover(
    root: &Path,
    paths: impl Iterator<Item = PathBuf>,
    mut emit: impl FnMut(PathBuf, Option<String>) -> bool,
) {
    for path in paths {
        let resolved = match path.canonicalize() {
            Ok(p) => p,
            Err(e) => {
                if !emit(path, Some(e.to_string())) {
                    return;
                }
                continue;
            }
        };
        if storage::linked(&path)
            || resolved.starts_with(root)
            || resolved.ancestors().any(library)
            || hidden(&path)
        {
            if !emit(path, Some("Hidden, linked or library-managed path".into())) {
                return;
            }
            continue;
        }
        let iter = WalkDir::new(&resolved)
            .follow_links(false)
            .follow_root_links(false)
            .max_open(16)
            .into_iter()
            .filter_entry(|e| {
                let p = e.path();
                !hidden(p)
                    && !storage::linked(p)
                    && (!e.file_type().is_dir() || p != root && !library(p))
            });
        for entry in iter {
            let (p, error) = match entry {
                Ok(e) if e.file_type().is_file() => (e.into_path(), None),
                Ok(_) => continue,
                Err(e) => (e.path().unwrap_or(&path).to_owned(), Some(e.to_string())),
            };
            if !emit(p, error) {
                return;
            }
        }
    }
}
