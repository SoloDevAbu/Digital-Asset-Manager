//! One active catalog. The registry lock serializes device settings across
//! processes. A second, process-local gate spans native pickers and transfers.
use crate::{
    catalog::Info,
    integrations, job,
    library::{self, Library},
    manage, portable,
    registry::{self, Patch, Registry},
    review, Reply, Shared, State,
};
use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex,
    },
};
#[cfg(any(not(feature = "native-smoke"), feature = "bench-ui"))]
use tauri::Manager as _;
use tauri::{ipc::Channel, AppHandle};

pub(crate) mod backup;
#[cfg(test)]
mod tests;

#[derive(Default)]
pub struct Manager {
    gate: Mutex<()>,
    recovery: Mutex<Option<(u64, PathBuf, String)>>,
    transfer: Mutex<Option<(u64, Arc<AtomicBool>)>>,
    #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
    sandbox: std::sync::OnceLock<tempfile::TempDir>,
}

impl Manager {
    pub fn busy(&self) -> bool {
        self.gate.try_lock().is_err()
    }
    fn enter(&self) -> Result<std::sync::MutexGuard<'_, ()>> {
        self.gate
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Finish the current library operation first"))
    }
    fn settings(&self, _app: &AppHandle) -> Result<PathBuf> {
        #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
        {
            if self.sandbox.get().is_none() {
                let _ = self.sandbox.set(tempfile::tempdir()?);
            }
            Ok(self.sandbox.get().unwrap().path().to_owned())
        }
        #[cfg(not(any(feature = "native-smoke", feature = "bench-ui")))]
        Ok(_app.path().app_data_dir()?)
    }
}

pub fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, SubmenuBuilder};
    #[cfg(target_os = "macos")]
    let menu = Menu::default(app)?;
    #[cfg(not(target_os = "macos"))]
    let menu = Menu::new(app)?;
    menu.append(
        &SubmenuBuilder::new(app, "Library")
            .text("manage-libraries", "Manage libraries…")
            .build()?,
    )?;
    Ok(menu)
}

#[derive(Serialize)]
pub struct View {
    #[serde(flatten)]
    registry: Registry,
    active: Option<Info>,
}

fn current(s: &State, session: u64) -> Result<std::sync::MutexGuard<'_, Option<Library>>> {
    let active = s
        .active
        .lock()
        .map_err(|_| anyhow::anyhow!("Library unavailable"))?;
    ensure!(
        if active.is_some() {
            session == s.session.load(SeqCst)
        } else {
            session == 0
        },
        "Library changed"
    );
    Ok(active)
}

fn ready(s: &State) -> Result<()> {
    ensure!(
        !s.drafting.load(SeqCst),
        "Save or cancel the pending inspector edit first"
    );
    ensure!(
        !s.board_dirty.load(SeqCst),
        "Finish saving the moodboard first"
    );
    ensure!(
        s.task.lock().unwrap().is_none() && !s.organizing.load(SeqCst),
        "Wait for the current operation to finish or cancel it first"
    );
    Ok(())
}

