use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

// The repository marker is also honored by recursive collection and all
// directory-based destinations, including during staging and retention.
pub const BACKUP_MARKER: &str = "dam-repository.json";

pub fn relative(hash: &str, ext: &str) -> Result<String> {
    ensure!(
        hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
            && !ext.is_empty()
            && ext.len() <= 12
            && ext.bytes().all(|b| b.is_ascii_alphanumeric()),
        "Invalid storage key"
    );
    Ok(format!("originals/{}/{hash}.{ext}", &hash[..2]))
}
fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 1024 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
pub fn linked(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| is_link(&m))
}
fn check_folder(p: &Path, meta: &fs::Metadata) -> Result<()> {
    ensure!(
        !is_link(meta) && meta.is_dir(),
        "Unavailable or linked directory {}",
        p.display()
    );
    Ok(())
}
pub fn folder(p: &Path) -> Result<()> {
    check_folder(p, &p.symlink_metadata()?)
}
pub fn target(root: &Path, hash: &str, ext: &str, create: bool) -> Result<PathBuf> {
    let path = root.join(relative(hash, ext)?);
    folder(&root.join("originals"))?;
    let dir = path.parent().unwrap();
    // Use a single non-following stat per component. Never reuse directory
    // validation across files: a directory could have been replaced.
    match dir.symlink_metadata() {
        Ok(m) => check_folder(dir, &m)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if create {
                fs::create_dir(dir)?;
                folder(dir)?;
            }
        }
        Err(e) => return Err(e.into()),
    }
    match path.symlink_metadata() {
        Ok(m) => {
            ensure!(!is_link(&m), "Linked originals are unsupported");
            ensure!(!create, "Storage path already occupied");
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(path)
}
pub fn managed(root: &Path, db: &Connection, id: i64) -> Result<PathBuf> {
    Ok(managed_info(root, db, id)?.0)
}

pub fn managed_info(root: &Path, db: &Connection, id: i64) -> Result<(PathBuf, i64)> {
    let (hash, ext, path, side): (String, String, String, i64) = db
        .query_row(
            "SELECT digest,ext,path,max(width,height) FROM managed JOIN assets ON asset=id WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .context("No managed original")?;
    ensure!(path == relative(&hash, &ext)?, "Unexpected original path");
    let p = target(root, &hash, &ext, false)?;
    ensure!(p.is_file(), "Original unavailable");
    Ok((p, side))
}
pub fn staging(root: &Path) -> Result<PathBuf> {
    folder(&root.join("originals"))?;
    let stage = root.join("originals/.dam-staging");
    if !stage.try_exists()? {
        fs::create_dir(&stage)?;
    }
    folder(&stage)?;
    Ok(stage)
}
pub fn cleanup(root: &Path, db: &Connection) -> Result<()> {
    // Only interrupted writes or committed purges can leave an unowned key.
    let mut stmt=db.prepare("SELECT digest,ext FROM pending WHERE NOT EXISTS(SELECT 1 FROM managed WHERE managed.digest=pending.digest) LIMIT 64")?;
    // Bound recovery after many interrupted publications. Finalize the
    // cursor before changing its table and retain failed rows for retry.
    loop {
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            break;
        }
        for (hash, ext) in rows {
            let p = target(root, &hash, &ext, false)?;
            if p.try_exists()? {
                verify(&p, &hash)?;
                fs::remove_file(p)?;
            }
            db.execute(
                "DELETE FROM pending WHERE digest=? AND ext=?",
                params![hash, ext],
            )?;
        }
    }
    Ok(())
}
// Match the tempfile builder in import::prepare. Both recovery and health
// must ignore unrelated files, links, reparse points and directories.
pub fn import_part(entry: &fs::DirEntry) -> Result<bool> {
    let name = entry.file_name();
    let Some(token) = name
        .to_str()
        .and_then(|s| s.strip_prefix("dam-")?.strip_suffix(".part"))
    else {
        return Ok(false);
    };
    if token.len() != 16 || !token.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Ok(false);
    }
    let meta = entry.path().symlink_metadata()?;
    Ok(meta.is_file() && !is_link(&meta))
}

pub fn recover(root: &Path, db: &Connection) -> Result<()> {
    folder(&root.join("originals"))?;
    let stage = root.join("originals/.dam-staging");
    if stage.try_exists()? {
        folder(&stage)?;
        for e in fs::read_dir(stage)? {
            let e = e?;
            if import_part(&e)? {
                fs::remove_file(e.path())?;
            }
        }
    }
    cleanup(root, db)
}
pub fn hex(d: Sha256) -> String {
    use std::fmt::Write;
    d.finalize()
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            write!(s, "{b:02x}").unwrap();
            s
        })
}

pub fn verify(p: &Path, hash: &str) -> Result<()> {
    ensure!(p.is_file(), "Unexpected file in managed storage");
    let mut digest = Sha256::new();
    let mut f = fs::File::open(&p)?;
    let mut bytes = [0u8; 65536];
    loop {
        let n = f.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        digest.update(&bytes[..n]);
    }
    drop(f);
    ensure!(
        hex(digest) == hash,
        "Modified managed copy preserved at {}",
        p.display()
    );
    Ok(())
}
