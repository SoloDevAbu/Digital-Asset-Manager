use crate::{
    catalog::Info,
    import::{self, Control, Report, Sources},
    job, library, manage, storage, Reply, Shared, State,
};
use anyhow::{ensure, Context, Result};
use std::{
    path::PathBuf,
    sync::{atomic::Ordering::SeqCst, Arc},
};
use tauri::{ipc::Channel, DragDropEvent, Emitter, Manager, Window, WindowEvent};

pub fn event(window: &Window, event: &WindowEvent) {
    let state = window.state::<Shared>();
    match event {
        WindowEvent::DragDrop(e) => {
            let mut point = None;
            let kind = match e {
                DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
                    point = Some(*position);
                    "enter"
                }
                DragDropEvent::Leave => "leave",
                DragDropEvent::Drop { paths, position } => {
                    point = Some(*position);
                    *state.dropped.lock().unwrap() = paths.clone();
                    "drop"
                }
                _ => return,
            };
            let _ = window.emit("library-drop", (kind, point));
        }
        WindowEvent::Destroyed => crate::integrations::shutdown(&state),
        WindowEvent::CloseRequested { api, .. } => {
            if state.libraries.busy() {
                api.prevent_close();
                let _ = window.emit("library-busy", ());
                return;
            }
            if state.board_dirty.load(SeqCst)
                || state.drafting.load(SeqCst)
                || state.organizing.load(SeqCst)
            {
                api.prevent_close();
                let _ = window.emit("pending-edit", ());
                return;
            }
            if let Some(ctrl) = state.task.lock().unwrap().as_ref() {
                ctrl.set("cancel");
            }
        }
        _ => (),
    }
}
pub(crate) struct Lease<'a>(&'a State);
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        self.0.task.lock().unwrap().take();
    }
}
pub(crate) fn reserve(s: &State, session: u64, ctrl: Arc<Control>) -> Result<(PathBuf, Lease<'_>)> {
    reserve_inner(s, session, ctrl, true)
}
pub(crate) fn inspection(s: &State, session: u64) -> Result<(PathBuf, Lease<'_>)> {
    reserve_inner(s, session, Arc::default(), false)
}
fn reserve_inner(
    s: &State,
    session: u64,
    ctrl: Arc<Control>,
    require_identity: bool,
) -> Result<(PathBuf, Lease<'_>)> {
    s.with(session, |lib| {
        if let Some(entry) = lib.manager.as_ref() {
            if require_identity {
                crate::registry::attached(entry)?;
            } else {
                // Inspect damaged manifests only on the registered volume and catalog.
                crate::registry::same_binding(entry)?;
            }
        }
        ensure!(!s.organizing.load(SeqCst), "Finish the current edit first");
        let mut lock = s.task.lock().unwrap();
        ensure!(lock.is_none(), "Another library operation is running");
        *lock = Some(ctrl);
        Ok((lib.root.clone(), Lease(s)))
    })
}
pub(crate) fn choose(mode: &str, state: &State) -> Result<Option<Sources>> {
    #[cfg(any(feature = "bench-ui", feature = "native-smoke"))]
    if mode == "files" || mode == "folders" {
        let path =
            PathBuf::from(std::env::var_os("DAM_TEST_SOURCE").context("Missing smoke source")?);
        return Ok(Some(Sources::Paths(vec![path])));
    }
    let dialog = rfd::FileDialog::new();
    let paths = match mode {
        "files" => dialog.set_title("Import files").pick_files(),
        "folders" => dialog.set_title("Import folders").pick_folders(),
        "drop" => Some(std::mem::take(&mut *state.dropped.lock().unwrap())),
        "retry" => return Ok(state.retry.lock().unwrap().take().map(Sources::Retry)),
        _ => anyhow::bail!("Unknown import source"),
    };
    Ok(paths.map(Sources::Paths))
}

#[tauri::command]
pub async fn start_import(
    app: tauri::AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    mode: String,
    destination: Option<(String, i64)>,
    workers: usize,
    progress: Channel<serde_json::Value>,
) -> Reply<Option<(Report, Info)>> {
    let result = job(&state, move |s| {
        // Hold the lease throughout validation and copying so a destination
        // cannot be deleted and its ID reused between batches.
        let control = Arc::new(Control::with_destination(destination.clone()));
        let (root, _lease) = reserve(s, session, control.clone())?;
        if let Some((kind, id)) = &destination {
            ensure!(
                matches!(kind.as_str(), "folder" | "collection"),
                "Invalid import destination"
            );
            s.with(session, |lib| {
                crate::organization::exists(&lib.db, kind, *id)
            })?;
        }
        let Some(sources) = choose(&mode, s)? else {
            return Ok(None);
        };
        let mut count = 0;
        let mut refreshed = std::time::Instant::now();
        let mut report = import::run(&root, sources, workers, &control, |report| {
            let info = if count != report.imported
                && (count == 0 || refreshed.elapsed().as_millis() >= 600)
            {
                refreshed = std::time::Instant::now();
                count = report.imported;
                s.with(session, |lib| lib.info(session)).ok()
            } else {
                None
            };
            let _ = progress.send(serde_json::json!([report, info]));
        })?;
        *s.retry.lock().unwrap() = report.retry.take();
        if !report.matches.is_empty(){
          s.with(session,|lib|{
            let tx=lib.db.transaction()?;
            for (name,id) in &report.matches{
                tx.execute("INSERT INTO prevented(asset,filename,checked) SELECT asset,?,unixepoch() FROM managed WHERE asset=?",rusqlite::params![name,id])?;
            }
            tx.execute("DELETE FROM prevented WHERE id<=(SELECT id FROM prevented ORDER BY id DESC LIMIT 1 OFFSET 1000)",[])?;
            tx.commit()?;
            Ok(())
          })?;
        }
        let info = s.with(session, |lib| lib.info(session))?;
        Ok(Some((report, info)))
    })
    .await?;
    if result.as_ref().is_some_and(|(r, _)| r.imported > 0) {
        crate::color_jobs::schedule(&state, app, session, false);
    }
    Ok(result)
}
#[tauri::command]
pub fn control_import(state: tauri::State<'_, Shared>, session: u64, action: String) -> Reply<()> {
    if session != state.session.load(SeqCst) {
        return Err("Library changed".into());
    }
    if let Some(control) = state.task.lock().unwrap().as_ref() {
        control.set(&action);
    }
    Ok(())
}