// Do not require a readable old disk to escape a disconnected library.
fn summarize(reg: &mut Registry, lib: &Library) -> Result<()> {
    let entry = lib.manager.as_ref().context("No library registration")?;
    let cached = reg.entry_mut(&entry.id)?;
    ensure!(
        cached.key == entry.key,
        "Registration changed in another window"
    );
    registry::attached(entry)?;
    (cached.count,cached.bytes) = lib.db.query_row(
        "SELECT coalesce((SELECT total FROM counts WHERE scope='all'),0),coalesce((SELECT total FROM counts WHERE scope='bytes'),0)", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
    cached.status = "available".into();
    Ok(())
}

fn install(s: &State, active: &mut Option<Library>, next: Option<Library>, session: u64) {
    s.session.store(session, SeqCst);
    s.libraries.recovery.lock().unwrap().take();
    s.ai.reset();
    s.viewer.clear();
    s.inspector.clear();
    s.font_scan.store(0, SeqCst);
    s.font_requests.lock().unwrap().clear();
    s.colors.reset(session);
    *s.review.lock().unwrap() = review::Results::default();
    s.latest.store(0, SeqCst);
    s.counts.fetch_add(1, SeqCst);
    s.preview.fetch_add(1, SeqCst);
    *s.retry.lock().unwrap() = None;
    s.dropped.lock().unwrap().clear();
    *active = next;
}

fn commit_switch(
    s: &State,
    active: &mut Option<Library>,
    settings: &Path,
    mut reg: Registry,
    mut next: Option<Library>,
    expected: Option<&str>,
    relink: bool,
) -> Result<View> {
    ready(s)?;
    let session = s.session.load(SeqCst) + 1;
    if let Some(old) = active.as_ref() {
        let _ = summarize(&mut reg, old);
    }
    let info = if let Some(lib) = &mut next {
        ensure!(lib.root.to_str().is_some(), "Choose a Unicode library path");
        let info = lib.info(session)?;
        lib.manager = Some(reg.register(&info, expected, relink)?);
        Some(info.registered(lib.manager.as_ref()))
    } else {
        reg.last = None;
        None
    };
    // Destination, migrations, session info and registry must all be usable
    // before invalidating any of the old session's capabilities.
    reg.save(settings)?;
    install(s, active, next, session);
    Ok(View {
        registry: reg,
        active: info,
    })
}

fn open_checked(path: &Path, expected: Option<&str>) -> Result<Library> {
    ensure!(
        path.is_dir(),
        "Library unavailable. Reconnect the drive or relink the library."
    );
    crate::storage::folder(path)?;
    let root = path.canonicalize()?;
    ensure!(root.to_str().is_some(), "Choose a Unicode library path");
    ensure!(
        !root
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(".dam-copy-")),
        "Choose a completed library, outside transfer staging"
    );
    if let Some(expected) = expected {
        let id = registry::identity(&root)?;
        ensure!(
            id.as_deref() == Some(expected),
            "Different library at this location. Check the drive or relink the library."
        );
    }
    library::open(&root)
}

fn switch(
    s: &State,
    settings: &Path,
    session: u64,
    action: &str,
    name: Option<&str>,
    chosen: Option<&Path>,
) -> Result<Option<View>> {
    let mut active = current(s, session)?;
    ready(s)?;
    let _lock = registry::lock(settings)?;
    let reg = Registry::load(settings)?;
    let mut expected = None;
    let startup = reg.default.clone().or_else(|| reg.last.clone());
    let next = match action {
        "close" => None,
        "restore" if chosen.is_none() => {
            if let Some(id) = startup.as_deref() {
                expected = Some(id);
                Some(open_checked(&reg.entry(id)?.path, expected)?)
            } else {
                let old = settings.join("last-library.json");
                if settings.join("libraries.json").try_exists()?
                    || settings.join("libraries.backup.json").try_exists()?
                    || !old.try_exists()?
                {
                    return Ok(None);
                }
                ensure!(
                    !crate::storage::linked(&old) && old.metadata()?.len() < 65536,
                    "Invalid startup location"
                );
                Some(open_checked(
                    &serde_json::from_slice::<PathBuf>(&fs::read(old)?)?,
                    None,
                )?)
            }
        }
        "switch" | "relink" => {
            let id = name.context("Select a registered library")?;
            expected = Some(id);
            let entry = reg.entry(id)?;
            ensure!(
                !active
                    .as_ref()
                    .and_then(|l| l.manager.as_ref())
                    .is_some_and(|e| e.id == id),
                "Close this library before relinking it"
            );
            let path = if action == "relink" {
                chosen.context("Choose the new library location")?
            } else {
                &entry.path
            };
            Some(open_checked(path, expected)?)
        }
        "create" => Some(library::create(
            &chosen.context("Choose a parent folder")?.canonicalize()?,
            name.context("Missing library name")?,
        )?),
        "open" | "restore" => Some(open_checked(chosen.context("Choose a folder")?, None)?),
        _ => bail!("Unknown library action"),
    };
    let view = commit_switch(
        s,
        &mut active,
        settings,
        reg,
        next,
        expected,
        action == "relink",
    )?;
    drop(active);
    s.editor.clear();
    Ok(Some(view))
}

