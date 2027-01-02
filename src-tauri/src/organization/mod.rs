//! All organization edits are catalog-only. Resolve the original selection
//! before releasing the reader and recheck its revision inside the writer.
pub(crate) mod batch;
mod edits;
pub mod export;
mod metadata;
mod nodes;
mod read;
#[cfg(test)]
mod tests;

use crate::{
    catalog::{Info, RangeSelection},
    job, library, Reply, Shared,
};
use anyhow::{ensure, Context, Result};
use rusqlite::{Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use tauri::ipc::Channel;

// Resolve the selection only once. Membership and metadata must describe the same WAL snapshot.
pub(crate) fn properties(db: &Connection, ids: &[i64]) -> Result<Value> {
    let mut values = metadata::read(db, ids)?;
    values["membership"] = read::membership(db, ids)?;
    Ok(values)
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Request {
    pub action: String,
    pub expected: Option<i64>,
    pub mode: String,
    pub data: Value,
    pub kind: String,
    pub id: i64,
    pub value: i64,
    pub ids: Vec<i64>,
    pub selection: Option<RangeSelection>,
    pub parent: Option<i64>,
    pub before: Option<i64>,
    pub name: String,
    pub description: String,
    pub color: String,
    pub icon: String,
    pub category: String,
    pub search: String,
    pub start: usize,
    pub filter: String,
    pub remove: bool,
    pub cover: Option<i64>,
    pub targets: Vec<i64>,
}
impl Request {
    pub(crate) fn resolve(&mut self, lib: &library::Library) -> Result<(Vec<i64>, Option<i64>)> {
        ensure!(
            self.ids.len() <= 1000 && self.targets.len() <= 1000,
            "Use a range for large selections"
        );
        if let Some(spec) = self.selection.take() {
            let rev = if spec.revision < 0 {
                lib.db
                    .query_row("SELECT revision FROM sequence", [], |r| r.get(0))?
            } else {
                spec.revision
            };
            return Ok((lib.resolve(spec)?, Some(rev)));
        }
        Ok((std::mem::take(&mut self.ids), None))
    }
}

#[cfg(feature = "bench-ui")]
pub static BROWSE_READS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[tauri::command]
pub async fn org_read(
    state: tauri::State<'_, Shared>,
    session: u64,
    mut request: Request,
) -> Reply<Value> {
    #[cfg(feature = "bench-ui")]
    if request.action == "browse" {
        BROWSE_READS.fetch_add(1, SeqCst);
    }
    job(&state, move |s| {
        if request.action == "plan" {
            let (root, ids, rev) = s.with(session, |lib| {
                let (ids, rev) = request.resolve(lib)?;
                Ok((lib.root.clone(), ids, rev))
            })?;
            let db = library::writer(&root)?;
            let tx = db.unchecked_transaction()?;
            let revision: i64 =
                tx.query_row("SELECT revision FROM sequence", [], |row| row.get(0))?;
            ensure!(
                rev.is_none_or(|v| v == revision) && request.expected.is_none_or(|v| v == revision),
                "Selection changed. Reopen the batch dialog."
            );
            let mut preview =
                batch::plan(&tx, &request.data, &ids, request.kind == "export", |_| {
                    Ok(())
                })?;
            preview["revision"] = json!(revision);
            return Ok(preview);
        }
        if matches!(request.action.as_str(), "summary" | "properties")
            && request.selection.is_some()
        {
            let (db, ids, rev) = s.with(session, |lib| {
                let (ids, rev) = request.resolve(lib)?;
                Ok((library::writer(&lib.root)?, ids, rev))
            })?;
            let result = if request.action == "properties" {
                let tx = db.unchecked_transaction()?;
                let result = properties(&tx, &ids)?;
                tx.commit()?;
                result
            } else {
                read::summary(&db, &ids)?
            };
            ensure!(
                rev == Some(db.query_row("SELECT revision FROM sequence", [], |r| r.get(0))?),
                "Selection changed"
            );
            return Ok(result);
        }
        s.with(session, |lib| match request.action.as_str() {
            "properties" => {
                ensure!(
                    request.ids.len() <= 1000,
                    "Use a selection for more than 1000 assets"
                );
                metadata::read(&lib.db, &request.ids)
            }
            "markers" => {
                let text: Option<String> = lib
                    .db
                    .prepare_cached(
                        "SELECT (SELECT value FROM properties WHERE asset=? AND key='notes')",
                    )?
                    .query_row([request.id], |row| row.get(0))?;
                Ok(json!(text))
            }
            "browse" => read::browse(&lib.db, &request),
            "trail" => read::trail(&lib.db, &request),
            "summary" => {
                let (ids, _) = request.resolve(lib)?;
                read::summary(&lib.db, &ids)
            }
            "viewed" => record_views(lib, &request.ids),
            _ => anyhow::bail!("Unknown organization query"),
        })
    })
    .await
}

fn record_views(lib: &mut library::Library, ids: &[i64]) -> Result<Value> {
    ensure!(ids.len() <= 64, "History batch too large");
    let tx = lib.db.transaction()?;
    tx.execute("INSERT INTO viewed SELECT a.id,coalesce((SELECT max(stamp) FROM viewed),0)+j.key+1 FROM json_each(?) j JOIN assets a ON a.id=j.value WHERE a.trashed=0 ON CONFLICT(asset) DO UPDATE SET stamp=excluded.stamp",[serde_json::to_string(ids)?])?;
    tx.execute("DELETE FROM viewed WHERE asset IN (SELECT asset FROM viewed ORDER BY stamp DESC LIMIT -1 OFFSET 512)",[])?;
    let n: i64 = tx.query_row(
        "SELECT count(*) FROM viewed v CROSS JOIN assets a ON a.id=v.asset WHERE trashed=0",
        [],
        |r| r.get(0),
    )?;
    tx.commit()?;
    if lib.view.as_ref().is_some_and(|v| v.is_history()) {
        lib.view = None;
    }
    Ok(json!(n))
}

#[tauri::command]
pub fn cancel_edit(state: tauri::State<'_, Shared>, session: u64) {
    if state.session.load(SeqCst) == session {
        state.cancel_edit.store(true, SeqCst)
    }
}
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, SeqCst)
    }
}