#[tauri::command]
pub async fn storage_info(state: tauri::State<'_, Shared>, session: u64) -> Reply<Info> {
    job(&state, move |s| s.with(session, |lib| lib.info(session))).await
}

#[tauri::command]
pub async fn manage_assets(
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    ids: Vec<i64>,
    confirm: Option<bool>,
    selection: Option<crate::catalog::RangeSelection>,
) -> Reply<Info> {
    job(&state, move |s| {
        ensure!(ids.len() <= 1000, "Use ranges for large selections");
        let lease = if selection.is_some() || matches!(action.as_str(), "empty" | "delete") {
            Some(reserve(s, session, Arc::default())?)
        } else {
            None
        };
        let ids = match selection {
            Some(spec) => s.with(session, |lib| lib.resolve(spec))?,
            None => ids,
        };
        match action.as_str() {
            "empty" | "delete" => {
                ensure!(confirm == Some(true), "Confirm permanent deletion");
                let root = &lease.as_ref().unwrap().0;
                let mut db = library::writer(&root)?;
                manage::purge(&root, &mut db, &ids, action == "empty")?;
            }
            "paths" => {
                let paths = s.with(session, |lib| {
                    let mut text = String::new();
                    for id in &ids {
                        let path = storage::managed(&lib.root, &lib.db, *id)?;
                        if !text.is_empty() {
                            text.push_str(if cfg!(windows) { "\r\n" } else { "\n" });
                        }
                        text.push_str(&path.to_string_lossy());
                        ensure!(
                            text.len() <= 32 << 20,
                            "Select fewer paths for the clipboard"
                        );
                    }
                    Ok(text)
                })?;
                let mut clip = s.clipboard.lock().unwrap();
                if clip.is_none() {
                    *clip = Some(arboard::Clipboard::new()?);
                }
                clip.as_mut().unwrap().set_text(paths)?;
            }
            "open" | "reveal" | "path" | "name" => {
                let id = *ids.first().context("No selection")?;
                let (path, name) = s.with(session, |lib| {
                    let name: String =
                        lib.db
                            .query_row("SELECT coalesce(o.filename,a.name) FROM assets a LEFT JOIN original_names o ON o.asset=a.id WHERE a.id=?", [id], |r| r.get(0))?;
                    Ok((
                        if action == "name" {
                            PathBuf::new()
                        } else {
                            storage::managed(&lib.root, &lib.db, id)?
                        },
                        name,
                    ))
                })?;
                if action == "name" || action == "path" {
                    let mut clip = s.clipboard.lock().unwrap();
                    if clip.is_none() {
                        *clip = Some(arboard::Clipboard::new()?);
                    }
                    clip.as_mut().unwrap().set_text(if action == "name" {
                        name
                    } else {
                        path.to_string_lossy().into_owned()
                    })?;
                } else {
                    manage::launch(&path, action == "reveal")?;
                }
            }
            _ if ids.len() > 1000 => {
                let mut db = library::writer(&lease.as_ref().unwrap().0)?;
                for chunk in ids.chunks(512) {
                    manage::change(&mut db, chunk, &action)?;
                }
            }
            _ => s.with(session, |lib| manage::change(&mut lib.db, &ids, &action))?,
        }
        s.with(session, |lib| {
            if !matches!(
                action.as_str(),
                "open" | "reveal" | "name" | "path" | "paths"
            ) {
                lib.view = None;
            }
            lib.info(session)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_lease_blocks_a_second_writer_and_releases() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let state = State::default();
        *state.active.lock().unwrap() = Some(library::create(tmp.path(), "Studio")?);
        let (_, lease) = reserve(&state, 0, Arc::default())?;
        assert!(reserve(&state, 0, Arc::default()).is_err());
        drop(lease);
        assert!(reserve(&state, 0, Arc::default()).is_ok());
        Ok(())
    }
}