#[tauri::command]
pub async fn library_action(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    name: Option<String>,
) -> Reply<Option<Info>> {
    #[cfg(feature = "bench-ui")]
    let start = std::time::Instant::now();
    let app_for_job = app.clone();
    let view = job(&state, move |s| {
        let _gate = s.libraries.enter()?;
        let settings = s.libraries.settings(&app_for_job)?;
        #[allow(unused_mut)]
        let mut choose = matches!(action.as_str(), "open" | "create" | "relink");
        #[allow(unused_mut)]
        let mut chosen = None;
        #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
        if action == "restore"
            || (action == "open" && std::env::var_os("DAM_SWITCH_BENCH").is_some())
        {
            let peer = std::env::var_os("DAM_SWITCH_PEER").filter(|_| action == "open");
            let path = PathBuf::from(
                peer.or_else(|| std::env::var_os("DAM_TEST_LIBRARY"))
                    .context("Choose an isolated test library")?,
            );
            ensure!(
                path.join(".dam-fixture").is_file(),
                "Expected a generated fixture library"
            );
            chosen = Some(path);
            choose = false;
        }
        if choose {
            let dialog = rfd::FileDialog::new().set_title(match action.as_str() {
                "create" => "Choose a parent folder for your new library",
                "relink" => "Locate the registered library",
                _ => "Choose a library folder",
            });
            let Some(path) = dialog.pick_folder() else {
                return Ok(None);
            };
            chosen = Some(path);
        }
        switch(
            s,
            &settings,
            session,
            &action,
            name.as_deref(),
            chosen.as_deref(),
        )
    })
    .await?;
    let Some(view) = view else { return Ok(None) };
    #[cfg(feature = "bench-ui")]
    if let Some(info) = &view.active {
        if std::env::var("DAM_AI_START").as_deref() == Ok("1")
            && (std::env::var_os("DAM_SWITCH_PEER").is_none() || info.session == 1)
        {
            let key = serde_json::to_string(&format!(
                "dam.local-ai.2/{}",
                info.device_key.as_deref().unwrap()
            ))
            .map_err(|e| e.to_string())?;
            app.get_webview_window("main").ok_or("Missing benchmark window")?
                .eval(format!(r#"localStorage.setItem({key}, JSON.stringify({{enabled:true,vision:true,ocr:true}}))"#)).map_err(|e|e.to_string())?;
        }
    }
    let epoch = view.active.as_ref().map_or(session + 1, |i| i.session);
    integrations::activate(&state, app, epoch);
    #[cfg(feature = "bench-ui")]
    if std::env::var_os("DAM_RESOURCE_TRACE").is_some() {
        println!("LIBRARY action_us={}", start.elapsed().as_micros());
    }
    Ok(view.active)
}

#[tauri::command]
pub async fn library_manager(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    id: Option<String>,
    patch: Option<Patch>,
) -> Reply<View> {
    job(&state, move |s| {
        let _gate = s.libraries.enter()?;
        let settings = s.libraries.settings(&app)?;
        manager(
            s,
            &settings,
            session,
            &action,
            id.as_deref().unwrap_or(""),
            patch,
        )
    })
    .await
}
fn manager(
    s: &State,
    settings: &Path,
    session: u64,
    action: &str,
    id: &str,
    patch: Option<Patch>,
) -> Result<View> {
    let mut active = current(s, session)?;
    let _lock = registry::lock(settings)?;
    let mut reg = Registry::load(settings)?;
    if let Some(lib) = active.as_ref() {
        if summarize(&mut reg, lib).is_err() {
            if let Some(entry) = &lib.manager {
                let _ = reg.check(&entry.id);
            }
        }
    }
    match action {
        "list" => {}
        "update" => reg.update(id, patch.context("Missing library changes")?)?,
        "check" => reg.check(id)?,
        "remove" => {
            ensure!(
                !active
                    .as_ref()
                    .and_then(|l| l.manager.as_ref())
                    .is_some_and(|e| e.id == id),
                "Close this library before removing it"
            );
            let entry = reg.entry(id)?;
            let _inactive = if registry::attached(entry).is_ok() {
                library::inactive_lock(&entry.path)?
            } else {
                None
            };
            reg.remove(id)?;
        }
        "default" => {
            reg.default = if id.is_empty() {
                None
            } else {
                Some(reg.entry(id)?.id.clone())
            }
        }
        "reveal" => {
            let entry = reg.entry(id)?;
            ensure!(entry.path.is_dir(), "Library unavailable");
            manage::launch(&entry.path, true)?;
        }
        _ => bail!("Unknown library command"),
    }
    if !matches!(action, "list" | "reveal") {
        reg.save(settings)?;
    }
    let info = active.as_mut().and_then(|lib| {
        let prev = lib.manager.as_ref()?;
        let entry = reg.entry(&prev.id).ok()?;
        if prev.key == entry.key {
            lib.manager = Some(entry.clone());
        }
        lib.info(session).ok()
    });
    Ok(View {
        registry: reg,
        active: info,
    })
}

#[tauri::command]
pub fn cancel_storage(state: tauri::State<'_, Shared>, session: u64) {
    if let Some((owner, cancel)) = state.libraries.transfer.lock().unwrap().as_ref() {
        if *owner == session {
            cancel.store(true, SeqCst);
        }
    }
}

#[tauri::command]
pub async fn library_storage(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    name: Option<String>,
    on_progress: Channel<(u64, u64)>,
) -> Reply<Option<View>> {
    let handle = app.clone();
    let view = job(&state, move |s| {
        let _gate = s.libraries.enter()?;
        let settings = s.libraries.settings(&handle)?;
        let cancel = Arc::new(AtomicBool::new(false));
        *s.libraries.transfer.lock().unwrap() = Some((session, cancel.clone()));
        let parent = if matches!(action.as_str(), "copy" | "relocate") {
            let Some(path) = rfd::FileDialog::new()
                .set_title("Choose a destination parent folder")
                .pick_folder()
            else {
                s.libraries.transfer.lock().unwrap().take();
                return Ok(None);
            };
            Some(path)
        } else {
            None
        };
        let result = storage(
            s,
            &settings,
            session,
            &action,
            parent.as_deref().zip(name.as_deref()),
            &cancel,
            |done, total| {
                if on_progress.send((done, total)).is_err() {
                    cancel.store(true, SeqCst);
                }
            },
        );
        s.libraries.transfer.lock().unwrap().take();
        result.map(Some)
    })
    .await?;
    if let Some(next) = view
        .as_ref()
        .and_then(|v| v.active.as_ref())
        .filter(|l| l.session != session)
    {
        integrations::activate(&state, app, next.session);
    }
    Ok(view)
}

// Quiesce catalog mutations for a snapshot. This runs on the blocking pool;
// progress and cancellation never acquire the active mutex.
fn storage(
    s: &State,
    settings: &Path,
    session: u64,
    action: &str,
    destination: Option<(&Path, &str)>,
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(u64, u64),
) -> Result<View> {
    let mut active = current(s, session)?;
    ready(s)?;
    let lib = active.as_mut().context("Open a library first")?;
    let entry = lib.manager.clone().context("Reopen this library")?;
    let _lock = registry::lock(settings)?;
    let mut reg = Registry::load(settings)?;
    summarize(&mut reg, lib)?;
    match action {
        "copy" | "relocate" => {
            let (parent, name) = destination.context("Name the new folder")?;
            let relocate = action == "relocate";
            let dest = portable::copy(lib, parent, name, relocate, cancel, &progress)?;
            let copy = open_checked(&dest, relocate.then_some(entry.id.as_str()))
                .context("Verified destination was saved but could not be opened")?;
            if relocate {
                let view = commit_switch(
                    s,
                    &mut active,
                    settings,
                    reg,
                    Some(copy),
                    Some(&entry.id),
                    true,
                )
                .context("Verified destination was saved. Relink it manually to finish")?;
                drop(active);
                s.editor.clear();
                return Ok(view);
            }
            let last = reg.last.clone();
            let mut info = copy.info(session)?;
            info.name = name.to_owned();
            reg.register(&info, None, false)
                .context("Verified copy was saved. Open it manually to register")?;
            reg.last = last;
        }
        "clean" | "measure" => {
            if action == "clean" {
                portable::clean(lib, cancel, &progress)?;
            }
            let result = portable::measure(lib, cancel, progress)?;
            reg.entry_mut(&entry.id)?.storage = Some(result);
        }
        _ => bail!("Unknown storage command"),
    }
    let info = lib.info(session)?;
    reg.save(settings)?;
    lib.manager = Some(reg.entry(&entry.id)?.clone());
    Ok(View {
        registry: reg,
        active: Some(info),
    })
}