#[tauri::command]
pub async fn organize(
    state: tauri::State<'_, Shared>,
    session: u64,
    mut request: Request,
    progress: Channel<usize>,
) -> Reply<Info> {
    job(&state, move |s| {
        let (root, ids, revision, _busy) = s.with(session, |lib| {
            ensure!(
                request.action != "delete" || s.task.lock().unwrap().is_none(),
                "Finish the import before deleting a destination"
            );
            if let Some(entry) = &lib.manager {
                crate::registry::attached(entry)?;
            }
            ensure!(!s.organizing.swap(true, SeqCst), "Another edit is running");
            let busy = Busy(&s.organizing);
            s.cancel_edit.store(false, SeqCst);
            let (ids, revision) = request.resolve(lib)?;
            Ok((lib.root.clone(), ids, revision, busy))
        })?;
        let mut db = library::writer(&root)?;
        let cancel = s.cancel_edit.clone();
        db.progress_handler(10000, Some(move || cancel.load(SeqCst)))?;
        write(&mut db, &request, &ids, revision, |pct| {
            ensure!(!s.cancel_edit.load(SeqCst), "Edit cancelled");
            if pct > 0 {
                let _ = progress.send(pct);
            }
            Ok(())
        })?;
        s.with(session, |lib| {
            let info = lib.info(session)?;
            if !matches!(request.action.as_str(), "expand" | "expandAll" | "nested") {
                // Changing a label cannot change a date/format/size ordering.
                // A concurrent import can, so only advance a known snapshot.
                if lib.revision + 1 == info.revision
                    && lib
                        .view
                        .as_ref()
                        .is_some_and(|v| v.stable_after_organization())
                {
                    lib.revision = info.revision;
                } else {
                    lib.view = None;
                }
            }
            Ok(info)
        })
    })
    .await
}

