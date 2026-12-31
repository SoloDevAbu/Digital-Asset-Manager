//! Device-local opt-in integrations. Only the running application acquires catalog leases.
mod browser;
pub mod share;
mod watch;
#[path = "../../../connector/src/wire.rs"]
mod wire;
use crate::{
    import::{self, Attribution, Control, Sources},
    job, library, operations, organization, Reply, Shared, State,
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub(crate) use share::clipboard;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager as _};

#[derive(Default)]
pub struct Manager {
    active: Mutex<Active>,
    log: Mutex<Vec<String>>,
    drag: Mutex<Option<tempfile::TempDir>>,
}
#[derive(Default)]
struct Active {
    session: u64,
    prefs: PathBuf,
    rules: Vec<Rule>,
    workers: Vec<watch::Worker>,
    bridge: Option<browser::Bridge>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Options {
    recursive: bool,
    include: String,
    exclude: String,
    tags: String,
    folder: Option<i64>,
    collection: Option<i64>,
    existing: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Rule {
    dir: PathBuf,
    enabled: bool,
    options: Options,
    since: u64,
}

#[derive(Clone)]
struct ContextState {
    state: std::sync::Weak<State>,
    session: u64,
    app: Option<AppHandle>,
}
impl ContextState {
    fn event(&self, text: String, refresh: bool) {
        let Some(s) = self.state.upgrade() else {
            return;
        };
        if s.session.load(SeqCst) != self.session {
            return;
        }
        let mut entries = s.integrations.log.lock().unwrap();
        entries.insert(0, text.clone());
        entries.truncate(30);
        drop(entries);
        if let Some(app) = &self.app {
            let info = if refresh {
                crate::color_jobs::schedule(&s, app.clone(), self.session, false);
                s.with(self.session, |l| l.info(self.session)).ok()
            } else {
                None
            };
            let _ = app.emit(
                "integration-update",
                json!({"session":self.session,"info":info,"message":text}),
            );
        }
    }
    fn import(
        &self,
        paths: Vec<PathBuf>,
        opts: &Options,
        source: String,
        description: String,
        live: &AtomicBool,
    ) -> Result<(usize, usize, usize)> {
        let state = self.state.upgrade().context("Closed")?;
        let mut ctrl = Control::with_destination(opts.folder.map(|id| ("folder".into(), id)));
        ctrl.attribution = Some(Attribution {
            tags: tags(&opts.tags)?,
            source,
            description,
            collection: opts.collection,
        });
        let ctrl = Arc::new(ctrl);
        let mut tries = 0;
        let (root, _lease) = loop {
            ensure!(live.load(SeqCst), "Stopped");
            match operations::reserve(&state, self.session, ctrl.clone()) {
                Ok(v) => break v,
                Err(e) if tries >= 40 || state.session.load(SeqCst) != self.session => {
                    return Err(e)
                }
                _ => {
                    tries += 1;
                    thread::sleep(Duration::from_millis(200));
                }
            }
        };
        validate(&state, self.session, opts)?;
        let r = import::run(&root, Sources::Paths(paths), 1, &ctrl, |_| {
            if !live.load(SeqCst) {
                ctrl.set("cancel")
            }
        })?;
        Ok((r.imported, r.duplicates, r.failed))
    }
}
fn tags(raw: &str) -> Result<Vec<String>> {
    let t: Vec<_> = raw
        .split([',', '\n'])
        .map(library::clean_name)
        .filter(|v| !v.is_empty())
        .collect();
    ensure!(
        raw.len() <= 2048
            && t.len() <= 64
            && t.iter()
                .all(|s| s.len() <= 240 && !s.chars().any(char::is_control)),
        "Use up to 64 short tags"
    );
    Ok(t)
}
fn validate(s: &State, session: u64, opt: &Options) -> Result<()> {
    tags(&opt.tags)?;
    ensure!(
        opt.include.len() + opt.exclude.len() <= 1024,
        "Too many formats"
    );
    s.with(session, |l| {
        for (kind, id) in [("folder", opt.folder), ("collection", opt.collection)] {
            if let Some(id) = id {
                organization::exists(&l.db, kind, id)?;
            }
        }
        Ok(())
    })
}
fn destinations(s: &State, session: u64) -> Result<Value> {
    s.with(session, |l| {
        let list = |table: &str| -> Result<Vec<(i64, String)>> {
            let mut q = l.db.prepare(&format!(
                "SELECT id,substr(name,1,80) FROM {table} ORDER BY name,id LIMIT 150"
            ))?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        Ok(json!({"folders":list("folders")?,"collections":list("collections")?}))
    })
}
// A scan bookmark advances only after processing all preceding candidates.
// A crash can thus replay duplicates, but cannot skip an unfinished batch.
fn checkpoint(ctx: &ContextState, dir: &Path, since: u64, live: &AtomicBool) -> Result<()> {
    let s = ctx.state.upgrade().context("Closed")?;
    let mut a = s.integrations.active.lock().unwrap();
    if !live.load(SeqCst) || a.session != ctx.session {
        return Ok(());
    }
    if let Some(r) = a.rules.iter_mut().find(|r| r.dir == dir && r.enabled) {
        if r.since < since {
            r.since = since;
            wire::publish(&a.prefs, &a.rules)?;
        }
    }
    Ok(())
}
pub fn shutdown(s: &State) {
    *s.integrations.active.lock().unwrap() = Active::default();
    s.integrations.drag.lock().unwrap().take();
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
impl Active {
    fn restart(&mut self, ctx: &ContextState) {
        self.workers.clear();
        for r in self.rules.iter().filter(|r| r.enabled) {
            self.workers.push(watch::start(ctx.clone(), r.clone()));
        }
    }
}
pub(super) fn activate(s: &Shared, app: AppHandle, session: u64) {
    let mut a = s.integrations.active.lock().unwrap();
    if s.session.load(SeqCst) != session {
        return;
    }
    *a = Active {
        session,
        ..Default::default()
    };
    s.integrations.log.lock().unwrap().clear();
    s.integrations.drag.lock().unwrap().take();
    let Ok(key) = s.with(session, |l| {
        Ok(l.manager
            .as_ref()
            .context("Unregistered library")?
            .key
            .clone())
    }) else {
        return;
    };
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    // A path alone grants no watch authority. A reconnected drive or a
    // replacement at the same location must be authorized independently.
    a.prefs = dir.join(format!("watches-v2-{key}.json"));
    let ctx = ContextState {
        state: Arc::downgrade(s),
        session,
        app: Some(app),
    };
    if a.prefs.is_file() {
        match fs::read(&a.prefs)
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<Rule>>(&b).ok())
        {
            Some(r) if r.len() <= 8 => {
                a.rules = r;
                a.restart(&ctx);
            }
            _ => ctx.event("Could not restore watched folders".into(), false),
        }
    }
}
#[tauri::command]
pub async fn integrations(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    index: Option<usize>,
    options: Option<Options>,
) -> Reply<Value> {
    let ctx = ContextState {
        state: Arc::downgrade(&state),
        session,
        app: Some(app),
    };
    job(&state, move |s| configure(s, ctx, action, index, options)).await
}

fn configure(
    s: &State,
    ctx: ContextState,
    action: String,
    index: Option<usize>,
    options: Option<Options>,
) -> Result<Value> {
    let session = ctx.session;
    let dir = if action == "add" {
        rfd::FileDialog::new()
            .set_title("Watch an external folder")
            .pick_folder()
    } else {
        None
    };
    let mut a = s.integrations.active.lock().unwrap();
    ensure!(
        session == a.session && s.session.load(SeqCst) == session,
        "Library changed"
    );
    let mut rules = a.rules.clone();
    match action.as_str() {
        "status" => {}
        "connect" => {
            if a.bridge.is_none() {
                a.bridge = Some(
                    browser::start(ctx.clone())
                        .context("Cannot enable capture. Check for another running instance.")?,
                )
            }
        }
        "disconnect" => a.bridge = None,
        "add" | "update" | "remove" | "toggle" => {
            if action == "add" {
                if let Some(p) = dir {
                    let path = s.with(session, |l| {
                        let path = organization::export::destination(&p, &l.root)?;
                        watch::check_root(&path, &l.root, &a.prefs)?;
                        Ok(path)
                    })?;
                    let opt = options.context("Missing options")?;
                    validate(s, session, &opt)?;
                    ensure!(
                        rules.len() < 8
                            && !rules
                                .iter()
                                .any(|r| path.starts_with(&r.dir) || r.dir.starts_with(&path)),
                        "Choose up to eight non-overlapping folders"
                    );
                    let since = if opt.existing { 0 } else { now() };
                    rules.push(Rule {
                        dir: path,
                        enabled: true,
                        options: opt,
                        since,
                    });
                } else {
                    return Ok(Value::Null);
                }
            } else {
                let i = index.context("Select a folder")?;
                let r = rules.get_mut(i).context("Watch removed")?;
                match action.as_str() {
                    "update" => {
                        let opt = options.context("Missing options")?;
                        validate(s, session, &opt)?;
                        r.since = if opt.existing { 0 } else { now() };
                        r.options = opt;
                    }
                    "toggle" => r.enabled = !r.enabled,
                    _ => {
                        rules.remove(i);
                    }
                }
            }
            wire::publish(&a.prefs, &rules)?;
            a.rules = rules;
            a.restart(&ctx);
        }
        _ => anyhow::bail!("Unknown action"),
    }
    Ok(
        json!({"connected":a.bridge.is_some(),"rules":a.rules,"log":*s.integrations.log.lock().unwrap(),"places":destinations(s,session)?}),
    )
}

#[cfg(test)]
mod tests;
