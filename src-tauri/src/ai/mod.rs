mod clip;
mod index;
mod packages;
mod search;
#[cfg(test)]
mod tests;
pub mod worker;

use crate::{job, library, storage, Reply, Shared};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::Read,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Mutex,
    },
};
use tauri::Manager as _;

#[derive(Default)]
pub struct Manager {
    transfer: packages::Transfer,
    pool: worker::Pool,
    epoch: AtomicU64,
    search: Arc<AtomicU64>,
    enabled: AtomicBool,
    processing: Mutex<()>,
}
impl Manager {
    pub fn reset(&self) {
        self.enabled.store(false, SeqCst);
        self.epoch.fetch_add(1, SeqCst);
        self.search.fetch_add(1, SeqCst);
        self.pool.release();
    }
    fn valid(&self, epoch: u64) -> bool {
        self.enabled.load(SeqCst) && self.epoch.load(SeqCst) == epoch
    }
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Input {
    id: i64,
    after: i64,
    epoch: u64,
    digest: String,
    kind: String,
    vision: bool,
    ocr: bool,
    balanced: bool,
    labels: Vec<String>,
    text: Option<String>,
    confidence: Option<f64>,
    label: String,
    query: crate::catalog::Query,
    min: f64,
    skip: bool,
    limit: usize,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
}

#[tauri::command]
pub async fn local_ai(
    webview: tauri::Webview,
    state: tauri::State<'_, Shared>,
    app: tauri::AppHandle,
    session: u64,
    action: String,
    data: Input,
) -> Reply<Value> {
    let progress = data.progress.as_ref().map(|id| id.channel_on(webview));
    job(&state, move |s| {
        dispatch(s, app, session, action, data, progress)
    })
    .await
}
fn dispatch(
    s: &crate::State,
    app: tauri::AppHandle,
    session: u64,
    action: String,
    data: Input,
    progress: Option<tauri::ipc::Channel<Value>>,
) -> Result<Value> {
    let a = &s.ai;
    let root = app.path().app_data_dir()?.join("local-ai-v1");
    let library = s.with(session, |lib| Ok(lib.root.clone()))?;
    let d = data;
    let id = d.id;
    let kind = d.kind.as_str();
    let valid = || a.valid(d.epoch) && s.session.load(SeqCst) == session;
    match action.as_str() {
        "packages" => {
            return Ok(json!({
                "vision":packages::installed(&root,"vision"),
                "ocr":packages::installed(&root,"ocr")
            }));
        }
        "download" | "local" | "remove" => {
            if action == "remove" {
                ensure!(!a.enabled.load(SeqCst), "Disable AI before removing models");
            }
            a.transfer.change(&app, &root, &action, kind)?;
            return Ok(Value::Null);
        }
        "pause" | "cancel" => {
            a.transfer.control(&action, &root, kind)?;
            return Ok(Value::Null);
        }
        "activate" | "disable" => {
            return s.with(session, |_| {
                a.reset();
                if action == "activate" {
                    ensure!(d.vision || d.ocr, "Install and choose a model first");
                    for (on, k) in [(d.vision, "vision"), (d.ocr, "ocr")] {
                        ensure!(
                            !on || packages::installed(&root, k),
                            "Missing model. Open Local AI settings."
                        );
                    }
                    ensure!(
                        fs2::available_space(&library)? > 64 << 20,
                        "Free at least 64 MiB for indexing"
                    );
                    a.enabled.store(true, SeqCst);
                    #[cfg(feature = "bench-ui")]
                    println!("AI activation complete");
                }
                Ok(json!(a.epoch.load(SeqCst)))
            });
        }
        "stopSearch" => {
            a.search.fetch_add(1, SeqCst);
            return Ok(Value::Null);
        }
        "clear" => {
            return s.with(session, |l| {
                ensure!(!a.enabled.load(SeqCst), "Disable AI first");
                ensure!(matches!(kind, "vision" | "ocr" | "all"), "Unknown index");
                index::clear(&mut l.db, kind)?;
                Ok(Value::Null)
            });
        }
        "status" | "next" => {
            if action == "next" {
                ensure!(valid(), "Index stopped");
            }
            let db = library::writer(&library)?;
            if action == "status" {
                return index::counts(&db);
            }
            ensure!(
                fs2::available_space(&library)? > 64 << 20,
                "Low disk space. Index paused."
            );
            return Ok(json!(index::pending(&db, d.after, id, d.vision, d.ocr)?));
        }
        "details" => return s.with(session, |l| index::details(&l.db, id, &d.label)),
        "reject" => {
            return s.with(session, |l| {
                l.db.execute(
                    "UPDATE ai_suggestions SET decision='' WHERE asset=? AND label=? AND decision IS NULL",
                    rusqlite::params![id,d.label],
                )?;
                Ok(Value::Null)
            });
        }
        _ => (),
    }
    ensure!(valid(), "AI stopped");
    match action.as_str() {
        "embed" => {
            let _permit = a.processing.lock().unwrap();
            ensure!(valid(), "Index stopped");
            ensure!(
                d.labels.len() <= 32
                    && d.labels.iter().all(|l| !l.trim().is_empty()
                        && l.len() <= 96
                        && !l.contains([',', '\n', '\0'])),
                "Use up to 32 short category names"
            );
            let path = s.with(session, |l| {
                index::check(&l.db, id, &d.digest, false)?;
                Ok(storage::managed(&library, &l.db, id))
            })?;
            let result = match path.and_then(|p| clip::pixels(&p)) {
                Ok(p) => {
                    Some(
                        a.pool
                            .infer(&root.join("vision"), d.balanced, &p, &d.labels, valid)?,
                    )
                }
                Err(_) => None,
            };
            s.with(session, |l| {
                ensure!(valid(), "Index stopped");
                Ok(json!(index::store(&mut l.db, id, &d.digest, result)?))
            })
        }
        "recognized" => s.with(session, |l| {
            ensure!(valid(), "Index stopped");
            index::save_ocr(&mut l.db, id, &d.digest, d.text.as_deref(), d.confidence)?;
            Ok(Value::Null)
        }),
        "search" => {
            let ticket = a.search.fetch_add(1, SeqCst) + 1;
            let current = || valid() && a.search.load(SeqCst) == ticket;
            search::register()?;
            let db = library::writer(&library)?;
            let revision = a.search.clone();
            db.progress_handler(5000, Some(move || revision.load(SeqCst) != ticket));
            let vector = if id > 0 {
                db.query_row(
                    "SELECT embedding FROM ai_vectors WHERE asset=? AND version=?",
                    rusqlite::params![id, index::VISION],
                    |r| r.get(0),
                )
                .context("Index this image first")?
            } else {
                let text = d.text.as_deref().unwrap_or("").trim();
                ensure!(
                    !text.is_empty() && text.len() <= 2048,
                    "Enter a short description"
                );
                a.pool
                    .infer(
                        &root.join("vision"),
                        d.balanced,
                        text.as_bytes(),
                        &[],
                        current,
                    )?
                    .0
            };
            ensure!(current(), "Search cancelled");
            let hits = search::rank(&db, d.query, id, vector, d.min, d.skip, d.limit, |items| {
                if let Some(ch) = progress.filter(|_| current()) {
                    let _ = ch.send(json!(items));
                }
            })?;
            ensure!(current(), "Search cancelled");
            Ok(json!(hits))
        }
        _ => anyhow::bail!("Unknown AI command"),
    }
}

#[tauri::command]
pub async fn ai_bytes(
    state: tauri::State<'_, Shared>,
    app: tauri::AppHandle,
    session: u64,
    data: Input,
) -> Reply<tauri::ipc::Response> {
    job(&state, move |s| {
        let _permit = s.ai.processing.lock().unwrap();
        let d = data;
        ensure!(
            s.ai.valid(d.epoch) && session == s.session.load(SeqCst),
            "AI stopped"
        );
        let mut bytes = vec![];
        if d.id == 0 {
            let root = app.path().app_data_dir()?.join("local-ai-v1/ocr");
            packages::verified(&root, 2)?
                .take(4113088)
                .read_to_end(&mut bytes)?;
        } else {
            let (path, pdf) = s.with(session, |l| {
                index::check(&l.db, d.id, &d.digest, true)?;
                let pdf = l.db.query_row(
                    "SELECT mime='application/pdf' FROM managed WHERE asset=?",
                    [d.id],
                    |r| r.get::<_, bool>(0),
                )?;
                Ok((storage::managed(&l.root, &l.db, d.id)?, pdf))
            })?;
            if pdf {
                let f = std::fs::File::open(path)?;
                ensure!(f.metadata()?.len() <= 64 << 20, "PDF exceeds 64 MiB");
                f.take(64 << 20).read_to_end(&mut bytes)?;
            } else {
                bytes = crate::media::render(&path, 2048)?;
            }
        }
        ensure!(
            s.ai.valid(d.epoch) && session == s.session.load(SeqCst),
            "AI stopped"
        );
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}
