//! Explicit health probes for the selected library. No scan runs on open.
//! Use a separate connection for inspection and never trust an asset path as
//! filesystem authority. Keep the browser response independent of library size.
use crate::{discovery, library, portable, registry, storage, thumbnails};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{Connection, TransactionBehavior};
use serde::Serialize;
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};

#[derive(Default, Serialize)]
pub struct Report {
    pub issues: Vec<String>,
    pub checked: u64,
    pub bytes: u64,
}

fn active(cancel: &AtomicBool) -> Result<()> {
    ensure!(
        !cancel.load(Ordering::Relaxed),
        "Library health operation cancelled"
    );
    Ok(())
}

fn database(root: &Path) -> Result<Connection> {
    storage::folder(root)?;
    let dir = root.join("database");
    storage::folder(&dir)?;
    for name in [
        "catalog.sqlite",
        "catalog.sqlite-wal",
        "catalog.sqlite-shm",
        "catalog.sqlite-journal",
    ] {
        let path = dir.join(name);
        ensure!(
            !storage::linked(&path) && (!path.try_exists()? || path.is_file()),
            "Unsafe catalog file"
        );
    }
    let db = library::writer(root)?;
    ensure!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 12,
        "Unsupported catalog"
    );
    Ok(db)
}

fn intact(db: &Connection) -> Result<bool> {
    Ok(db.query_row("PRAGMA integrity_check(1)", [], |r| r.get::<_, String>(0))? == "ok")
}

fn interrupted(root: &Path, db: &Connection, cancel: &AtomicBool) -> Result<bool> {
    if db.prepare("SELECT 1 FROM pending LIMIT 1")?.exists([])? {
        return Ok(true);
    }
    storage::folder(&root.join("originals"))?;
    let stage = root.join("originals/.dam-staging");
    ensure!(!storage::linked(&stage), "Unsafe staging directory");
    if stage.try_exists()? {
        storage::folder(&stage)?;
        for item in fs::read_dir(stage)? {
            active(cancel)?;
            let name = item?.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("dam-") && name.ends_with(".part") {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

// Verify tracked entries only. The absence of an unrequested, regenerable
// thumbnail is normal. Positive and zero preview keys refer to legacy JPEGs.
fn caches(root: &Path, db: &Connection, cancel: &AtomicBool, report: &mut Report) -> Result<()> {
    let directory = root.join("thumbnails");
    if storage::folder(&directory).is_err() {
        report
            .issues
            .push("Thumbnail directory missing or unsafe.".into());
    } else {
        let mut missing = 0u64;
        let mut q = db.prepare("SELECT preview,edge,bytes FROM thumbnails")?;
        let mut rows = q.query([])?;
        while let Some(row) = rows.next()? {
            active(cancel)?;
            let file = thumbnails::cache_file(root, row.get(0)?, row.get(1)?);
            let bytes: u64 = row.get(2)?;
            if storage::linked(&file)
                || !file
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && m.len() == bytes)
            {
                missing += 1;
            }
        }
        if missing > 0 {
            report.issues.push(format!("{missing} tracked thumbnails missing, unsafe or the wrong size. Regenerate thumbnails to refresh the cache."));
        }
    }
    let previews = root.join("previews");
    if storage::folder(&previews).is_err() {
        report
            .issues
            .push("Preview directory missing or unsafe.".into());
    } else {
        let mut missing = 0u64;
        let mut q = db.prepare("SELECT DISTINCT preview FROM assets WHERE preview>=0")?;
        let mut rows = q.query([])?;
        while let Some(row) = rows.next()? {
            active(cancel)?;
            let key: i64 = row.get(0)?;
            let file = previews.join(format!("{key}.jpg"));
            if storage::linked(&file)
                || !file
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && m.len() > 0)
            {
                missing += 1;
            }
        }
        if missing > 0 {
            report.issues.push(format!("{missing} referenced legacy previews missing or unsafe. Recover them from a verified backup."));
        }
    }
    Ok(())
}

fn originals(
    root: &Path,
    db: &Connection,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64, u64),
    report: &mut Report,
) -> Result<()> {
    let total: u64 = db.query_row(
        "SELECT coalesce(sum(bytes),0) FROM assets JOIN managed ON asset=id",
        [],
        |r| r.get(0),
    )?;
    progress(0, total);
    let mut timer = Instant::now();
    let mut errors = 0;
    let mut sample = Vec::new();
    let mut q = db.prepare(
        "SELECT a.id,m.digest,m.ext,a.path,a.bytes FROM managed m JOIN assets a ON m.asset=a.id",
    )?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        active(cancel)?;
        let id: i64 = row.get(0)?;
        let hash: String = row.get(1)?;
        let ext: String = row.get(2)?;
        let path: String = row.get(3)?;
        let expected: u64 = row.get(4)?;
        let mut verify = || -> Result<bool> {
            ensure!(
                storage::relative(&hash, &ext)? == path,
                "Invalid original reference"
            );
            let source = storage::target(root, &hash, &ext, false)?;
            let before = source.symlink_metadata()?;
            if !before.is_file() || before.len() != expected {
                return Ok(false);
            }
            let digest = portable::digest(&source, cancel, |delta| {
                report.bytes = report.bytes.saturating_add(delta);
                if timer.elapsed().as_millis() >= 100 {
                    progress(report.bytes, total);
                    timer = Instant::now();
                }
            })?;
            let after = source.symlink_metadata()?;
            Ok(digest == hash
                && after.is_file()
                && after.len() == expected
                && before.modified()? == after.modified()?)
        };
        let result = verify();
        active(cancel)?;
        if !matches!(result, Ok(true)) {
            errors += 1;
            if sample.len() < 5 {
                sample.push(format!("#{id}"));
            }
        }
        report.checked += 1;
    }
    if errors > 0 {
        report.issues.push(format!("{errors} managed originals missing, unreadable, modified or incorrectly referenced ({}). Keep the source intact and restore a verified backup separately.",sample.join(", ")));
    }
    progress(report.bytes, total);
    Ok(())
}

