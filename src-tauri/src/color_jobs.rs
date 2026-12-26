//! One transient worker per library. A durable queue for imports and a
//! keyset cursor for explicit passes keep memory independent of catalog size.
use crate::{color, job, library, media, storage, Reply, Shared, State};
use anyhow::{ensure, Context, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering::SeqCst},
        Mutex,
    },
    time::{Duration, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

type Sample = (i64, String, Option<image::RgbaImage>);
#[derive(Default)]
struct Work {
    session: u64,
    serial: u64,
    active: bool,
    paused: bool,
    done: usize,
    total: usize,
    failed: usize,
    again: bool,
    status: &'static str,
    visible: VecDeque<Sample>,
}
impl Work {
    fn report(&self) -> Value {
        json!({"session":self.session,"state":self.status,"done":self.done,"total":self.total,"failed":self.failed})
    }
}
#[derive(Default)]
pub struct Manager {
    work: Mutex<Work>,
    gate: Mutex<()>,
    latest: AtomicU64,
}
impl Manager {
    pub fn reset(&self, session: u64) {
        let mut w = self.work.lock().unwrap();
        *w = Work {
            session,
            serial: w.serial + 1,
            ..Default::default()
        };
        self.latest.store(0, SeqCst);
    }
    pub fn running(&self) -> bool {
        self.work.lock().unwrap().active
    }
    pub fn visible(&self, session: u64, id: i64, stamp: String, pixels: Option<image::RgbaImage>) {
        let mut w = self.work.lock().unwrap();
        if w.session != session {
            return;
        }
        if let Some(i) = w.visible.iter().position(|v| v.0 == id) {
            if pixels.is_none() && w.visible[i].1 == stamp {
                return;
            }
            w.visible.remove(i);
        }
        w.visible.push_front((id, stamp, pixels));
        w.visible.truncate(48);
    }
    fn control(&self, session: u64, action: &str) -> Result<Value> {
        let mut w = self.work.lock().unwrap();
        ensure!(session == w.session, "Library changed");
        match action {
            "status" => {}
            "pause" if w.active => {
                w.paused = true;
                w.status = "paused";
            }
            "cancel" => {
                w.serial += 1;
                w.active = false;
                w.paused = false;
                w.visible.clear();
                w.status = "cancelled";
            }
            _ => anyhow::bail!("No active color indexing pass"),
        }
        Ok(w.report())
    }
}
struct Input {
    id: i64,
    hash: String,
    ext: String,
    stored: String,
    print: Option<(String, i64)>,
    cached: Option<(String, i64)>,
}
fn inputs(db: &Connection, ids: &[i64]) -> Result<Vec<Input>> {
    let mut stmt=db.prepare_cached("SELECT m.asset,m.digest,m.ext,a.path,c.stamp,c.version,f.stamp,f.version FROM json_each(?) j CROSS JOIN managed m ON m.asset=j.value JOIN assets a ON a.id=m.asset LEFT JOIN color_analysis c ON c.asset=m.asset LEFT JOIN fingerprints f ON f.asset=m.asset WHERE m.mime LIKE 'image/%'")?;
    let result = stmt
        .query_map([serde_json::to_string(ids)?], |r| {
            Ok(Input {
                id: r.get(0)?,
                hash: r.get(1)?,
                ext: r.get(2)?,
                stored: r.get(3)?,
                print: r.get::<_, Option<String>>(6)?.zip(r.get(7)?),
                cached: r.get::<_, Option<String>>(4)?.zip(r.get(5)?),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(result)
}
fn source(root: &Path, input: &Input) -> Result<(PathBuf, String)> {
    ensure!(
        input.stored == storage::relative(&input.hash, &input.ext)?,
        "Invalid path"
    );
    let path = storage::target(root, &input.hash, &input.ext, false)?;
    let meta = path.metadata()?;
    ensure!(meta.is_file(), "Missing original");
    let stamp = format!(
        "{}-{}",
        meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
        meta.len()
    );
    Ok((path, stamp))
}
struct Update {
    id: i64,
    stamp: String,
    fingerprint: Option<(Vec<u8>, u32)>,
    analysis: Option<color::Analysis>,
}
fn compute(s: &State, session: u64, root: &Path, item: &Input, refresh: bool) -> Option<Update> {
    let id = item.id;
    let visible = {
        let mut w = s.colors.work.lock().unwrap();
        if w.session != session {
            return None;
        }
        w.visible
            .iter()
            .position(|v| v.0 == id)
            .and_then(|i| w.visible.remove(i))
    };
    let Ok((path, stamp)) = source(root, item) else {
        if !refresh
            && item
                .print
                .as_ref()
                .is_some_and(|(s, v)| s == "missing" && *v == crate::similar::VERSION)
            && item
                .cached
                .as_ref()
                .is_some_and(|(st, v)| st == "missing" && *v == -color::VERSION)
        {
            return None;
        }
        return Some(Update {
            id,
            stamp: "missing".into(),
            analysis: None,
            fingerprint: None,
        });
    };
    if !refresh
        && item
            .print
            .as_ref()
            .is_some_and(|(s, v)| s == &stamp && *v == crate::similar::VERSION)
        && item
            .cached
            .as_ref()
            .is_some_and(|(st, v)| st == &stamp && v.unsigned_abs() == color::VERSION as u64)
    {
        return None;
    }
    let cached = visible
        .filter(|v| v.1 == stamp && !refresh)
        .and_then(|v| v.2);
    let (analysis, fingerprint) = std::panic::catch_unwind(|| {
        let sample = match cached {
            Some(img) => img,
            None => media::sample(&path)?,
        };
        Ok::<_, anyhow::Error>((color::analyze(&sample).ok(), crate::similar::hash(&sample)))
    })
    .ok()
    .and_then(Result::ok)
    .unwrap_or_default();
    Some(Update {
        id,
        stamp,
        analysis,
        fingerprint,
    })
}
fn commit(db: &Connection, updates: &[Update]) -> Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    // Reserve the writer before reading the surviving IDs. In WAL mode a
    // concurrent import can otherwise invalidate a deferred read snapshot
    // before its first write (SQLITE_BUSY_SNAPSHOT bypasses busy_timeout).
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    // Deletions can race a decode. Resolve surviving IDs once per short batch.
    let ids: Vec<_> = updates.iter().map(|u| u.id).collect();
    let current = tx
        .prepare_cached(
            "SELECT asset FROM managed WHERE asset IN (SELECT value FROM json_each(?))",
        )?
        .query_map([serde_json::to_string(&ids)?], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
    for u in updates {
        if current.contains(&u.id) {
            color::store(&tx, u.id, &u.stamp, u.analysis.as_ref())?;
            tx.prepare_cached("INSERT OR REPLACE INTO fingerprints VALUES(?,?,?,?,?)")?
                .execute(rusqlite::params![
                    u.id,
                    crate::similar::VERSION,
                    u.stamp,
                    u.fingerprint.as_ref().map(|v| &v.0),
                    u.fingerprint.as_ref().map(|v| v.1)
                ])?;
        }
    }
    tx.execute(
        "UPDATE preferences SET value=CAST(value AS INTEGER)+1 WHERE key='color_epoch'",
        [],
    )?;
    tx.commit()?;
    Ok(())
}
fn emit(app: &AppHandle, report: Value) {
    let _ = app.emit("color-progress", report);
}
#[tauri::command]
pub async fn palette_info(
    state: tauri::State<'_, Shared>,
    app: AppHandle,
    session: u64,
    id: i64,
    refresh: bool,
    ticket: u64,
) -> Reply<Value> {
    if state.session.load(SeqCst) != session {
        return Err("Library changed".into());
    }
    if state.colors.latest.fetch_max(ticket, SeqCst) > ticket {
        return Err("Selection changed".into());
    }
    job(&state, move |s| {
        let _gate = s.colors.gate.lock().unwrap();
        let live = || s.colors.latest.load(SeqCst) == ticket && s.session.load(SeqCst) == session;
        ensure!(live(), "Selection changed");
        let (root, item) = s.with(session, |lib| {
            Ok((lib.root.clone(), inputs(&lib.db, &[id])?.pop()))
        })?;
        let Some(item) = item else {
            return Ok(Value::Null);
        };
        if let Some(update) = compute(s, session, &root, &item, refresh) {
            ensure!(live(), "Selection changed");
            s.with(session, |lib| commit(&lib.db, &[update]))?;
            let _ = app.emit("colors-changed", session);
        }
        s.with(session, |lib| color::read(&lib.db, id))
    })
    .await
}

pub fn schedule(state: &Shared, app: AppHandle, session: u64, full: bool) {
    let serial = {
        let mut w = state.colors.work.lock().unwrap();
        if w.session != session {
            return;
        }
        if w.active {
            if !full {
                w.again = true;
                return;
            }
            if !w.paused {
                return;
            }
        }
        w.active = true;
        w.paused = false;
        w.serial += 1;
        w.status = "running";
        w.done = 0;
        w.total = 0;
        w.failed = 0;
        w.again = false;
        w.serial
    };
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = run(&state, &app, session, serial, full);
        #[cfg(feature = "bench-ui")]
        if let Err(error) = &result {
            let code = error
                .downcast_ref::<rusqlite::Error>()
                .and_then(|e| e.sqlite_error_code());
            eprintln!("Color worker stopped. SQLite status {code:?}");
        }
        let again = {
            let mut w = state.colors.work.lock().unwrap();
            if w.serial != serial {
                return;
            }
            if w.paused {
                return;
            }
            w.active = false;
            if result.is_ok() {
                w.done = w.total;
            }
            w.visible.clear();
            w.status = if result.is_err() { "error" } else { "complete" };
            emit(&app, w.report());
            w.again
        };
        if again {
            schedule(&state, app, session, false);
        }
    });
}
fn run(s: &State, app: &AppHandle, session: u64, serial: u64, full: bool) -> Result<()> {
    let root = s.with(session, |lib| Ok(lib.root.clone()))?;
    let db = library::writer(&root)?;
    let table = if full {
        "managed WHERE mime LIKE 'image/%'"
    } else {
        "color_queue WHERE 1"
    };
    let valid = |w: &Work| w.serial == serial && !w.paused && w.session == session;
    let count: usize = db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
    {
        let mut w = s.colors.work.lock().unwrap();
        if !valid(&w) {
            return Ok(());
        }
        w.total = count;
        emit(app, w.report());
    }
    let mut cursor = 0;
    let mut last = std::time::Instant::now();
    let mut dirty = false;
    let mut query = db.prepare(&format!(
        "SELECT asset FROM {table} AND asset>? ORDER BY asset LIMIT 24"
    ))?;
    loop {
        let ids = query
            .query_map([cursor], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let Some(&next) = ids.last() else { break };
        cursor = next;
        let mut chosen = ids.clone();
        {
            let mut w = s.colors.work.lock().unwrap();
            if !valid(&w) {
                return Ok(());
            }
            w.visible
                .retain(|(id, _, _)| *id > cursor || ids.contains(id));
            for (id, _, _) in w.visible.iter().take(4) {
                if *id > cursor && !chosen.contains(id) {
                    chosen.insert(0, *id);
                }
            }
        }
        let mut batch = vec![];
        let mut skipped = vec![];
        for input in inputs(&db, &chosen)? {
            if !valid(&s.colors.work.lock().unwrap()) {
                return Ok(());
            }
            // Share the existing decoder gate. Yield after real work,
            // never while holding the gate or for unchanged queue entries.
            let update = {
                let _gate = s.colors.gate.lock().unwrap();
                if !valid(&s.colors.work.lock().unwrap()) {
                    return Ok(());
                }
                compute(s, session, &root, &input, false)
            };
            if let Some(u) = update {
                batch.push(u);
                if s.jobs.load(SeqCst) > 0 || s.task.lock().unwrap().is_some() {
                    std::thread::sleep(Duration::from_millis(12));
                }
            } else if !full {
                skipped.push(input.id);
            }
        }
        if !valid(&s.colors.work.lock().unwrap()) {
            return Ok(());
        }
        if !batch.is_empty() || !skipped.is_empty() {
            s.with(session, |lib| {
                if !valid(&s.colors.work.lock().unwrap()) {
                    return Ok(());
                }
                commit(&lib.db, &batch)?;
                if !skipped.is_empty() {
                    lib.db.execute(
                        "DELETE FROM color_queue WHERE asset IN (SELECT value FROM json_each(?))",
                        [serde_json::to_string(&skipped)?],
                    )?;
                }
                Ok(())
            })?;
            dirty |= !batch.is_empty();
        }
        let mut w = s.colors.work.lock().unwrap();
        if !valid(&w) {
            return Ok(());
        }
        w.done += ids.len();
        w.total = w.total.max(w.done);
        w.failed += batch.iter().filter(|v| v.analysis.is_none()).count();
        if last.elapsed() >= Duration::from_millis(600) {
            emit(app, w.report());
            if dirty {
                let _ = app.emit("colors-changed", session);
                dirty = false;
            }
            last = std::time::Instant::now();
        }
        drop(w);
        std::thread::sleep(Duration::from_millis(3));
    }
    if dirty {
        let _ = app.emit("colors-changed", session);
    }
    Ok(())
}
#[tauri::command]
pub fn color_index(
    state: tauri::State<'_, Shared>,
    app: AppHandle,
    session: u64,
    action: String,
) -> Reply<Value> {
    if matches!(action.as_str(), "start" | "resume") {
        schedule(&state, app, session, true);
        state.colors.control(session, "status")
    } else {
        let result = state.colors.control(session, &action);
        if result.is_ok() && matches!(action.as_str(), "pause" | "cancel") {
            let _ = app.emit("colors-changed", session);
        }
        result
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_palette(
    state: tauri::State<'_, Shared>,
    session: u64,
    format: String,
    colors: Vec<String>,
    copy: bool,
) -> Reply<bool> {
    job(&state, move |s| {
        ensure!(session == s.session.load(SeqCst), "Library changed");
        let data = export(&format, &colors)?;
        if copy {
            let mut clip = s.clipboard.lock().unwrap();
            if clip.is_none() {
                *clip = Some(arboard::Clipboard::new()?);
            }
            clip.as_mut().unwrap().set_text(data)?;
            return Ok(true);
        }
        let ext = if format == "hex" { "txt" } else { &format };
        let Some(path) = rfd::FileDialog::new()
            .add_filter("Palette", &[ext])
            .set_file_name(format!("Palette.{ext}"))
            .save_file()
        else {
            return Ok(false);
        };
        ensure!(
            session == s.session.load(SeqCst)
                && path.extension().is_some_and(|v| v == ext)
                && !storage::linked(&path),
            "Choose a matching file extension"
        );
        let folder = path.parent().context("Choose a folder")?.canonicalize()?;
        s.with(session, |lib| {
            ensure!(
                !folder.starts_with(lib.root.canonicalize()?),
                "Save outside the library"
            );
            Ok(())
        })?;
        let temp = tempfile::NamedTempFile::new_in(folder)?;
        std::fs::write(temp.path(), data)?;
        temp.persist_noclobber(path)
            .context("Choose a new filename")?;
        Ok(true)
    })
    .await
}
fn export(format: &str, colors: &[String]) -> Result<String> {
    ensure!((1..=32).contains(&colors.len()), "Select 1–32 colors");
    let mut css = String::from(":root {\n");
    let mut gpl = String::from("GIMP Palette\nName: Palette\nColumns: 8\n#\n");
    for (i, h) in colors.iter().enumerate() {
        ensure!(
            h.len() == 7 && h.starts_with('#') && h[1..].bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid color"
        );
        let rgb = u32::from_str_radix(&h[1..], 16)?;
        css += &format!("  --color-{}: {h};\n", i + 1);
        gpl += &format!("{} {} {}\t{h}\n", rgb >> 16, (rgb >> 8) & 255, rgb & 255);
    }
    Ok(match format {
        "css" => css + "}",
        "hex" => colors.join("\n"),
        "gpl" => gpl,
        "json" => serde_json::to_string_pretty(colors)?,
        _ => anyhow::bail!("Choose a palette format"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{self, Control, Sources};
    #[test]
    fn palette_exports() {
        let sample = vec!["#0102FF".to_string(), "#FF0000".to_string()];
        assert_eq!(export("hex", &sample).unwrap(), "#0102FF\n#FF0000");
        assert_eq!(
            export("css", &sample).unwrap(),
            ":root {\n  --color-1: #0102FF;\n  --color-2: #FF0000;\n}"
        );
        assert!(export("gpl", &sample)
            .unwrap()
            .ends_with("1 2 255\t#0102FF\n255 0 0\t#FF0000\n"));
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&export("json", &sample).unwrap()).unwrap(),
            sample
        );
        assert!(export("css", &["#000;{}".into()]).is_err());
        assert!(export("json", &vec![sample[0].clone(); 33]).is_err());
    }
    #[test]
    fn bounded_and_cancellable() -> Result<()> {
        let m = Manager::default();
        m.reset(7);
        for i in 0..200 {
            m.visible(7, i, "".into(), None)
        }
        assert_eq!(m.work.lock().unwrap().visible.len(), 48);
        m.work.lock().unwrap().active = true;
        let serial = m.work.lock().unwrap().serial;
        assert_eq!(m.control(7, "pause")?["state"], "paused");
        assert_eq!(m.control(7, "cancel")?["state"], "cancelled");
        assert_ne!(m.work.lock().unwrap().serial, serial);
        m.reset(8);
        m.visible(7, 1, "".into(), None);
        assert!(m.control(7, "status").is_err());
        assert!(m.work.lock().unwrap().visible.is_empty());
        Ok(())
    }
    #[test]
    fn import_integrity_cache_recovery() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = library::create(dir.path(), "Image")?;
        let photo = include_bytes!("../../tests/fixtures/1.jpg");
        let file = dir.path().join("one.jpg");
        std::fs::write(&file, photo)?;
        import::run(
            &lib.root,
            Sources::Paths(vec![file.clone()]),
            1,
            &Control::default(),
            |_| {},
        )?;
        let db = &lib.db;
        let id = db.query_row("SELECT asset FROM color_queue", [], |r| r.get(0))?;
        let s = State::default();
        let input = || -> Result<Input> { Ok(inputs(db, &[id])?.pop().unwrap()) };
        let analyze =
            || -> Result<Option<Update>> { Ok(compute(&s, 0, &lib.root, &input()?, false)) };
        let item = input()?;
        let original = source(&lib.root, &item)?.0;
        let update = analyze()?.unwrap();
        assert!(update.analysis.is_some());
        assert!(update.fingerprint.is_some());
        // Simulate interruption before commit.
        assert!(db.prepare("SELECT asset FROM color_queue")?.exists([])?);
        commit(db, &[analyze()?.unwrap()])?;
        assert!(analyze()?.is_none());
        assert!(!color::read(db, id)?.is_null());
        assert!(!db.prepare("SELECT asset FROM color_queue")?.exists([])?);
        assert_eq!(std::fs::read(file)?, photo);
        assert_eq!(std::fs::read(&original)?, photo);
        assert_eq!(input()?.hash, item.hash);
        db.execute("UPDATE fingerprints SET version=0", [])?;
        assert!(analyze()?.is_some());
        commit(db, &[analyze()?.unwrap()])?;
        db.execute("UPDATE color_analysis SET version=0", [])?;
        assert!(analyze()?.is_some());
        std::fs::write(&original, "truncated")?;
        commit(db, &[analyze()?.unwrap()])?;
        assert!(color::read(db, id)?.is_null());
        assert!(analyze()?.is_none());
        std::fs::File::create(&original)?.set_len(129 << 20)?;
        assert!(media::sample(&original).is_err());
        std::fs::write(&original, photo)?;
        commit(db, &[analyze()?.unwrap()])?;
        assert!(!color::read(db, id)?.is_null());
        assert!(!db.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    }
}
