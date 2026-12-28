use super::*;
use notify::{EventKind, RecursiveMode, Watcher};
use std::sync::mpsc;
use wire::*;
pub(super) struct Bridge {
    _listener: notify::RecommendedWatcher,
    live: Arc<AtomicBool>,
    dir: Arc<tempfile::TempDir>,
    _lease: fs::File,
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.live.store(false, SeqCst);
        if let Some(root) = self.dir.path().parent() {
            let _ = fs::remove_file(root.join("active"));
        }
    }
}
pub(super) fn start(ctx: ContextState) -> Result<Bridge> {
    let root = base()?;
    let lease = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("owner"))?;
    fs2::FileExt::try_lock_exclusive(&lease)?;
    // Recover only our random session directories after an unclean shutdown.
    for item in fs::read_dir(&root)?.flatten() {
        if item.file_type()?.is_dir() && valid(&item.file_name().to_string_lossy()) {
            fs::remove_dir_all(item.path())?;
        }
    }
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| anyhow::anyhow!("Random unavailable"))?;
    let token = format!("{:032x}", u128::from_ne_bytes(nonce));
    let dir = Arc::new(
        tempfile::Builder::new()
            .prefix(&token)
            .rand_bytes(0)
            .tempdir_in(&root)?,
    );
    let (tx, rx) = mpsc::sync_channel(1);
    let mut listener = notify::recommended_watcher(move |r: notify::Result<notify::Event>| {
        if r.is_err()
            || r.is_ok_and(|e| {
                e.need_rescan()
                    || (!matches!(e.kind, EventKind::Access(_) | EventKind::Remove(_))
                        && e.paths
                            .iter()
                            .any(|p| p.extension().is_some_and(|s| s == "req")))
            })
        {
            let _ = tx.try_send(());
        }
    })?;
    listener.watch(dir.path(), RecursiveMode::NonRecursive)?;
    publish(&root.join("active"), &token)?;
    let live = Arc::new(AtomicBool::new(true));
    let bridge = Bridge {
        _listener: listener,
        live: live.clone(),
        dir: dir.clone(),
        _lease: lease,
    };
    thread::spawn(move || {
        while rx.recv().is_ok() && live.load(SeqCst) {
            let Ok(items) = fs::read_dir(dir.path()) else {
                break;
            };
            for item in items.flatten() {
                let p = item.path();
                if !p.extension().is_some_and(|s| s == "req")
                    || !p.file_stem().and_then(|s| s.to_str()).is_some_and(valid)
                    || p.with_extension("out").exists()
                {
                    continue;
                }
                let response = process(&ctx, &token, &p, &live).unwrap_or_else(|_| {
                    json!({"v":VERSION,"ok":false,"error":"Capture rejected. Check the image, destination or active import."})
                });
                if live.load(SeqCst) && p.exists() {
                    let _ = publish(&p.with_extension("out"), &response);
                }
            }
        }
    });
    Ok(bridge)
}
fn clean(raw: &str) -> String {
    let Ok(mut url) = url::Url::parse(raw) else {
        return String::new();
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return String::new();
    }
    url.set_query(None);
    url.set_fragment(None);
    url.into()
}
pub(super) fn process(
    ctx: &ContextState,
    token: &str,
    path: &Path,
    live: &AtomicBool,
) -> Result<Value> {
    ensure!(
        !path.is_symlink() && path.metadata()?.len() <= 48 << 10,
        "Invalid envelope"
    );
    let r: Request = serde_json::from_slice(&fs::read(path)?)?;
    ensure!(
        r.v == VERSION && r.session == token && live.load(SeqCst),
        "Expired"
    );
    let s = ctx.state.upgrade().context("Closed")?;
    let Some(c) = r.capture else {
        return Ok(
            json!({"ok":true,"v":VERSION,"session":token,"places":destinations(&s,ctx.session)?}),
        );
    };
    let ext = c.extension()?;
    let data = path.with_extension("data");
    ensure!(
        data.is_file() && !data.is_symlink() && data.metadata()?.len() == c.size,
        "Invalid length"
    );
    let reader = image::ImageReader::open(&data)?.with_guessed_format()?;
    ensure!(
        reader.format() == image::ImageFormat::from_extension(ext),
        "MIME mismatch"
    );
    let (w, h) = reader.into_dimensions()?;
    ensure!(
        w > 0 && h > 0 && w <= 16384 && h <= 16384 && u64::from(w) * u64::from(h) <= 32_000_000,
        "Invalid dimensions"
    );
    let name: String = c
        .name
        .chars()
        .filter(|v| v.is_alphanumeric() || " _-".contains(*v))
        .take(65)
        .collect();
    let name = name.trim();
    let filename = format!("{}.{}", if name.is_empty() { "Capture" } else { name }, ext);
    organization::batch::portable(&filename)?;
    let tmp = tempfile::tempdir_in(path.parent().context("Session closed")?)?;
    let file = tmp.path().join(filename);
    fs::rename(data, &file)?;
    let source = clean(&c.source);
    let mut details = vec![c.description.replace('\0', "")];
    if !source.is_empty() {
        let title: String = c.title.chars().filter(|c| !c.is_control()).collect();
        if !title.is_empty()
            && !title.contains("://")
            && !(title.contains(['?', '&']) && title.contains('='))
        {
            details.push(title);
        }
        if let Some(host) = url::Url::parse(&source)?.host_str() {
            details.push(host.to_string());
        }
        let direct = clean(&c.direct);
        if !direct.is_empty() && direct != source {
            details.push(direct);
        }
    }
    let options = Options {
        tags: c.tags,
        folder: c.folder,
        collection: c.collection,
        ..Default::default()
    };
    let (added, duplicates, failed) = ctx.import(
        vec![file],
        &options,
        source,
        details.join("\n").trim().into(),
        live,
    )?;
    ensure!(failed == 0 && added + duplicates == 1, "Failed");
    ctx.event(
        if added > 0 {
            "Browser capture saved"
        } else {
            "Already in library"
        }
        .into(),
        added > 0,
    );
    Ok(json!({"v":1,"ok":true,"duplicate":duplicates>0}))
}