fn inspect(
    root: &Path,
    cancel: &Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
    report: &mut Report,
) -> Result<()> {
    let mut db = database(root)?;
    let stop = cancel.clone();
    db.progress_handler(4096, Some(move || stop.load(Ordering::Relaxed)))?;
    let tx = db.transaction()?;
    ensure!(intact(&tx)?, "Catalog integrity failed");
    if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
        report
            .issues
            .push("Broken catalog references. Restore a verified backup into a new folder.".into());
    }
    match interrupted(root, &tx, cancel) {
        Ok(true) => report.issues.push(
            "Interrupted file operations found. Reconnect storage and reopen the library before backing up.".into()
        ),
        Err(_) => report.issues.push(
            "Original storage or staging directory unavailable. Check the drive and permissions.".into()
        ),
        _ => {}
    }
    active(cancel)?;
    // Check only existing derived records. A missing analysis, a recorded
    // extraction failure or a successfully recognized empty page can be valid.
    for (sql, message) in [
        (
            "SELECT 1 FROM discovery_dirty LIMIT 1",
            "Search updates are pending. Rebuild the search index.",
        ),
        (
            "SELECT 1 WHERE
              (SELECT total FROM counts WHERE scope='all') IS NOT (SELECT count(*) FROM assets WHERE trashed=0)
              OR (SELECT total FROM counts WHERE scope='trash') IS NOT (SELECT count(*) FROM assets WHERE trashed=1)
              OR (SELECT total FROM counts WHERE scope='all') IS NOT (SELECT count(*) FROM positions WHERE ordering='added')
              OR (SELECT total FROM counts WHERE scope='untagged') IS NOT (SELECT count(*) FROM positions WHERE ordering='untagged')",
            "Catalog counts or browsing positions are inconsistent. Recover from a verified backup.",
        ),
        (
            "SELECT 1 WHERE (SELECT bytes FROM cache_usage WHERE id=1)
                IS NOT (SELECT coalesce(sum(bytes),0) FROM thumbnails)",
            "Thumbnail cache accounting is inconsistent. Refresh the thumbnails.",
        ),
        (
            "SELECT 1 FROM assets a LEFT JOIN managed m ON a.id=m.asset
             WHERE (a.preview<0 AND (a.preview<>-a.id OR m.asset IS NULL))
                OR (m.asset IS NULL AND a.path GLOB 'originals/??/*') LIMIT 1",
            "Some assets have broken managed file links. Restore from a verified backup.",
        ),
        (
            "SELECT 1 FROM color_analysis c LEFT JOIN swatches s ON c.asset=s.asset
             WHERE c.version>0 GROUP BY c.asset
             HAVING coalesce(sum(s.share),0)<>10000 OR min(s.slot)<>0 OR max(s.slot)+1<>count(*) LIMIT 1",
            "Color index coverage is inconsistent. Reindex colors from the color picker.",
        ),
        (
            "SELECT 1 FROM ai_ocr o LEFT JOIN ai_text t ON o.asset=t.rowid
             WHERE o.version>0 AND o.bytes IS NOT length(CAST(t.body AS BLOB))
             UNION ALL SELECT 1 FROM ai_text t LEFT JOIN ai_ocr o ON t.rowid=o.asset
             WHERE o.asset IS NULL OR o.version<0 LIMIT 1",
            "OCR text and its index disagree. Review the OCR index in Local AI.",
        ),
    ] {
        if tx.prepare(sql)?.exists([])? {
            report.issues.push(message.into());
        }
    }
    caches(root, &tx, cancel, report)?;
    originals(root, &tx, cancel, progress, report)?;
    tx.rollback()?;
    active(cancel)?;
    // FTS5's documented integrity-check is issued as an INSERT. Isolate it in
    // a rollback-only transaction after all file I/O to minimize writer time.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if discovery::dispatch(&tx, serde_json::json!({"action":"check"})).is_err() {
        report.issues.push(
            "Search index validation failed. Rebuild the search index and check again.".into(),
        );
    }
    tx.rollback()?;
    Ok(())
}