pub(super) fn write(
    db: &mut Connection,
    r: &Request,
    ids: &[i64],
    revision: Option<i64>,
    mut check: impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(rev) = revision.or(r.expected) {
        ensure!(r.expected.is_none_or(|v| v == rev), "Preview changed");
        ensure!(
            rev == tx.query_row("SELECT revision FROM sequence", [], |row| row
                .get::<_, i64>(0))?,
            "Library changed. Select the assets again."
        );
    }
    check(0)?;
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS affected(id INTEGER PRIMARY KEY);")?;
    match r.action.as_str() {
        "batchRename" => batch::rename(&tx, r, ids, &mut check)?,
        "property" => metadata::change(&tx, r, ids, &mut check)?,
        "field" => metadata::definition(&tx, r)?,
        "aiAccept" => {
            ensure!(
                r.kind == "tag"
                    && !r.remove
                    && r.mode.is_empty()
                    && !r.name.trim().is_empty()
                    && !r.name.contains([',', '\n']),
                "Choose a single tag"
            );
            for id in ids {
                ensure!(tx.execute("UPDATE ai_suggestions SET decision=? WHERE asset=? AND label=? AND decision IS NULL AND EXISTS(SELECT 1 FROM assets WHERE id=? AND trashed=0)",rusqlite::params![r.name,id,r.description,id])?==1,"Suggestion changed");
            }
            edits::assign(&tx, r, ids, &mut check)?;
        }
        "assign" => edits::assign(&tx, r, ids, &mut check)?,
        "undo" | "redo" => edits::replay(&tx, r.action == "undo", &mut check)?,
        _ => nodes::change(&tx, r)?,
    }
    if matches!(
        r.action.as_str(),
        "expand" | "expandAll" | "move" | "delete" | "create" | "undo" | "redo"
    ) {
        tx.execute("INSERT INTO preferences VALUES('tree_version','1') ON CONFLICT(key) DO UPDATE SET value=value+1",[])?;
    }
    if !matches!(r.action.as_str(), "expand" | "expandAll" | "nested") {
        tx.execute("UPDATE sequence SET revision=revision+1", [])?;
        // Keep the newest complete gestures. Never split a large gesture.
        tx.execute("DELETE FROM edits WHERE id IN (SELECT id FROM (SELECT id,row_number() OVER w AS step,sum(n) OVER w AS used FROM edits WINDOW w AS (ORDER BY id DESC)) WHERE step>40 OR used>1000000)",[])?;
    }
    crate::discovery::flush(&tx)?;
    if matches!(r.action.as_str(), "delete" | "merge") {
        crate::discovery::repair_links(
            &tx,
            &r.kind,
            if r.action == "merge" { r.value } else { 0 },
        )?;
    }
    check(100)?;
    tx.commit()?;
    Ok(())
}

fn table(kind: &str) -> Result<&'static str> {
    Ok(match kind {
        "folder" => "folders",
        "collection" => "collections",
        "tag" => "tags",
        "label" => "labels",
        _ => anyhow::bail!("Unknown organization type"),
    })
}
fn named(name: &str) -> Result<String> {
    let name = library::clean_name(name);
    ensure!(
        !name.is_empty() && name.len() <= 240 && !name.contains('\0'),
        "Enter a shorter, non-empty name"
    );
    Ok(name)
}
pub(crate) fn exists(db: &Connection, kind: &str, id: i64) -> Result<()> {
    db.query_row(
        &format!("SELECT 1 FROM {} WHERE id=?", table(kind)?),
        [id],
        |_| Ok(()),
    )
    .context("Destination no longer exists")
}
