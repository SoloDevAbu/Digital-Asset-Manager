use super::*;
use crate::{job, storage, Reply, Shared, State};
use anyhow::Context;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use sha2::Digest;
use std::{path::PathBuf, sync::atomic::Ordering::SeqCst};

struct Source {
    path: PathBuf,
    digest: String,
    ext: String,
}
fn source(s: &State, session: u64, id: i64) -> Result<Source> {
    s.with(session, |lib| {
        let (digest, ext): (String, String) = lib.db.query_row(
            "SELECT digest,ext FROM managed WHERE asset=? AND ext IN ('ttf','otf','woff','woff2')",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(Source {
            path: storage::managed(&lib.root, &lib.db, id)?,
            digest,
            ext,
        })
    })
}
fn verified(src: &Source) -> Result<Vec<u8>> {
    let bytes = load(&src.path)?;
    let mut hash = sha2::Sha256::new();
    hash.update(&bytes);
    ensure!(storage::hex(hash) == src.digest, "Managed font has changed");
    Ok(bytes)
}
fn read_face(s: &State, session: u64, id: i64, check: &impl Fn() -> Result<()>) -> Result<String> {
    let cached = || {
        s.with(session, |lib| {
            let record: Option<Option<String>> = lib
                .db
                .query_row(
                    "SELECT details FROM font_faces WHERE asset=? AND abs(version)=?
                 AND length(coalesce(details,''))<=524288",
                    params![id, VERSION],
                    |r| r.get(0),
                )
                .optional()?;
            record
                .map(|entry| entry.context("Unsupported or damaged font"))
                .transpose()
        })
    };
    if let Some(meta) = cached()? {
        return Ok(meta);
    }
    let _guard = GATE.lock().unwrap();
    check()?;
    if let Some(meta) = cached()? {
        return Ok(meta);
    }
    let src = source(s, session, id)?;
    let bytes = verified(&src)?;
    let face = parse(&bytes, check);
    check()?;
    s.with(session, |lib| {
        let tx = lib.db.transaction()?;
        ensure!(
            tx.prepare_cached("SELECT 1 FROM managed WHERE asset=? AND digest=?")?
                .exists(params![id, src.digest])?,
            "Font changed"
        );
        store(&tx, id, face.as_ref().ok())?;
        tx.execute("UPDATE sequence SET revision=revision+1", [])?;
        tx.commit()?;
        Ok(())
    })?;
    Ok(serde_json::to_string(&face?)?)
}
#[tauri::command]
pub async fn font_info(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
    ticket: u64,
) -> Reply<Value> {
    let request = (session, ticket);
    {
        let mut pending = state.font_requests.lock().unwrap();
        if pending.len() >= 16 || !pending.insert(request) {
            return Err("Too many font requests".into());
        }
    }
    let result = job(&state, move |s| {
        let data = read_face(s, session, id, &|| {
            ensure!(
                s.session.load(SeqCst) == session
                    && s.font_requests.lock().unwrap().contains(&request),
                "Font request expired"
            );
            Ok(())
        })?;
        Ok(serde_json::from_str(&data)?)
    })
    .await;
    state.font_requests.lock().unwrap().remove(&request);
    result
}
#[tauri::command]
pub fn cancel_font(state: tauri::State<'_, Shared>, session: u64, ticket: u64) {
    state
        .font_requests
        .lock()
        .unwrap()
        .remove(&(session, ticket));
}
#[tauri::command]
pub async fn font_bytes(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
) -> Reply<tauri::ipc::Response> {
    job(&state, move |s| {
        let src = source(s, session, id)?;
        s.with(session, |lib| {
            ensure!(
                lib.db
                    .prepare_cached("SELECT 1 FROM font_faces WHERE asset=? AND version=?")?
                    .exists(params![id, VERSION])?,
                "Inspect the font first"
            );
            Ok(())
        })?;
        let bytes = verified(&src)?;
        ensure!(s.session.load(SeqCst) == session, "Library changed");
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}
#[tauri::command]
pub async fn font_choices(
    state: tauri::State<'_, Shared>,
    session: u64,
    family: Option<String>,
    after: i64,
) -> Reply<Vec<Value>> {
    job(&state, move |s| {
        s.with(session, |lib| {
            let filter = if family.is_some() {
                "AND f.family=?1"
            } else {
                ""
            };
            let mut stmt = lib.db.prepare(&format!(
                "SELECT f.asset,f.family,f.style,f.weight,a.name FROM font_faces f
                 JOIN assets a ON a.id=f.asset WHERE f.version=1 AND a.trashed=0
                 {filter} AND f.asset>?2 ORDER BY f.asset LIMIT 80"
            ))?;
            let rows = stmt
                .query_map(params![family, after], |r| {
                    Ok(json!({
                      "id":r.get::<_,i64>(0)?, "family":r.get::<_,String>(1)?,
                      "style":r.get::<_,String>(2)?, "weight":r.get::<_,Option<u16>>(3)?,
                      "name":r.get::<_,String>(4)?
                    }))
                })?
                .collect::<rusqlite::Result<_>>()?;
            Ok(rows)
        })
    })
    .await
}
#[tauri::command]
pub fn stop_fonts(state: tauri::State<'_, Shared>, session: u64, ticket: u64) {
    if state.session.load(SeqCst) == session {
        let _ = state.font_scan.compare_exchange(ticket, 0, SeqCst, SeqCst);
    }
}
#[tauri::command]
pub async fn index_fonts(
    state: tauri::State<'_, Shared>,
    session: u64,
    ticket: u64,
    app: tauri::AppHandle,
) -> Reply<(usize, usize)> {
    use tauri::Emitter;
    state
        .with(session, |_| {
            ensure!(ticket != 0, "Invalid request");
            state.font_scan.store(ticket, SeqCst);
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    job(&state,move |s| {
        let check=|| {
            ensure!(s.session.load(SeqCst)==session&&s.font_scan.load(SeqCst)==ticket,"Indexing stopped");
            Ok(())
        };
        let mut count=0;
        let mut failed=0;
        for format in ["TTF","OTF","WOFF","WOFF2"] {
            let mut after=0;
            loop {
                check()?;
                let rows=s.with(session, |lib| {
                    let mut stmt=lib.db.prepare(
                        "SELECT id FROM assets a INDEXED BY by_type
                         WHERE trashed=0 AND format=? AND id>?
                         AND EXISTS(SELECT 1 FROM managed WHERE asset=a.id)
                         AND NOT EXISTS(SELECT 1 FROM font_faces WHERE asset=a.id AND abs(version)=?)
                         ORDER BY id LIMIT 32"
                    )?;
                    let ids=stmt.query_map(params![format,after,VERSION],|r|r.get::<_,i64>(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    Ok(ids)
                })?;
                if rows.is_empty(){break}
                for id in rows {
                    check()?;
                    if read_face(s,session,id,&check).is_err(){failed+=1;}
                    after=id;
                    count+=1;
                    if count%16==0{let _=app.emit("font-progress",(session,ticket,count));}
                    if s.jobs.load(SeqCst)>1{std::thread::sleep(std::time::Duration::from_millis(8));}
                }
            }
        }
        check()?;
        Ok((count,failed))
    }).await
}

#[tauri::command]
pub async fn font_installer(state: tauri::State<'_, Shared>, session: u64, id: i64) -> Reply<()> {
    job(&state, move |s| {
        let src = source(s, session, id)?;
        ensure!(
            matches!(src.ext.as_str(), "ttf" | "otf"),
            "Web fonts are preview only"
        );
        s.with(session, |lib| {
            let mut stmt = lib.db.prepare_cached(
                "SELECT 1 FROM font_faces JOIN assets ON asset=id
                 WHERE id=? AND version=? AND trashed=0",
            )?;
            ensure!(
                stmt.exists(params![id, VERSION])?,
                "A live, supported font is required"
            );
            Ok(())
        })?;
        handoff(s, session, id, src)
    })
    .await
}

#[cfg(any(feature = "native-smoke", feature = "bench-ui", test))]
fn handoff(_: &State, _: u64, _: i64, _: Source) -> Result<()> {
    anyhow::bail!("System installation is disabled in probes")
}

#[cfg(not(any(feature = "native-smoke", feature = "bench-ui", test)))]
fn handoff(s: &State, session: u64, id: i64, src: Source) -> Result<()> {
    let confirm=rfd::MessageDialog::new()
        .set_title("Open system font installer?")
        .set_description("Proceed only for a trusted font licensed for installation. Review duplicates in the system viewer. Choose user-only installation and cancel any overwrite. Installed copies persist independently of this library.")
        .set_buttons(rfd::MessageButtons::OkCancel).show();
    ensure!(
        confirm == rfd::MessageDialogResult::Ok,
        "Installation cancelled"
    );
    let current = source(s, session, id)?;
    ensure!(current.path == src.path, "Font changed");
    verified(&current)?;
    s.with(session, |lib| {
        ensure!(
            lib.db
                .prepare("SELECT 1 FROM assets WHERE id=? AND trashed=0")?
                .exists([id])?,
            "Font moved to Trash"
        );
        crate::manage::launch(&current.path, false).context(
            "Cannot launch the system font viewer. Check permissions and file associations.",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_face_is_verified_and_session_scoped() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = crate::library::create(dir.path(), "Legacy")?;
        let sample = include_bytes!("../../../tests/fonts/Roboto.ttf");
        let mut hash = sha2::Sha256::new();
        hash.update(sample);
        let digest = storage::hex(hash);
        let dest = storage::target(&lib.root, &digest, "ttf", true)?;
        std::fs::write(&dest, sample)?;
        lib.db.execute("INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) VALUES(1,'Display name',?,'TTF',0,0,?,1,1,1)",params![storage::relative(&digest,"ttf")?,sample.len()])?;
        lib.db.execute(
            "INSERT INTO managed VALUES(1,?,'ttf','font/ttf','original only')",
            [&digest],
        )?;
        let state = State::default();
        state.session.store(101, SeqCst);
        *state.active.lock().unwrap() = Some(lib);
        assert!(read_face(&state, 100, 1, &|| Ok(())).is_err());
        assert!(read_face(&state, 101, 1, &|| anyhow::bail!("stopped")).is_err());
        let record = read_face(&state, 101, 1, &|| Ok(()))?;
        assert!(record.contains("Roboto"));
        let src = source(&state, 101, 1)?;
        assert_eq!(verified(&src)?, sample);
        assert!(handoff(&state, 101, 1, src).is_err());
        assert_eq!(std::fs::read(&dest)?, sample);
        std::fs::write(&dest, b"broken")?;
        assert!(verified(&source(&state, 101, 1)?).is_err());
        Ok(())
    }
}
