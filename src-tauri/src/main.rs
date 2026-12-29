#![cfg_attr(
    not(any(debug_assertions, feature = "native-smoke", feature = "bench-ui")),
    windows_subsystem = "windows"
)]
mod ai;
mod boards;
mod catalog;
mod color;
mod color_jobs;
mod discover_commands;
mod discovery;
mod edit;
mod embedded;
mod fonts;
mod import;
mod integrations;
mod library;
mod manage;
mod media;
mod operations;
mod organization;
mod preview;
mod review;
mod similar;
mod storage;
#[cfg(test)]
mod tests;
mod thumbnails;

use anyhow::{ensure, Context, Result};
use catalog::{Detail, Info, Page, Query};
use library::Library;
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager};

#[derive(Default)]
struct State {
    ai: ai::Manager,
    integrations: integrations::Manager,
    editor: edit::Editor,
    review: Mutex<review::Results>,
    colors: color_jobs::Manager,
    viewer: preview::Manager,
    inspector: embedded::Manager,
    font_scan: AtomicU64,
    font_requests: Mutex<std::collections::HashSet<(u64, u64)>>,
    board_dirty: std::sync::atomic::AtomicBool,
    drafting: std::sync::atomic::AtomicBool,
    organizing: std::sync::atomic::AtomicBool,
    cancel_edit: Arc<std::sync::atomic::AtomicBool>,
    active: Mutex<Option<Library>>,
    session: AtomicU64,
    latest: Arc<AtomicU64>,
    preview: Arc<AtomicU64>,
    counts: Arc<AtomicU64>,
    jobs: AtomicUsize,
    task: Mutex<Option<Arc<import::Control>>>,
    retry: Mutex<Option<fs::File>>,
    dropped: Mutex<Vec<PathBuf>>,
    clipboard: Mutex<Option<arboard::Clipboard>>,
}
type Shared = Arc<State>;
type Reply<T> = Result<T, String>;

impl State {
    fn with<T>(&self, session: u64, f: impl FnOnce(&mut Library) -> Result<T>) -> Result<T> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| anyhow::anyhow!("Restart the app to reopen this catalog"))?;
        ensure!(session == self.session.load(SeqCst), "Library changed");
        f(active.as_mut().context("Library closed")?)
    }
}

