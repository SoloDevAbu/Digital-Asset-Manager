use super::*;
use crate::storage;
use notify::{EventKind, RecursiveMode, Watcher};
use std::{
    collections::HashSet,
    sync::mpsc::{self, Receiver, SyncSender},
    time::Instant,
};
use walkdir::WalkDir;
enum Signal {
    Path(PathBuf),
    Stop,
    Scan,
}
pub(super) struct Worker {
    live: Arc<AtomicBool>,
    tx: SyncSender<Signal>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.live.store(false, SeqCst);
        let _ = self.tx.try_send(Signal::Stop);
    }
}
pub(super) fn start(ctx: ContextState, rule: Rule) -> Worker {
    let (tx, rx) = mpsc::sync_channel(4096);
    let live = Arc::new(AtomicBool::new(true));
    let worker = Worker {
        live: live.clone(),
        tx: tx.clone(),
    };
    thread::spawn(move || {
        while live.load(SeqCst) {
            if listen(&ctx, &rule, &live, &tx, &rx).is_ok() {
                break;
            }
            ctx.event(
                "Watched folder unavailable or busy · retrying in 30 seconds".into(),
                false,
            );
            for _ in 0..30 {
                if !live.load(SeqCst) {
                    return;
                }
                thread::sleep(Duration::from_secs(1));
            }
        }
    });
    worker
}
fn permitted(path: &Path, r: &Rule) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    if name.starts_with(['.', '~'])
        || name.ends_with('~')
        || matches!(
            ext.as_str(),
            "tmp"
                | "part"
                | "crdownload"
                | "download"
                | "partial"
                | "filepart"
                | "opdownload"
                | "swp"
        )
    {
        return false;
    }
    let matches = |set: &str| {
        set.split([',', ' ', ';'])
            .any(|s| s.trim_start_matches('.').eq_ignore_ascii_case(&ext))
    };
    (r.options.include.trim().is_empty() || matches(&r.options.include))
        && !matches(&r.options.exclude)
}
fn safe(path: &Path, r: &Rule) -> bool {
    path.starts_with(&r.dir)
        && path
            .ancestors()
            .take_while(|p| p.starts_with(&r.dir))
            .all(|p| {
                !storage::linked(p)
                    && !p.join(storage::BACKUP_MARKER).exists()
                    && !p.join("library.json").exists()
                    && !p.join("database/catalog.sqlite").exists()
                    && p.file_name().is_none_or(|v| {
                        v != ".dam-bridge-v1" && !v.to_string_lossy().starts_with(".dam-drag-")
                    })
            })
        && path.canonicalize().is_ok_and(|p| p.starts_with(&r.dir))
}
fn stamp(path: &Path, r: &Rule) -> Option<(u64, SystemTime)> {
    if !permitted(path, r) || !safe(path, r) {
        return None;
    }
    let m = path.metadata().ok()?;
    if !m.is_file() || m.len() == 0 {
        return None;
    }
    Some((m.len(), m.modified().ok()?))
}
fn settle(
    ctx: &ContextState,
    r: &Rule,
    live: &AtomicBool,
    paths: &mut HashSet<PathBuf>,
) -> Result<()> {
    let mut pending: Vec<_> = paths
        .drain()
        .filter_map(|p| Some((stamp(&p, r)?, p)))
        .collect();
    while live.load(SeqCst) && !pending.is_empty() {
        thread::sleep(Duration::from_millis(950));
        let mut ready = vec![];
        pending.retain_mut(|(old, path)| {
            let Some(next) = stamp(path, r) else {
                return false;
            };
            if next == *old {
                ready.push((next, path.clone()));
                false
            } else {
                *old = next;
                true
            }
        });
        for batch in ready.chunks(64) {
            if !live.load(SeqCst) {
                return Ok(());
            }
            // Earlier batches may have taken seconds. A resumed writer
            // must pass another full quiet interval before being eligible.
            let mut files = Vec::with_capacity(batch.len());
            for (stable, p) in batch {
                if let Some(current) = stamp(p, r) {
                    if current == *stable {
                        files.push(p.clone());
                    } else {
                        pending.push((current, p.clone()));
                    }
                }
            }
            if files.is_empty() {
                continue;
            }
            let (added, dupes, failed) =
                ctx.import(files, &r.options, String::new(), String::new(), live)?;
            ctx.event(
                format!("Watched folder · {added} added · {dupes} duplicates · {failed} skipped"),
                added > 0,
            );
        }
    }
    Ok(())
}
// Reject both descendants and ancestors. Otherwise a watch could react
// to its own bookmark writes or import application staging files.
pub(super) fn check_root(dir: &Path, library: &Path, prefs: &Path) -> Result<()> {
    let overlaps = |other: &Path| dir.starts_with(other) || other.starts_with(dir);
    ensure!(
        !overlaps(&library.canonicalize()?),
        "Choose a folder separate from the library"
    );
    if let Some(data) = prefs.parent() {
        ensure!(
            !overlaps(&data.canonicalize()?),
            "Choose a folder separate from app settings"
        );
    }
    ensure!(
        !dir.ancestors().any(|p| p.file_name().is_some_and(
            |n| n == ".dam-bridge-v1" || n.to_string_lossy().starts_with(".dam-drag-")
        )),
        "Choose an external folder"
    );
    Ok(())
}
fn listen(
    ctx: &ContextState,
    r: &Rule,
    live: &AtomicBool,
    tx: &SyncSender<Signal>,
    rx: &Receiver<Signal>,
) -> Result<()> {
    let s = ctx.state.upgrade().context("Closed")?;
    let prefs = s.integrations.active.lock().unwrap().prefs.clone();
    let path = s.with(ctx.session, |l| {
        check_root(&r.dir, &l.root, &prefs)?;
        organization::export::destination(&r.dir, &l.root)
    })?;
    ensure!(path == r.dir, "Directory changed");
    drop(s);
    let overflow = Arc::new(AtomicBool::new(false));
    let mark = overflow.clone();
    let out = tx.clone();
    let mut watcher = notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
        let send = |msg| {
            if out.try_send(msg).is_err() {
                mark.store(true, SeqCst);
            }
        };
        match e {
            Ok(e) if !e.need_rescan() => {
                if matches!(
                    e.kind,
                    EventKind::Create(_)
                        | EventKind::Modify(_)
                        | EventKind::Remove(_)
                        | EventKind::Any
                ) {
                    for p in e.paths {
                        send(Signal::Path(p));
                    }
                }
            }
            _ => send(Signal::Scan),
        }
    })?;
    watcher.watch(
        &path,
        if r.options.recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        },
    )?;
    let mut scan = true;
    let mut since = r.since;
    let mut bookmark = since;
    let mut paths = HashSet::new();
    while live.load(SeqCst) {
        if scan || overflow.swap(false, SeqCst) {
            ensure!(safe(&path, r), "Unavailable");
            let start = now();
            for entry in WalkDir::new(&path)
                .max_depth(if r.options.recursive { 64 } else { 1 })
                .into_iter()
                .filter_entry(|e| !e.file_type().is_dir() || safe(e.path(), r))
            {
                if !live.load(SeqCst) {
                    return Ok(());
                }
                let Ok(e) = entry else {
                    ctx.event("Skipped an unreadable entry".into(), false);
                    continue;
                };
                if e.file_type().is_file()
                    && permitted(e.path(), r)
                    && e.metadata().is_ok_and(|m| {
                        [m.modified(), m.created()].into_iter().flatten().any(|t| {
                            t.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()
                                >= since as u128
                        })
                    })
                {
                    paths.insert(e.into_path());
                }
                if paths.len() >= 1024 {
                    settle(ctx, r, live, &mut paths)?;
                }
            }
            since = start;
            bookmark = start;
            scan = false;
        }
        settle(ctx, r, live, &mut paths)?;
        if overflow.load(SeqCst) {
            continue;
        }
        checkpoint(ctx, &path, bookmark, live)?;
        let mut signal = rx.recv()?;
        bookmark = now();
        let start = Instant::now();
        loop {
            match signal {
                Signal::Stop => return Ok(()),
                Signal::Scan => scan = true,
                Signal::Path(p) if p == path => {
                    ensure!(path.is_dir(), "Disconnected");
                    scan = true
                }
                Signal::Path(p) if permitted(&p, r) && p.is_file() => {
                    paths.insert(p);
                }
                Signal::Path(p) => {
                    if r.options.recursive && p.is_dir() && safe(&p, r) {
                        scan = true
                    }
                }
            }
            if paths.len() >= 1024 || start.elapsed() >= Duration::from_millis(400) {
                break;
            }
            match rx.recv_timeout(Duration::from_millis(120)) {
                Ok(next) => signal = next,
                Err(_) => break,
            }
        }
    }
    Ok(())
}
