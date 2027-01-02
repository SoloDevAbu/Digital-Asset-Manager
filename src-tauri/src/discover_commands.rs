use crate::{discovery, job, library, Reply, Shared};
use serde_json::Value;
use std::sync::atomic::Ordering::SeqCst;

#[tauri::command]
pub async fn discover(
    state: tauri::State<'_, Shared>,
    session: u64,
    request: Value,
) -> Reply<Value> {
    let preview = request["action"] == "preview";
    let independent = preview || request["action"] == "counts";
    let generation = if preview {
        state.preview.clone()
    } else {
        state.counts.clone()
    };
    let token = if independent {
        generation.fetch_add(1, SeqCst) + 1
    } else {
        0
    };
    job(&state, move |s| {
        if independent {
            let root = s.with(session, |lib| Ok(lib.root.clone()))?;
            let mut db = library::writer(&root)?;
            db.progress_handler(1000, Some(move || generation.load(SeqCst) != token))?;
            let tx = db.transaction()?;
            let result = discovery::dispatch(&tx, request)?;
            return s.with(session, |_| Ok(result));
        }
        s.with(session, |lib| {
            let rebuild = request["action"] == "rebuild";
            let tx = lib.db.transaction()?;
            let result = discovery::dispatch(&tx, request)?;
            tx.commit()?;
            if rebuild {
                lib.view = None;
            }
            Ok(result)
        })
    })
    .await
}