// Reject overflow before scheduling work on Tauri's blocking pool.
async fn job<T: Send + 'static>(
    state: &Shared,
    work: impl FnOnce(&State) -> Result<T> + Send + 'static,
) -> Reply<T> {
    let state = state.clone();
    state
        .jobs
        .fetch_update(SeqCst, SeqCst, |n| (n < 16).then_some(n + 1))
        .map_err(|_| "Library busy. Try again.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = work(&state);
        state.jobs.fetch_sub(1, SeqCst);
        result.map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn library_action(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    action: String,
    name: Option<String>,
) -> Reply<Option<Info>> {
    let settings = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let result = job(&state, move |state| {
        let last = settings.join("last-library.json");
        #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
        let sandbox = {
            let path = PathBuf::from(
                std::env::var_os("DAM_TEST_LIBRARY").context("Choose an isolated test library")?,
            );
            ensure!(
                path.join(".dam-fixture").is_file(),
                "Expected a generated fixture library"
            );
            Some(path)
        };
        #[cfg(not(any(feature = "native-smoke", feature = "bench-ui")))]
        let sandbox: Option<PathBuf> = None;
        let next = match action.as_str() {
            "restore" => {
                if let Some(ref path) = sandbox {
                    Some(library::open(path)?)
                } else if last.try_exists()? {
                    Some(library::open(&serde_json::from_slice::<PathBuf>(
                        &fs::read(&last)?,
                    )?)?)
                } else {
                    return Ok(None);
                }
            }
            "close" => None,
            #[cfg(feature = "bench-ui")]
            "open" if std::env::var_os("DAM_SWITCH_BENCH").is_some() => {
                Some(library::open(sandbox.as_ref().context("Missing fixture")?)?)
            }
            "open" | "create" => {
                let create = action == "create";
                let dialog = rfd::FileDialog::new().set_title(if create {
                    "Choose a parent folder for your new library"
                } else {
                    "Choose a library folder"
                });
                let Some(dir) = dialog.pick_folder() else {
                    return Ok(None);
                };
                Some(if create {
                    library::create(&dir, &name.context("Missing library name")?)?
                } else {
                    library::open(&dir)?
                })
            }
            _ => anyhow::bail!("Unknown library action"),
        };
        let mut active = state
            .active
            .lock()
            .map_err(|_| anyhow::anyhow!("Library unavailable"))?;
        ensure!(
            !state.board_dirty.load(SeqCst)
                && state.task.lock().unwrap().is_none()
                && !state.organizing.load(SeqCst),
            "Wait for the library operation to finish or cancel the import"
        );
        let session = state.session.load(SeqCst) + 1;
        let info = next.as_ref().map(|lib| lib.info(session)).transpose()?;
        if sandbox.is_none() {
            fs::create_dir_all(&settings)?;
            if let Some(lib) = &next {
                let temp = tempfile::NamedTempFile::new_in(settings)?;
                serde_json::to_writer(temp.as_file(), &lib.root)?;
                temp.persist(last)?;
            } else if last.try_exists()? {
                fs::remove_file(last)?;
            }
        }
        state.session.store(session, SeqCst);
        state.ai.reset();
        state.viewer.clear();
        state.inspector.clear();
        state.font_scan.store(0, SeqCst);
        state.colors.reset(session);
        *state.review.lock().unwrap() = review::Results::default();
        state.latest.store(0, SeqCst);
        *state.retry.lock().unwrap() = None;
        state.dropped.lock().unwrap().clear();
        *active = next;
        drop(active);
        state.editor.clear();
        Ok(info)
    })
    .await?;
    // Bench WebViews are incognito. Seed the saved opt-in before returning
    // the generated fixture to React so startup follows the real lazy path.
    #[cfg(feature = "bench-ui")]
    if let Some(info) = &result {
        if std::env::var("DAM_AI_START").as_deref() == Ok("1") {
            let key =
                serde_json::to_string(&format!("dam.local-ai.1/{}/{}", info.path, info.created))
                    .map_err(|e| e.to_string())?;
            app.get_webview_window("main")
                .ok_or("Missing benchmark window")?
                .eval(format!(r#"localStorage.setItem({key}, JSON.stringify({{enabled:true,vision:true,ocr:true}}))"#))
                .map_err(|e| e.to_string())?;
        }
    }
    if result.is_some() || state.active.lock().unwrap().is_none() {
        integrations::activate(&state, app, state.session.load(SeqCst));
    }
    Ok(result)
}

#[tauri::command]
async fn page(
    state: tauri::State<'_, Shared>,
    session: u64,
    request: u64,
    query: Query,
    snapshot: Option<usize>,
    start: usize,
    limit: usize,
) -> Reply<Page> {
    if state.session.load(SeqCst) != session {
        return Err("Library changed".into());
    }
    let foreground = state
        .task
        .lock()
        .unwrap()
        .as_ref()
        .map(import::Control::foreground);
    #[cfg(feature = "bench-ui")]
    let started = std::time::Instant::now();
    state.latest.fetch_max(request, SeqCst);
    job(&state, move |s| {
        let _reading = foreground;
        s.with(session, |lib| {
            let latest = s.latest.clone();
            ensure!(latest.load(SeqCst) == request, "Cancelled");
            // Opt-in only for fixed storage. A mapped window avoids thousands
            // of individual reads on a cold, scattered posting list. Release
            // it before returning, including on interruption.
            let mapped =
                query.mapped && start == 0 && (!query.text.is_empty() || query.rules.is_some());
            if mapped {
                lib.db.execute_batch("PRAGMA mmap_size=1073741824")?;
            }
            lib.db
                .progress_handler(1000, Some(move || latest.load(SeqCst) != request));
            // Counts, positions and metadata must share one WAL snapshot.
            let result = (|| {
                lib.db.execute_batch("BEGIN DEFERRED")?;
                lib.page_at(query, start, limit, snapshot)
            })();
            lib.db.progress_handler(0, None::<fn() -> bool>);
            if !lib.db.is_autocommit() {
                lib.db.execute_batch("ROLLBACK")?;
            }
            if mapped {
                lib.db.execute_batch("PRAGMA mmap_size=0")?;
            }
            #[cfg(feature = "bench-ui")]
            if start == 0 && std::env::var_os("DAM_TRACE").is_some() {
                if let Ok(page) = &result {
                    let elapsed = started.elapsed();
                    let bytes = serde_json::to_vec(page)?.len();
                    println!(
                        "PAGE request={request} host_us={} encode_probe_us={} bytes={bytes}",
                        elapsed.as_micros(),
                        (started.elapsed() - elapsed).as_micros()
                    );
                }
            }
            result
        })
    })
    .await
}

#[tauri::command]
async fn detail(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
) -> Reply<(Detail, serde_json::Value)> {
    job(&state, move |s| {
        s.with(session, |lib| {
            let tx = lib.db.unchecked_transaction()?;
            let result = (lib.detail(id)?, organization::properties(&tx, &[id])?);
            tx.commit()?;
            Ok(result)
        })
    })
    .await
}
#[tauri::command]
async fn update(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
    favorite: Option<bool>,
    stars: Option<u8>,
) -> Reply<Info> {
    job(&state, move |s| {
        s.with(session, |lib| {
            lib.update(id, favorite, stars)?;
            lib.info(session)
        })
    })
    .await
}
#[tauri::command]
async fn thumbnail(
    state: tauri::State<'_, Shared>,
    session: u64,
    key: i64,
    edge: u32,
    limit: i64,
) -> Reply<tauri::ipc::Response> {
    job(&state, move |s| {
        let (root, previous, src) = s.with(session, |lib| {
            Ok((
                lib.root.clone(),
                thumbnails::previous(&lib.db, key, edge)?,
                if key < 0 {
                    Some(storage::managed_info(
                        &lib.root,
                        &lib.db,
                        key.checked_neg().context("Unknown key")?,
                    )?)
                } else {
                    None
                },
            ))
        })?;
        let store = |edge, version: &str, data: &[u8], changed| {
            s.with(session, |lib| {
                if key < 0 {
                    ensure!(
                        lib.db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM managed WHERE asset=?)",
                            [-key],
                            |r| r.get::<_, bool>(0)
                        )?,
                        "Asset removed"
                    );
                }
                lib.store_thumb(
                    key,
                    edge,
                    version,
                    data,
                    changed,
                    limit.clamp(16, 4096) * 1048576,
                )
            })
        };
        let mut sample = None;
        let collect = key < 0 && (s.colors.running() || s.task.lock().unwrap().is_some());
        let output = collect.then_some(&mut sample);
        let (data, version, changed) = match src {
            Some((path, side))
                if side > 512
                    && edge < 512
                    && !path.extension().is_some_and(|ext| ext == "svg") =>
            {
                thumbnails::from_preview(
                    &root,
                    key,
                    edge,
                    previous,
                    &path,
                    output,
                    || s.with(session, |lib| thumbnails::previous(&lib.db, key, 512)),
                    |stamp, bytes| store(512, stamp, bytes, true),
                )?
            }
            Some((path, _)) => thumbnails::sampled(&root, key, edge, previous, &path, output)?,
            None => thumbnails::load(&root, key, edge, previous)?,
        };
        store(edge, &version, &data, changed)?;
        if collect {
            s.colors.visible(session, -key, version, sample);
        }
        Ok(tauri::ipc::Response::new(data))
    })
    .await
}
#[tauri::command]
async fn trim_cache(state: tauri::State<'_, Shared>, session: u64, limit: i64) -> Reply<()> {
    job(&state, move |s| {
        while !s.with(session, |lib| {
            lib.trim_step(limit.clamp(0, 4096) * 1048576, 64)
        })? {
            std::thread::yield_now();
        }
        Ok(())
    })
    .await
}

#[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
#[tauri::command]
fn finish_smoke(app: AppHandle, report: String) {
    #[cfg(feature = "bench-ui")]
    if matches!(report.as_str(), "MARK sidebar" | "MARK organization") {
        println!(
            "Sidebar requests {}",
            organization::BROWSE_READS.swap(0, SeqCst)
        );
    }
    if report.starts_with("MARK ERROR ") {
        println!("{report}");
        app.exit(1);
        return;
    }
    if report.starts_with("MARK ") {
        println!("{report}");
        return;
    }
    println!("NATIVE_SMOKE_PASSED {report}");
    app.exit(0);
}

#[tauri::command]
fn metadata_pending(state: tauri::State<'_, Shared>, session: u64, dirty: bool) {
    if session == state.session.load(SeqCst) {
        state.drafting.store(dirty, SeqCst);
    }
}
fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--dam-encoder")
    {
        if ai::worker::serve().is_err() {
            std::process::exit(1)
        }
        return;
    }
    let builder = tauri::Builder::default()
        .manage(Arc::new(State::default()))
        .register_asynchronous_uri_scheme_protocol("dam", |ctx, req, responder| {
            let state = ctx.app_handle().state::<Shared>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(preview::respond(&state, req))
            });
        })
        .on_window_event(operations::event);
    #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
    let builder = builder.on_page_load(|window, payload| {
        #[cfg(feature = "bench-ui")]
        if std::env::var_os("DAM_EMPTY_BENCH").is_some() {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                // Require the content process and JS bridge to be live before timing.
                window.eval(r#"
                  if (document.querySelector("body[data-control]")) {
                    const report = message => window.__TAURI_INTERNALS__.invoke("finish_smoke", {report:message});
                    setTimeout(async () => {
                      await report("MARK idle");
                      setTimeout(() => report("{}"), 10000);
                    }, 6000);
                  }
                "#).expect("Start blank WebView probe");
            }
            return;
        }
        if payload.event() == tauri::webview::PageLoadEvent::Finished {
            #[cfg(feature = "bench-ui")]
            window
                .eval("window.__benchmark = true")
                .expect("Enable benchmark");
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_TEST_SOURCE").is_some() {
                window.eval("window.__importBench=true").unwrap();
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_SWITCH_BENCH").is_some() {
                window.eval("window.__switchBench=true").unwrap();
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_COLOR_BENCH").is_some() {
                window.eval("window.__colorBench=true").unwrap();
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_BROWSE_BENCH").is_some() {
                window.eval("window.__browseBench=true").unwrap();
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_ORGANIZE").is_some() {
                window.eval("window.__organize=true").unwrap();
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_SEARCH_BENCH").is_some() {
                window.eval("window.__searchBench=true").unwrap();
                if std::env::var("DAM_SEARCH_BENCH").as_deref() == Ok("soak") {
                    window.eval("window.__searchSoak=true").unwrap();
                }
                if std::env::var_os("DAM_MAPPED").is_some() {
                    window.eval("window.__mapped=true").unwrap();
                }
            }
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_CAPTURE").is_some() {
                window.eval("window.__capture=true").unwrap();
            }
            if let Ok(mode) = std::env::var("DAM_PREVIEW_CHECK") {
                window
                    .eval(format!(
                        "window.previewMode={}",
                        serde_json::to_string(&mode).unwrap()
                    ))
                    .unwrap();
                window
                    .eval(include_str!("../../scripts/preview-check.js"))
                    .unwrap();
            }
            window
                .eval(include_str!("../../scripts/webview.js"))
                .expect("Start native checks");
        }
    });
    let context = tauri::generate_context!();
    // Benchmarks must start clean even if a previous run finished in Gallery.
    // Never write test view choices into the installed app's preference store.
    #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
    let context = {
        let mut isolated = context;
        for window in &mut isolated.config_mut().app.windows {
            window.incognito = true;
            #[cfg(feature = "bench-ui")]
            if std::env::var_os("DAM_EMPTY_BENCH").is_some() {
                window.create = false;
            }
        }
        isolated
    };
    #[cfg(feature = "bench-ui")]
    let builder = if std::env::var_os("DAM_EMPTY_BENCH").is_some() {
        builder.setup(|app| {
            // Keep the normal origin, headers, dimensions and WebKit process.
            // about:blank can skip creating the content process altogether.
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_web_resource_request(|_, response| {
                    *response.body_mut() = std::borrow::Cow::Borrowed(
                        b"<!doctype html><html><body data-control></body></html>",
                    );
                })
                .build()?;
            Ok(())
        })
    } else {
        builder
    };
    builder
        .invoke_handler(tauri::generate_handler![
            ai::local_ai,
            ai::ai_bytes,
            color_jobs::palette_info,
            color_jobs::color_index,
            color_jobs::save_palette,
            preview::preview_open,
            preview::preview_close,
            preview::waveform,
            library_action,
            page,
            detail,
            metadata_pending,
            fonts::commands::cancel_font,
            fonts::commands::font_info,
            fonts::commands::font_bytes,
            fonts::commands::font_choices,
            fonts::commands::index_fonts,
            fonts::commands::stop_fonts,
            fonts::commands::font_installer,
            embedded::technical,
            embedded::cancel_technical,
            embedded::copy_text,
            update,
            thumbnail,
            trim_cache,
            discover_commands::discover,
            organization::org_read,
            organization::organize,
            organization::cancel_edit,
            review::review_assets,
            organization::export::export_assets,
            integrations::integrations,
            integrations::share::share_assets,
            boards::board_command,
            boards::board_pending,
            boards::files::board_import,
            boards::files::board_export,
            edit::edit_data,
            edit::edit_preview,
            edit::edit_release,
            edit::output::edit_output,
            operations::start_import,
            operations::control_import,
            operations::manage_assets,
            operations::storage_info,
            #[cfg(any(feature = "native-smoke", feature = "bench-ui"))]
            finish_smoke
        ])
        .run(context)
        .expect("Run desktop");
}
