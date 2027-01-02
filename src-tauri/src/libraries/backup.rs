//! Native pickers grant a directory to a single local registration. The
//! renderer can adjust policy, never supply a path, last success or repository ID.
use super::*;
use crate::{
    health, operations,
    portable::backup::{now, Point, Vault},
};
use serde::Deserialize;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prefs {
    destination: Option<PathBuf>,
    mode: String,
    caches: bool,
    interval_hours: u64,
    remind: bool,
    keep: usize,
    last: u64,
    last_error: String,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            destination: None,
            mode: "incremental".into(),
            caches: false,
            interval_hours: 0,
            remind: false,
            keep: 0,
            last: 0,
            last_error: String::new(),
        }
    }
}
impl Prefs {
    fn validate(&self) -> Result<()> {
        ensure!(
            matches!(self.mode.as_str(), "incremental" | "full")
                && self.keep <= 1000
                && self.interval_hours <= 8760,
            "Invalid backup plan"
        );
        Ok(())
    }
    fn due(&self, time: u64) -> bool {
        !self.remind
            && self.interval_hours > 0
            && self.destination.is_some()
            && (self.last == 0
                || time
                    >= self
                        .last
                        .saturating_add(self.interval_hours.saturating_mul(3600)))
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Plan {
    prefs: Prefs,
    repository: Option<String>,
}
impl Plan {
    fn key(e: &registry::Entry) -> Result<String> {
        ensure!(registry::valid_id(&e.key), "Invalid device registration");
        Ok(format!("backup-plan-{}.json", e.key))
    }
    fn load(settings: &Path, e: &registry::Entry) -> Result<Self> {
        let path = settings.join(Self::key(e)?);
        if !path.try_exists()? {
            return Ok(Self::default());
        }
        let plan: Self = serde_json::from_slice(&registry::read(&path, 32768)?)?;
        plan.prefs.validate()?;
        Ok(plan)
    }
    fn save(&self, settings: &Path, e: &registry::Entry) -> Result<()> {
        let _lock = registry::lock(settings)?;
        let reg = Registry::load(settings)?;
        ensure!(
            reg.entry(&e.id)?.key == e.key,
            "Library registration changed"
        );
        let data = serde_json::to_vec(self)?;
        ensure!(data.len() <= 32768, "Backup plan too large");
        registry::publish(settings, &Self::key(e)?, &data)
    }
    fn open(&self, e: &registry::Entry) -> Result<Vault> {
        let v = Vault::open(
            self.prefs
                .destination
                .as_deref()
                .context("Choose a backup destination first")?,
        )?;
        ensure!(
            v.source == e.id && self.repository.as_ref() == Some(&v.id),
            "Backup location changed. Reconnect the correct drive."
        );
        Ok(v)
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct View {
    prefs: Prefs,
    location: Option<PathBuf>,
    available: Option<u64>,
    same_volume: bool,
    points: Vec<Point>,
    message: String,
    health: Option<health::Report>,
    external: bool,
}

fn describe(view: &mut View, vault: &Vault, entry: Option<&registry::Entry>) -> Result<()> {
    view.location = Some(vault.root.clone());
    view.available = fs2::available_space(&vault.root).ok();
    view.points = vault.list()?;
    // st_dev on Unix and the volume serial on Windows. Distinct volumes
    // can share physical storage, so a negative result is not assurance.
    if let Some(entry) = entry {
        if let (Ok(a), Ok(b)) = (
            registry::file_id(&entry.path),
            registry::file_id(&vault.root),
        ) {
            view.same_volume = a.split(':').next() == b.split(':').next();
        }
    }
    Ok(())
}

fn registration(s: &State, session: u64) -> Result<Option<registry::Entry>> {
    Ok(current(s, session)?
        .as_ref()
        .and_then(|l| l.manager.clone()))
}

fn register_copy(settings: &Path, path: &Path, name: &str) -> Result<()> {
    let lib = open_checked(path, None)?;
    let mut info = lib.info(0)?;
    info.name = name.to_owned();
    let _lock = registry::lock(settings)?;
    let mut reg = Registry::load(settings)?;
    let last = reg.last.clone();
    reg.register(&info, None, false)?;
    reg.last = last;
    reg.save(settings)
}

struct Request<'a> {
    session: u64,
    action: &'a str,
    id: Option<&'a str>,
    name: Option<&'a str>,
    prefs: Option<Prefs>,
    chosen: Option<&'a Path>,
}

fn run(
    s: &State,
    settings: &Path,
    request: Request<'_>,
    cancel: &Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<View> {
    let Request {
        session,
        action,
        id,
        name,
        prefs,
        chosen,
    } = request;
    let entry = registration(s, session)?;
    let active = || entry.as_ref().context("Open a library first");
    let mut plan = entry.as_ref().map(|e| Plan::load(settings, e)).transpose();
    if action == "browse"
        || matches!(
            action,
            "quick" | "verify" | "restore" | "health" | "thumbnails" | "search"
        )
    {
        // Even a broken device-local plan must not prevent manual recovery.
        plan = Ok(plan.unwrap_or(None));
    }
    let mut plan = plan?.unwrap_or_default();
    let mut view = View {
        prefs: plan.prefs.clone(),
        ..Default::default()
    };
    let point = || id.context("Select a recovery point");
    let location = || chosen.context("Choose a folder");
    match action {
        "settings" => return Ok(view),
        "health" | "thumbnails" | "search" => {
            let e = active()?;
            if action != "health" {
                let mut guard = current(s, session)?;
                ready(s)?;
                health::repair(
                    guard.as_mut().context("Open a library first")?,
                    action,
                    cancel,
                    progress,
                )?;
                view.message = "Rebuild complete. Thumbnails regenerate as you browse.".into();
            }
            // Inspection also reports invalid manifests, so do not require
            // a valid source registration for this read-only probe.
            let _lease = operations::inspection(s, session)?;
            view.health = Some(health::check(&e.path, &e.id, cancel, progress)?);
            return Ok(view);
        }
        "list" | "choose" | "save" => {
            *s.libraries.recovery.lock().unwrap() = None;
            let Some(e) = entry.as_ref() else {
                ensure!(action == "list", "Open a library first");
                return Ok(view);
            };
            if action == "choose" {
                registry::attached(e)?;
                let path = location()?;
                let parent = crate::organization::export::destination(path, &e.path)?;
                let vault = Vault::create(&parent, &e.id)?;
                if plan.repository.as_ref() != Some(&vault.id) {
                    plan.prefs.last = 0;
                    plan.prefs.interval_hours = 0;
                    plan.prefs.keep = 0;
                }
                plan.repository = Some(vault.id.clone());
                plan.prefs.destination = Some(vault.root.clone());
                plan.prefs.last_error.clear();
                plan.save(settings, e)?;
            }
            if action == "save" {
                let p = prefs.context("Missing backup preferences")?;
                p.validate()?;
                ensure!(
                    p.destination == plan.prefs.destination
                        && (p.interval_hours == 0 || p.destination.is_some()),
                    "Choose the destination before scheduling"
                );
                plan.prefs.mode = p.mode;
                plan.prefs.caches = p.caches;
                plan.prefs.keep = p.keep;
                plan.prefs.interval_hours = p.interval_hours;
                plan.prefs.remind = p.remind;
                plan.save(settings, e)?;
                view.message = "Backup plan saved on this device.".into();
            }
            view.prefs = plan.prefs.clone();
            if plan.prefs.destination.is_some() {
                match plan.open(e).and_then(|v| describe(&mut view, &v, Some(e))) {
                    Ok(()) => {}
                    Err(err) => {
                        view.prefs.last_error = format!("Backup destination unavailable. {err}")
                    }
                }
            }
        }
        "full" | "incremental" | "scheduled" => {
            let e = active()?;
            if action == "scheduled" && !plan.prefs.due(now()?) {
                return Ok(view);
            }
            let result = (|| -> Result<()> {
                ready(s)?;
                let (root, _lease) = operations::reserve(s, session, Default::default())?;
                let vault = plan.open(e)?;
                let incremental = if action == "scheduled" {
                    plan.prefs.mode == "incremental"
                } else {
                    action == "incremental"
                };
                let p = vault.create_point(
                    &root,
                    &e.name,
                    incremental,
                    plan.prefs.caches,
                    cancel,
                    progress,
                )?;
                plan.prefs.last = now()?;
                plan.prefs.last_error.clear();
                // Publication and success are durable before retirement.
                plan.save(settings, e)?;
                view.message = "Verified recovery point saved.".into();
                if let Err(err) = vault.retain(&p.id, plan.prefs.keep, cancel) {
                    plan.prefs.last_error = format!("Backup verified. Retention incomplete. {err}");
                    plan.save(settings, e)?;
                }
                describe(&mut view, &vault, Some(e))
            })();
            if let Err(err) = result {
                plan.prefs.last_error = format!("{err:#}").chars().take(1024).collect();
                plan.save(settings, e)?;
                return Err(err);
            }
            view.prefs = plan.prefs;
        }
        "browse" | "pin" | "restore" | "verify" | "quick" => {
            let external = s
                .libraries
                .recovery
                .lock()
                .unwrap()
                .clone()
                .filter(|(owner, _, _)| *owner == session);
            let v = if action == "browse" {
                let v = Vault::open(location()?)?;
                view.external = true;
                v
            } else if let Some((_, path, expected)) = external {
                let v = Vault::open(&path)?;
                ensure!(
                    expected == v.id && action != "pin",
                    "Reopen the selected backup repository"
                );
                view.external = true;
                v
            } else {
                plan.open(active()?)?
            };
            match action {
                "pin" => v.pin(point()?)?,
                "quick" | "verify" => {
                    let full = action == "verify";
                    v.verify(point()?, full, cancel, progress)?;
                    view.message = if full {
                        "All files and the catalog verified."
                    } else {
                        "Quick check complete. Run full verification to check every file digest."
                    }
                    .into();
                }
                "restore" => {
                    let name = name.context("Choose a new library name")?;
                    let path = v.restore(point()?, location()?, name, cancel, progress)?;
                    register_copy(settings, &path, name).context(
                        "Restored on disk. Open the new folder manually to finish registration",
                    )?;
                    view.message=format!("Restored and registered {name}. Review permissions before enabling integrations.");
                }
                _ => (),
            }
            describe(&mut view, &v, entry.as_ref())?;
            if action == "browse" {
                *s.libraries.recovery.lock().unwrap() =
                    Some((session, v.root.clone(), v.id.clone()));
            }
        }
        _ => bail!("Unknown backup action"),
    }
    Ok(view)
}

#[tauri::command]
pub async fn backup_action(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    action: String,
    id: Option<String>,
    name: Option<String>,
    prefs: Option<Prefs>,
    on_progress: Channel<(u64, u64)>,
) -> Reply<ViewResult> {
    job(&state, move |s| {
        let settings = s.libraries.settings(&app)?;
        let cancel = Arc::new(AtomicBool::new(false));
        let _gate = if action == "settings" {
            None
        } else {
            Some(s.libraries.enter()?)
        };
        registration(s, session)?;
        let chosen = if matches!(action.as_str(), "choose" | "browse" | "restore") {
            #[cfg(feature = "native-smoke")]
            let picked = Some(settings.canonicalize()?);
            #[cfg(not(feature = "native-smoke"))]
            let picked = rfd::FileDialog::new()
                .set_title(match action.as_str() {
                    "choose" => "Choose a parent for this library’s backup folder",
                    "restore" => "Choose a parent for the new restored library",
                    _ => "Open a DAM Backup folder",
                })
                .pick_folder();
            let Some(path) = picked else { return Ok(None) };
            Some(path)
        } else {
            None
        };
        if _gate.is_some() {
            *s.libraries.transfer.lock().unwrap() = Some((session, cancel.clone()));
        }
        let result = run(
            s,
            &settings,
            Request {
                session,
                action: &action,
                id: id.as_deref(),
                name: name.as_deref(),
                prefs,
                chosen: chosen.as_deref(),
            },
            &cancel,
            &|done, total| {
                if on_progress.send((done, total)).is_err() {
                    cancel.store(true, SeqCst);
                }
            },
        );
        if _gate.is_some() {
            s.libraries.transfer.lock().unwrap().take();
        }
        result.map(Some)
    })
    .await
}
type ViewResult = Option<View>;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scheduled_backups_and_offline_restore_are_session_scoped() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path().canonicalize()?;
        let settings = base.join("device");
        let s = State::default();
        let view = switch(&s, &settings, 0, "create", Some("Original"), Some(&base))?.unwrap();
        let session = view.active.unwrap().session;
        let first = registration(&s, session)?.unwrap();
        let invoke = |session, action: &str, prefs, id: Option<&str>, chosen: Option<&Path>| {
            run(
                &s,
                &settings,
                Request {
                    session,
                    action,
                    id,
                    name: Some("Recovered"),
                    prefs,
                    chosen,
                },
                &Arc::default(),
                &|_, _| {},
            )
        };
        let manifest = first.path.join("library.json");
        let bytes = fs::read(&manifest)?;
        fs::write(&manifest, b"{}")?;
        let report = invoke(session, "health", None, None, None)?.health.unwrap();
        assert!(report.issues.iter().any(|s| s.contains("manifest")));
        assert!(invoke(session, "search", None, None, None).is_err());
        fs::write(&manifest, &bytes)?;
        registry::write_identity(&first.path, &registry::new_id()?)?;
        let report = invoke(session, "health", None, None, None)?.health.unwrap();
        assert!(report.issues.iter().any(|s| s.contains("manifest")));
        fs::write(&manifest, bytes)?;
        let v = invoke(session, "choose", None, None, Some(&base))?;
        assert!(v.same_volume);
        let repo = v.location.unwrap();
        let mut prefs = v.prefs;
        prefs.interval_hours = 24;
        prefs.keep = 2;
        prefs.remind = true;
        prefs.last = u64::MAX;
        let v = invoke(session, "save", Some(prefs), None, None)?;
        assert_eq!(v.prefs.last, 0);
        assert!(!v.prefs.due(0));
        let mut prefs = v.prefs;
        prefs.remind = false;
        invoke(session, "save", Some(prefs), None, None)?;
        let saved = invoke(session, "scheduled", None, None, None)?;
        assert_eq!(saved.points.len(), 1);
        let id = saved.points[0].id.clone();
        assert!(saved.prefs.due(saved.prefs.last + 86400));
        assert!(!saved.prefs.due(saved.prefs.last + 86399));
        invoke(session, "scheduled", None, None, None)?;
        assert_eq!(invoke(session, "list", None, None, None)?.points.len(), 1);
        let mut forged = saved.prefs;
        forged.destination = Some(base.clone());
        assert!(invoke(session, "save", Some(forged), None, None).is_err());
        assert!(library::create(&repo, "Nested").is_err());
        assert!(crate::organization::export::destination(&repo, &first.path).is_err());
        let offline = base.join("Disconnected");
        fs::rename(&repo, &offline)?;
        assert!(invoke(session, "full", None, None, None).is_err());
        assert!(!invoke(session, "settings", None, None, None)?
            .prefs
            .last_error
            .is_empty());
        assert!(!repo.exists());
        fs::rename(&offline, &repo)?;
        switch(&s, &settings, session, "close", None, None)?;
        assert!(invoke(session, "scheduled", None, None, None).is_err());
        fs::rename(&first.path, base.join("Lost"))?;
        assert!(invoke(0, "browse", None, None, Some(&repo))?.external);
        invoke(0, "verify", None, Some(&id), None)?;
        invoke(0, "restore", None, Some(&id), Some(&base))?;
        assert!(current(&s, 0)?.is_none());
        let registry = Registry::load(&settings)?;
        assert_eq!(registry.entries.len(), 2);
        let restored = registry.entries.iter().find(|e| e.id != first.id).unwrap();
        assert_ne!(restored.key, first.key);
        assert!(Plan::load(&settings, restored)?.prefs.destination.is_none());
        assert_eq!(restored.path, base.join("Recovered"));
        let opened = switch(&s, &settings, 0, "switch", Some(&restored.id), None)?
            .unwrap()
            .active
            .unwrap();
        assert!(invoke(opened.session, "verify", None, Some(&id), None).is_err());
        Ok(())
    }
}
