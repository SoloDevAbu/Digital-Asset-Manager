pub mod commit;
mod prepare;
use crate::{library, storage};
use anyhow::{ensure, Result};
use serde::Serialize;
use std::{
    fs::File,
    io::{BufRead, BufReader, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        mpsc::{sync_channel, RecvTimeoutError},
        Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Attribution {
    pub tags: Vec<String>,
    pub source: String,
    pub description: String,
    pub collection: Option<i64>,
}
#[derive(Default)]
pub struct Control {
    pub attribution: Option<Attribution>,
    pub derived: Option<(i64, String, String)>,
    pub destination: Option<(String, i64)>,
    paused: Mutex<bool>,
    readers: AtomicUsize,
    wake: Condvar,
    cancelled: AtomicBool,
    pub discovered: AtomicUsize,
    done: AtomicBool,
}
pub struct Foreground(std::sync::Arc<Control>);
impl Drop for Foreground {
    fn drop(&mut self) {
        self.0.readers.fetch_sub(1, SeqCst);
    }
}
impl Control {
    pub fn with_destination(destination: Option<(String, i64)>) -> Self {
        Self {
            destination,
            ..Default::default()
        }
    }
    pub fn foreground(self: &std::sync::Arc<Self>) -> Foreground {
        self.readers.fetch_add(1, SeqCst);
        Foreground(self.clone())
    }
    pub fn set(&self, action: &str) {
        let mut p = self.paused.lock().unwrap();
        *p = action == "pause";
        if action == "cancel" {
            self.cancelled.store(true, SeqCst)
        }
        self.wake.notify_all();
    }
    pub(crate) fn check(&self) -> Result<()> {
        let guard = self.paused.lock().unwrap();
        drop(
            self.wake
                .wait_while(guard, |p| *p && !self.cancelled.load(SeqCst))
                .unwrap(),
        );
        ensure!(!self.cancelled.load(SeqCst), "Cancelled");
        Ok(())
    }
}
#[derive(Serialize, Default)]
pub struct Report {
    pub discovered: usize,
    pub imported: usize,
    pub duplicates: usize,
    pub failed: usize,
    pub matches: Vec<(String, i64)>,
    pub errors: Vec<String>,
    pub stage: &'static str,
    pub scanned: bool,
    #[serde(skip)]
    pub retry: Option<File>,
}
impl Report {
    fn failure(&mut self, path: &Path, reason: &str) {
        self.failed += 1;
        if self.errors.len() < 40 {
            self.errors.push(format!("{} — {reason}", path.display()));
        }
        if let Some(file) = self.retry.as_mut() {
            if let Ok(line) = serde_json::to_string(path) {
                let _ = writeln!(file, "{line}");
            }
        }
    }
    fn snapshot(&mut self, control: &Control, stage: &'static str) {
        self.scanned = control.done.load(SeqCst);
        self.discovered = control.discovered.load(SeqCst);
        self.stage = stage;
    }
}
pub enum Sources {
    Paths(Vec<PathBuf>),
    Retry(File),
}
// A concurrent catalog writer can return SQLITE_BUSY even before the
// connection's busy handler is installed. Retry only acquisition, never
// replay a transaction or a file publication. Keep the import lease.
fn acquire<T>(mut open: impl FnMut() -> Result<T>) -> Result<T> {
    let start = Instant::now();
    for delay in [25, 50, 100, 200, 400] {
        match open() {
            Err(e)
                if start.elapsed() < Duration::from_secs(4)
                    && e.downcast_ref::<rusqlite::Error>()
                        .and_then(|e| e.sqlite_error_code())
                        == Some(rusqlite::ErrorCode::DatabaseBusy) =>
            {
                thread::sleep(Duration::from_millis(delay));
            }
            other => return other,
        }
    }
    open()
}

pub fn run(
    root: &Path,
    mut sources: Sources,
    workers: usize,
    control: &Control,
    mut notify: impl FnMut(&Report),
) -> Result<Report> {
    let mut db = acquire(|| library::writer(root))?;
    // Updating all sort indexes can spill SQLite's per-statement rollback
    // journal to disk on every insert. Only this bounded writer uses memory
    // for temporary work. Catalog commits and pending files still use WAL.
    db.pragma_update(None, "temp_store", "MEMORY")?;
    let stage = storage::staging(root)?;
    let source_root = root.canonicalize()?;
    if let Sources::Retry(file) = &mut sources {
        file.rewind()?;
    }
    let mut report = Report {
        retry: Some(tempfile::tempfile()?),
        ..Default::default()
    };
    report.snapshot(control, "Discovering");
    notify(&report);
    thread::scope(|scope| -> Result<()> {
        let (paths, inbox) = sync_channel(48);
        let inbox = Mutex::new(inbox);
        let (results, rx) = sync_channel(12);
        scope.spawn(move || {
            let iter: Box<dyn Iterator<Item = PathBuf>> = match sources {
                Sources::Paths(list) => Box::new(list.into_iter()),
                Sources::Retry(file) => Box::new(
                    BufReader::new(file)
                        .lines()
                        .map_while(Result::ok)
                        .filter_map(|s| serde_json::from_str(&s).ok()),
                ),
            };
            prepare::discover(&source_root, iter, |p, e| {
                if control.check().is_err() {
                    return false;
                }
                control.discovered.fetch_add(1, SeqCst);
                paths.send((p, e)).is_ok()
            });
            control.done.store(true, SeqCst);
        });
        let inbox = std::sync::Arc::new(inbox);
        for _ in 0..workers.clamp(1, 2) {
            let inbox = inbox.clone();
            let stage = &stage;
            let output = results.clone();
            scope.spawn(move || {
                let mut buffer = vec![0; 256 * 1024];
                loop {
                    if control.check().is_err() {
                        break;
                    }
                    // Yield only while a real page read is pending. Do not penalize
                    // the next 80 files for a query that already finished.
                    if control.readers.load(SeqCst) > 0 {
                        thread::sleep(Duration::from_millis(1));
                    }
                    let item = inbox.lock().unwrap().recv();
                    let Ok((path, err)) = item else { break };
                    let result = if let Some(e) = err {
                        Err(anyhow::anyhow!(e))
                    } else {
                        prepare::copy(&path, stage, control, &mut buffer)
                    };
                    if output.send((path, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(inbox);
        drop(results);
        let mut last = Instant::now();
        let mut batch = Vec::with_capacity(32);
        loop {
            if control.cancelled.load(SeqCst) {
                break;
            }
            let finished = match rx.recv_timeout(Duration::from_millis(150)) {
                Ok((path, Ok(file))) => {
                    batch.push((path, file));
                    false
                }
                Ok((path, Err(e))) => {
                    if !control.cancelled.load(SeqCst) {
                        report.failure(&path, &format!("{e:#}"));
                    }
                    false
                }
                Err(RecvTimeoutError::Timeout) => false,
                Err(RecvTimeoutError::Disconnected) => true,
            };
            if control.cancelled.load(SeqCst) {
                break;
            }
            let tick = last.elapsed() >= Duration::from_millis(220);
            if batch.len() >= 32 || tick || finished {
                if let Err(e) = commit::commit(root, &mut db, &mut batch, &mut report, control) {
                    control.set("cancel");
                    return Err(e);
                }
            }
            if finished {
                break;
            }
            if tick {
                report.snapshot(
                    control,
                    if *control.paused.lock().unwrap() {
                        "Paused"
                    } else if control.done.load(SeqCst) {
                        "Copying"
                    } else {
                        "Discovering & copying"
                    },
                );
                notify(&report);
                last = Instant::now();
            }
        }
        Ok(())
    })?;
    report.snapshot(
        control,
        if control.cancelled.load(SeqCst) {
            "Cancelled"
        } else {
            "Complete"
        },
    );
    Ok(report)
}
#[cfg(test)]
mod tests;