pub fn check(
    root: &Path,
    expected_id: &str,
    cancel: &Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<Report> {
    active(cancel)?;
    let mut report = Report::default();
    if storage::folder(root).is_err()
        || !matches!(registry::identity(root), Ok(Some(id)) if id == expected_id)
    {
        report.issues.push("Missing, mismatched or unsupported library manifest. Recover the matching manifest or restore a verified backup.".into());
    }
    if inspect(root, cancel, progress, &mut report).is_err() {
        report.issues.push("Catalog integrity check incomplete or failed. Check storage and access. If the problem persists, preserve this folder and restore a verified backup separately.".into());
    }
    active(cancel)?;
    Ok(report)
}

pub fn repair(
    lib: &mut library::Library,
    action: &str,
    cancel: &Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<()> {
    active(cancel)?;
    if let Some(entry) = lib.manager.as_ref() {
        registry::attached(entry)?;
    }
    ensure!(
        registry::identity(&lib.root)?.is_some(),
        "Reopen the correct library before recovery"
    );
    if !matches!(action, "search" | "thumbnails") {
        bail!("Unknown recovery operation");
    }
    progress(0, 1);
    let stop = cancel.clone();
    // Keep the progress handler on a dedicated connection. A failed or
    // interrupted rebuild cannot leak a callback onto the active catalog.
    let mut db = database(&lib.root)?;
    db.progress_handler(4096, Some(move || stop.load(Ordering::Relaxed)))?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    ensure!(
        intact(&tx)? && !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "Damaged catalog. Keep it intact and restore a verified backup instead."
    );
    if action == "thumbnails" {
        // A stale zero total would otherwise prevent the eviction loop from
        // visiting tracked files. Never derive paths from untrusted text.
        let dir = lib.root.join("thumbnails");
        ensure!(!storage::linked(&dir), "Unsafe thumbnail directory");
        if !dir.try_exists()? {
            fs::create_dir(&dir)?;
        }
        storage::folder(&dir)?;
        ensure!(
            !tx.prepare("SELECT 1 FROM thumbnails WHERE bytes<=0 OR edge NOT IN (128,160,256,320,512,1440) LIMIT 1")?.exists([])?,
            "Invalid thumbnail records. Preserve the library and restore a verified backup."
        );
        tx.execute(
            "INSERT OR REPLACE INTO cache_usage(id,bytes) SELECT 1,coalesce(sum(bytes),0) FROM thumbnails",
            [],
        )?;
        active(cancel)?;
        tx.commit()?;
        return portable::clean(lib, cancel, progress);
    }
    discovery::dispatch(&tx, serde_json::json!({"action":"rebuild"}))
        .context("Search rebuild failed. The previous index is preserved.")?;
    active(cancel)?;
    tx.commit()?;
    lib.view = None;
    lib.recent = Default::default();
    progress(1, 1);
    Ok(())
}

#[cfg(test)]
mod tests;
