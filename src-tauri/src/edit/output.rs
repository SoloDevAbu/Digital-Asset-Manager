use super::*;
use crate::{
    import::{self, Control, Sources},
    operations,
    organization::{batch, export, Request},
};
use std::{
    io::Write,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle};

#[cfg(test)]
mod tests;
fn publish(
    root: &Path,
    dir: &Path,
    name: &str,
    number: bool,
    bytes: &[u8],
    hash: &str,
    c: &Control,
) -> Result<bool> {
    let folder = export::destination(dir, root)?;
    ensure!(folder == dir, "Destination changed");
    let Some(path) = export::available(dir, name, number)? else {
        return Ok(false);
    };
    export::room(bytes.len() as u64, fs2::available_space(dir)?)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    storage::verify(tmp.path(), hash)?;
    c.check()?;
    tmp.persist_noclobber(path)?;
    Ok(true)
}
fn save(root: &Path, id: i64, r: &Recipe, name: &str, bytes: &[u8], hash: &str) -> Result<i64> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join(name);
    std::fs::write(&path, bytes)?;
    let mut ctrl = Control::default();
    ctrl.derived = Some((id, serde_json::to_string(r)?, hash.into()));
    let report = import::run(root, Sources::Paths(vec![path]), 1, &ctrl, |_| {})?;
    ensure!(
        report.duplicates == 0,
        "Identical content already exists in the library"
    );
    ensure!(
        report.imported == 1,
        "Import failed: {}",
        report.errors.join(", ")
    );
    Ok(library::writer(root)?.query_row(
        "SELECT asset FROM managed WHERE digest=?",
        [hash],
        |r| r.get(0),
    )?)
}

fn process(
    s: &State,
    session: u64,
    mut request: Request,
    progress: Channel<usize>,
) -> Result<Value> {
    let c = Arc::new(Control::default());
    let (root, _lease) = operations::reserve(s, session, c.clone())?;
    let internal = request.action == "derive";
    #[cfg(feature = "bench-ui")]
    let scratch = if std::env::var("DAM_PREVIEW_CHECK").as_deref() == Ok("edit-soak") {
        Some(tempfile::tempdir()?)
    } else {
        None
    };
    #[cfg(not(feature = "bench-ui"))]
    let scratch: Option<tempfile::TempDir> = None;
    let dir = if internal {
        None
    } else if let Some(tmp) = &scratch {
        Some(tmp.path().canonicalize()?)
    } else {
        let Some(chosen) = rfd::FileDialog::new()
            .set_title("Export edited copies")
            .pick_folder()
        else {
            return Ok(Value::Null);
        };
        Some(export::destination(&chosen, &root)?)
    };
    let (ids, rev) = s.with(session, |lib| request.resolve(lib))?;
    ensure!(!internal || ids.len() == 1, "Save one asset at a time");
    let db = library::writer(&root)?;
    let tx = db.unchecked_transaction()?;
    let revision: i64 = tx.query_row("SELECT revision FROM sequence", [], |r| r.get(0))?;
    ensure!(
        request.expected == Some(revision) && rev.is_none_or(|v| v == revision),
        "Selection changed. Reopen the editor."
    );
    let data = &request.data;
    let r: Recipe = serde_json::from_value(data["recipe"].clone())?;
    r.validate()?;
    let plan = batch::plan(&tx, data, &ids, true, |_| c.check())?;
    ensure!(
        plan["invalid"] == 0,
        "Invalid output name. Check the template."
    );
    if data["retry"].is_array() {
        tx.execute(
            "DELETE FROM planned WHERE asset NOT IN (SELECT value FROM json_each(?))",
            [data["retry"].to_string()],
        )?;
    }
    let mark = {
        let _gate = s.editor.cache.lock().unwrap();
        stamp(&r, data["png"].as_str().unwrap_or_default(), |id| {
            read(file(&root, &tx, id)?)
        })?
    };
    let mut stmt = tx.prepare("SELECT asset,new FROM planned ORDER BY pos")?;
    let mut rows = stmt.query([])?;
    let (mut done, mut skipped, mut written, mut total_bytes) = (0usize, 0, 0, 0u64);
    let mut failed = vec![];
    let mut child = None;
    let mut last_update = Instant::now();
    let mut reported = 0;
    while let Some(row) = rows.next()? {
        if c.check().is_err() {
            break;
        }
        let id: i64 = row.get(0)?;
        let name: String = row.get(1)?;
        let result = (|| -> Result<Option<usize>> {
            let name = format!(
                "{}.{}",
                name.rsplit_once('.').context("Missing extension")?.0,
                r.format
            );
            batch::portable(&name)?;
            let bytes = {
                let _gate = s.editor.cache.lock().unwrap();
                c.check()?;
                let src = codec::decode(&read(file(&root, &tx, id)?)?, None, false)?;
                let (img, _) = engine::render(
                    Cow::Owned(src.img),
                    src.size,
                    &r,
                    mark.as_ref(),
                    false,
                    &|| c.check(),
                )?;
                codec::encode(&img, src.exif.as_deref(), &r, &|| c.check())?
            };
            ensure!(
                r.target == 0 || bytes.len() <= r.target as usize * 1024,
                "Target not reached ({} bytes). Reduce dimensions or raise the limit.",
                bytes.len()
            );
            let hash = storage::hex(Sha256::new_with_prefix(&bytes));
            c.check()?;
            if let Some(dir) = &dir {
                if !publish(
                    &root,
                    dir,
                    &name,
                    data["conflict"] == "number",
                    &bytes,
                    &hash,
                    &c,
                )? {
                    return Ok(None);
                }
            } else {
                child = Some(save(&root, id, &r, &name, &bytes, &hash)?)
            }
            Ok(Some(bytes.len()))
        })();
        match result {
            Ok(Some(n)) => {
                written += 1;
                total_bytes += n as u64
            }
            Ok(None) => skipped += 1,
            Err(e) => {
                if c.check().is_err() {
                    break;
                }
                failed.push(json!([id, name, e.to_string()]))
            }
        }
        done += 1;
        // Small images can finish faster than the WebView can paint progress.
        // The summary still includes every file, even when cancelled.
        if done == 1 || last_update.elapsed() >= Duration::from_millis(100) {
            let _ = progress.send(done);
            last_update = Instant::now();
            reported = done;
        }
        if failed.len() >= 1000 {
            break;
        }
        std::thread::yield_now();
    }
    if done != reported {
        let _ = progress.send(done);
    }
    Ok(
        json!({"done":done,"written":written,"bytes":total_bytes,"skipped":skipped,"failed":failed,"child":child,"cancelled":c.check().is_err(),"limited":failed.len()>=1000}),
    )
}
#[tauri::command]
pub async fn edit_output(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    request: Request,
    progress: Channel<usize>,
) -> Reply<Value> {
    let result = job(&state, move |s| process(s, session, request, progress)).await?;
    if result["child"].is_i64() {
        crate::color_jobs::schedule(&state, app, session, false);
    }
    Ok(result)
}
