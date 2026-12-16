use crate::library::Library;
use anyhow::{ensure, Result};
use image::{codecs::jpeg::JpegEncoder, ImageReader};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    fs,
    io::{Cursor, Write},
    path::Path,
    time::UNIX_EPOCH,
};

fn cache_file(root: &Path, key: i64, edge: u32) -> std::path::PathBuf {
    root.join(format!("thumbnails/dam-v1-{key}-{edge}.jpg"))
}

pub fn load(
    root: &Path,
    key: i64,
    edge: u32,
    previous: Option<String>,
) -> Result<(Vec<u8>, String, bool)> {
    ensure!(matches!(edge, 160 | 320) && key >= 0, "Unknown thumbnail");
    let src = root.join(format!("previews/{key}.jpg"));
    let dest = cache_file(root, key, edge);
    for p in [
        src.as_path(),
        dest.as_path(),
        &root.join("previews"),
        &root.join("thumbnails"),
    ] {
        ensure!(!p.is_symlink(), "Unsafe thumbnail path");
    }
    let metadata = src.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= 4_194_304,
        "Invalid preview"
    );
    let version = format!(
        "{}-{}",
        metadata.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
        metadata.len()
    );
    if previous.as_ref() == Some(&version) && dest.is_file() && dest.metadata()?.len() <= 512 * 1024
    {
        let data = fs::read(dest)?;
        if data.starts_with(&[255, 216]) && data.ends_with(&[255, 217]) {
            return Ok((data, version, false));
        }
    }
    let mut reader =
        ImageReader::with_format(Cursor::new(fs::read(src)?), image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    reader.limits(limits);
    let thumb = reader.decode()?.thumbnail(edge, edge);
    let mut data = vec![];
    JpegEncoder::new_with_quality(&mut data, 88).encode_image(&thumb)?;
    Ok((data, version, true))
}

pub fn previous(db: &Connection, key: i64, edge: u32) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT version FROM thumbnails WHERE preview=? AND edge=?",
            params![key, edge],
            |r| r.get(0),
        )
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
            self.db.execute("UPDATE thumbnails SET accessed=unixepoch() WHERE preview=? AND edge=? AND accessed<unixepoch()-60",params![key,edge])?;
            return Ok(());
        }
        let dst = cache_file(&self.root, key, edge);
        let tx = self.db.transaction()?;
        let mut temp = tempfile::NamedTempFile::new_in(self.root.join("thumbnails"))?;
        temp.write_all(data)?;
        if previous(&tx, key, edge)?.is_some() {
            temp.persist(&dst)?;
        } else {
            temp.persist_noclobber(&dst)?;
        }
        tx.execute(
            "DELETE FROM thumbnails WHERE preview=? AND edge=?",
            params![key, edge],
        )?;
        tx.execute(
            "INSERT INTO thumbnails VALUES(?,?,?,?,unixepoch())",
            params![key, edge, version, data.len()],
        )?;
        tx.commit()?;
        self.trim(limit)
    }

    pub fn trim(&mut self, limit: i64) -> Result<()> {
        ensure!(
            !self.root.join("thumbnails").is_symlink(),
            "Invalid cache directory"
        );
        let mut size: i64 =
            self.db
                .query_row("SELECT bytes FROM cache_usage WHERE id=1", [], |r| r.get(0))?;
        if size <= limit {
            return Ok(());
        }
        let tx = self.db.transaction()?;
        while size > limit {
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
        Ok(())
    }
}
