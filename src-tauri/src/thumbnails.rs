use crate::library::Library;
use anyhow::{ensure, Result};

use rusqlite::{params, Connection, OptionalExtension};
use std::{fs, io::Write, path::Path, time::UNIX_EPOCH};

pub(crate) fn cache_file(root: &Path, key: i64, edge: u32) -> std::path::PathBuf {
    if key < 0 {
        root.join(format!("thumbnails/dam-v2-{key}-{edge}.bin"))
    } else {
        root.join(format!("thumbnails/dam-v1-{key}-{edge}.jpg"))
    }
}

pub fn load(
    root: &Path,
    key: i64,
    edge: u32,
    previous: Option<String>,
) -> Result<(Vec<u8>, String, bool)> {
    let src = root.join(format!("previews/{key}.jpg"));
    load_file(root, key, edge, previous, &src)
}
pub fn load_file(
    root: &Path,
    key: i64,
    edge: u32,
    previous: Option<String>,
    src: &Path,
) -> Result<(Vec<u8>, String, bool)> {
    sampled(root, key, edge, previous, src, None)
}
pub fn sampled(
    root: &Path,
    key: i64,
    edge: u32,
    previous: Option<String>,
    src: &Path,
    sample: Option<&mut Option<image::RgbaImage>>,
) -> Result<(Vec<u8>, String, bool)> {
    load_or_render(root, key, edge, previous, src, || {
        crate::media::render_sample(src, edge, sample)
    })
}

fn load_or_render(
    root: &Path,
    key: i64,
    edge: u32,
    previous: Option<String>,
    src: &Path,
    render: impl FnOnce() -> Result<Vec<u8>>,
) -> Result<(Vec<u8>, String, bool)> {
    ensure!(
        matches!(edge, 128 | 160 | 256 | 320 | 512 | 1440),
        "Unknown tier"
    );
    let dest = cache_file(root, key, edge);
    for p in [
        src,
        dest.as_path(),
        &root.join("previews"),
        &root.join("thumbnails"),
    ] {
        ensure!(!crate::storage::linked(p), "Unsafe thumbnail path");
    }
    let metadata = src.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= 128 << 20,
        "Invalid preview"
    );
    let version = format!(
        "{}-{}",
        metadata.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
        metadata.len()
    );
    if previous.as_ref() == Some(&version)
        && dest.is_file()
        && dest.metadata()?.len() <= if edge > 512 { 10 << 20 } else { 2 << 20 }
    {
        let data = fs::read(dest)?;
        if (data.starts_with(&[255, 216]) && data.ends_with(&[255, 217]))
            || (data.starts_with(b"\x89PNG") && data.ends_with(b"IEND\xaeB\x60\x82"))
        {
            return Ok((data, version, false));
        }
    }
    let data = render()?;
    Ok((data, version, true))
}

// Large managed rasters share the inspector tier across List, Grid and
// Masonry. The 512 px source lives under the same disk budget as every tier.
// A hit on the small tier bypasses even the lookup of the larger one.
pub fn from_preview(
    root: &Path,
    key: i64,
    edge: u32,
    version: Option<String>,
    src: &Path,
    sample: Option<&mut Option<image::RgbaImage>>,
    lookup: impl FnOnce() -> Result<Option<String>>,
    persist: impl FnOnce(&str, &[u8]) -> Result<()>,
) -> Result<(Vec<u8>, String, bool)> {
    load_or_render(root, key, edge, version, src, || {
        let (data, stamp, changed) = sampled(root, key, 512, lookup()?, src, sample)?;
        let preview = match decode_preview(&data) {
            Ok(preview) => {
                if changed {
                    persist(&stamp, &data)?;
                }
                preview
            }
            // A truncated file may still contain both magic bytes and a trailer.
            Err(_) if !changed => {
                let fresh = crate::media::render(src, 512)?;
                let preview = decode_preview(&fresh)?;
                persist(&stamp, &fresh)?;
                preview
            }
            Err(err) => return Err(err),
        };
        crate::media::encode(&preview.thumbnail(edge, edge))
    })
}

pub(crate) fn decode_preview(data: &[u8]) -> Result<image::DynamicImage> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(512);
    limits.max_image_height = Some(512);
    limits.max_alloc = Some(8 << 20);
    reader.limits(limits);
    Ok(reader.decode()?)
}

pub fn previous(db: &Connection, key: i64, edge: u32) -> Result<Option<String>> {
    Ok(db
        .prepare_cached("SELECT version FROM thumbnails WHERE preview=? AND edge=?")?
        .query_row(params![key, edge], |r| r.get(0))
        .optional()?)
}

impl Library {
    pub fn store_thumb(
        &mut self,
        key: i64,
        edge: u32,
        version: &str,
        data: &[u8],
        changed: bool,
        limit: i64,
    ) -> Result<()> {
        if !changed {
            self.db.prepare_cached("UPDATE thumbnails SET accessed=unixepoch() WHERE preview=? AND edge=? AND accessed<unixepoch()-60")?.execute(params![key,edge])?;
            return Ok(());
        }
        crate::storage::folder(&self.root.join("thumbnails"))?;
        let dst = cache_file(&self.root, key, edge);
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut temp = tempfile::NamedTempFile::new_in(self.root.join("thumbnails"))?;
        temp.write_all(data)?;
        if previous(&tx, key, edge)?.is_some() {
            temp.persist(&dst)?;
        } else {
            temp.persist_noclobber(&dst)?;
        }
        tx.prepare_cached("DELETE FROM thumbnails WHERE preview=? AND edge=?")?
            .execute(params![key, edge])?;
        tx.prepare_cached("INSERT INTO thumbnails VALUES(?,?,?,?,unixepoch())")?
            .execute(params![key, edge, version, data.len()])?;
        tx.commit()?;
        self.trim_step(limit, 32).map(|_| ())
    }

    pub fn trim_step(&mut self, limit: i64, mut batch: usize) -> Result<bool> {
        ensure!(
            !crate::storage::linked(&self.root.join("thumbnails")),
            "Invalid cache directory"
        );
        let mut size: i64 = self
            .db
            .prepare_cached("SELECT bytes FROM cache_usage WHERE id=1")?
            .query_row([], |r| r.get(0))?;
        if size <= limit {
            return Ok(true);
        }
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        while size > limit && batch > 0 {
            batch -= 1;
            let (key, edge, bytes): (i64, u32, i64) = tx.query_row(
                "SELECT preview,edge,bytes FROM thumbnails ORDER BY accessed LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let path = cache_file(&self.root, key, edge);
            if path.try_exists()? {
                fs::remove_file(path)?;
            }
            tx.execute(
                "DELETE FROM thumbnails WHERE preview=? AND edge=?",
                params![key, edge],
            )?;
            size -= bytes;
        }
        tx.commit()?;
        Ok(size <= limit)
    }
}

pub fn forget(root: &Path, db: &Connection, id: i64) -> Result<()> {
    crate::storage::folder(&root.join("thumbnails"))?;
    for edge in [128, 256, 512, 1440] {
        if previous(db, -id, edge)?.is_some() {
            let p = cache_file(root, -id, edge);
            if !crate::storage::linked(&p) && p.is_file() {
                fs::remove_file(p)?;
            }
        }
    }
    db.execute("DELETE FROM thumbnails WHERE preview=?", [-id])?;
    Ok(())
}
