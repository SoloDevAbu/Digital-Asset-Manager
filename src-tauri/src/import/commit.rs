use super::{prepare::Prepared, Report};
use crate::storage;
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

pub fn bump(db: &Connection, scope: &str, n: i64) -> Result<()> {
    db.prepare_cached("INSERT INTO counts VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET total=total+excluded.total")?.execute(params![scope,n])?;
    Ok(())
}
fn insert(db: &Connection, id: i64, f: &Prepared) -> Result<()> {
    let path = storage::relative(&f.hash, &f.ext)?;
    let format = f.ext.to_ascii_uppercase();
    let m = &f.media;
    db.prepare_cached("INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified,preview) VALUES(?,?,?,?,?,?,?,unixepoch(),?,?,?)")?
 .execute(params![id,f.name,path,format,m.width,m.height,f.bytes,f.created,f.modified,m.preview.then_some(-id)])?;
    db.prepare_cached("INSERT INTO managed(asset,digest,ext,mime,status) VALUES(?,?,?,?,?)")?
        .execute(params![
            id,
            f.hash,
            f.ext,
            m.mime,
            if m.preview { "ready" } else { "original only" }
        ])?;
    if m.mime.starts_with("font/") {
        crate::fonts::store(db, id, f.font.as_ref())?;
    }
    db.prepare_cached("INSERT INTO positions VALUES('added',?1,?2),('untagged',?1,?2)")?
        .execute(params![-id - 1, id])?;
    db.prepare_cached("INSERT INTO search(rowid,name,asset) VALUES(?,?,?)")?
        .execute(params![-id, f.name, id])?;
    bump(db, &format!("format:{format}"), 1)?;
    bump(db, "bytes", f.bytes as i64)?;
    db.prepare_cached("DELETE FROM pending WHERE digest=?")?
        .execute([&f.hash])?;
    Ok(())
}
fn begin(db: &mut Connection) -> Result<rusqlite::Transaction<'_>> {
    super::acquire(|| {
        Ok(rusqlite::Transaction::new_unchecked(
            db,
            rusqlite::TransactionBehavior::Immediate,
        )?)
    })
}

pub fn commit(
    root: &Path,
    db: &mut Connection,
    batch: &mut Vec<(PathBuf, Prepared)>,
    report: &mut Report,
    control: &super::Control,
) -> Result<()> {
    if batch.is_empty() {
        return Ok(());
    }
    let tx = begin(db)?;
    let mut next: i64 = tx.query_row(
        "SELECT max(last_id,coalesce((SELECT max(id) FROM assets),0)) FROM sequence",
        [],
        |r| r.get(0),
    )?;
    let first_id = next;
    let mut seen = HashMap::new();
    let mut ready = vec![];
    for (source, file) in batch.drain(..) {
        let existing = tx
            .prepare_cached("SELECT asset FROM managed WHERE digest=?")?
            .query_row([&file.hash], |r| r.get::<_, i64>(0))
            .optional()?
            .or_else(|| seen.get(&file.hash).copied());
        if let Some(id) = existing {
            report.duplicates += 1;
            if report.matches.len() < 30 {
                report.matches.push((file.name, id));
            }
            continue;
        }
        let dest = storage::target(root, &file.hash, &file.ext, true)?;
        tx.prepare_cached("INSERT INTO pending VALUES(?,?)")?
            .execute(params![file.hash, file.ext])?;
        next += 1;
        seen.insert(file.hash.clone(), next);
        ready.push((next, source, file, dest));
    }
    tx.commit()?;
    if ready.is_empty() {
        return Ok(());
    }
    // Journal first, then publish each file without replacing existing paths.
    let mut saved = vec![];
    for (id, source, mut file, dest) in ready {
        if let Err(e) = file.file.take().unwrap().persist_noclobber(&dest) {
            db.execute("DELETE FROM pending WHERE digest=?", [&file.hash])?;
            report.failure(&source, &e.to_string());
            continue;
        }
        saved.push((id, file));
    }
    let tx = begin(db)?;
    if control.attribution.is_some() {
        tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS affected(id INTEGER PRIMARY KEY);")?;
    }
    for (id, file) in &saved {
        insert(&tx, *id, file)?;
        if let Some(a) = &control.attribution {
            if !a.source.is_empty() || !a.description.is_empty() {
                tx.execute(
                    "INSERT INTO metadata(asset,description,source) VALUES(?,?,?)",
                    params![id, a.description, a.source],
                )?;
            }
            if let Some(target) = a.collection {
                tx.execute(
                    "INSERT INTO asset_collections VALUES(?,?)",
                    params![id, target],
                )?;
            }
            for tag in &a.tags {
                let key = tag.to_lowercase();
                tx.prepare_cached("INSERT INTO tags(name,normalized,touched) VALUES(?,?,unixepoch()) ON CONFLICT(normalized) DO NOTHING")?.execute(params![tag,key])?;
                tx.prepare_cached(
                    "INSERT OR IGNORE INTO asset_tags SELECT ?,id FROM tags WHERE normalized=?",
                )?
                .execute(params![id, key])?;
            }
            if !a.tags.is_empty() {
                tx.execute("INSERT INTO affected VALUES(?)", [id])?;
            }
        }
        if let Some((source, recipe, digest)) = &control.derived {
            ensure!(file.hash == *digest, "Staged derivative changed");
            tx.execute(
                "INSERT INTO image_lineage(child,source,recipe) VALUES(?,?,?)",
                params![id, source, recipe],
            )?;
        }
        if let Some((kind, target)) = &control.destination {
            let sql = match kind.as_str() {
                "folder" => "UPDATE assets SET folder=?1 WHERE id=?2",
                "collection" => "INSERT INTO asset_collections VALUES(?2,?1)",
                _ => anyhow::bail!("Unknown import destination"),
            };
            tx.prepare_cached(sql)?.execute(params![target, id])?;
        }
    }
    if control.attribution.is_some() {
        crate::library::sync_tags(&tx)?;
        crate::discovery::flush(&tx)?;
        tx.execute("INSERT INTO preferences VALUES('tree_version','1') ON CONFLICT(key) DO UPDATE SET value=value+1",[])?;
    }
    tx.execute(
        "INSERT INTO name_parts(rowid,name) SELECT id,name FROM assets WHERE id>? AND id<=?",
        params![first_id, next],
    )?;
    tx.execute("UPDATE sequence SET last_id=?, revision=revision+1", [next])?;
    tx.execute(
        "INSERT OR IGNORE INTO preferences VALUES('dynamic','1')",
        [],
    )?;
    bump(&tx, "all", saved.len() as i64)?;
    bump(&tx, "untagged", saved.len() as i64)?;
    tx.commit()?;
    report.imported += saved.len();
    Ok(())
}
