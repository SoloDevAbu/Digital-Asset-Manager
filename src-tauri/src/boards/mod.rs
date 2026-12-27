//! Local board transactions. Reference columns are authoritative even after a
//! permanent deletion. No edit touches the catalog's selection revision.
pub mod files;
use crate::{job, library::Library, organization::Request, Reply, Shared};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::sync::atomic::Ordering::SeqCst;

#[tauri::command]
pub fn board_pending(state: tauri::State<'_, Shared>, session: u64, dirty: bool) -> Reply<()> {
    state
        .with(session, |_| {
            state.board_dirty.store(dirty, SeqCst);
            Ok(())
        })
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn board_command(
    state: tauri::State<'_, Shared>,
    session: u64,
    request: Request,
) -> Reply<Value> {
    job(&state, move |s| s.with(session, |l| command(l, request))).await
}
fn name(n: &str) -> Result<&str> {
    let n = n.trim();
    ensure!(
        !n.is_empty() && n.len() <= 256,
        "Use a board name up to 256 bytes"
    );
    Ok(n)
}
fn hex(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate(item: &Value) -> Result<()> {
    let uid = item["uid"].as_str().context("Missing object ID")?;
    ensure!(
        !uid.is_empty() && uid.len() <= 80 && item.to_string().len() <= 16384,
        "Invalid board object size"
    );
    ensure!(
        matches!(
            item["kind"].as_str(),
            Some(
                "asset"
                    | "text"
                    | "note"
                    | "rect"
                    | "ellipse"
                    | "line"
                    | "arrow"
                    | "palette"
                    | "frame"
            )
        ),
        "Unknown element"
    );
    for field in ["x", "y", "w", "h", "angle"] {
        let n = item[field].as_f64().context("Invalid geometry")?;
        ensure!(
            n.abs() <= 1e8 && (!matches!(field, "w" | "h") || (1.0..=1e6).contains(&n)),
            "Object outside canvas limits"
        );
    }
    ensure!(item["layer"].as_i64().is_some(), "Invalid layer");
    Ok(())
}
fn patch(db: &Connection, id: i64, data: &Value) -> Result<()> {
    let changes = data["changes"].as_array().context("Missing changes")?;
    ensure!(changes.len() <= 40000, "Too many changes");
    let mut del = db.prepare("DELETE FROM board_items WHERE board=? AND uid=?")?;
    let mut set=db.prepare("INSERT INTO board_items(board,uid,layer,payload,asset,font) VALUES(?,?,?,?,?,?)
 ON CONFLICT(board,uid) DO UPDATE SET layer=excluded.layer,payload=excluded.payload,asset=excluded.asset,font=excluded.font")?;
    for change in changes
        .iter()
        .filter(|v| v.is_string())
        .chain(changes.iter().filter(|v| !v.is_string()))
    {
        if let Some(key) = change.as_str() {
            del.execute(params![id, key])?;
            continue;
        }
        validate(change)?;
        let mut obj = change.clone();
        let map = obj.as_object_mut().context("Invalid object")?;
        for key in ["asset", "font", "source", "typeface", "uid", "layer"] {
            map.remove(key);
        }
        if change["font"].is_i64() {
            map.insert("family".into(), "missing".into());
        }
        set.execute(params![
            id,
            change["uid"].as_str(),
            change["layer"].as_i64(),
            obj.to_string(),
            change["asset"].as_i64(),
            change["font"].as_i64()
        ])?;
    }
    Ok(())
}
pub(super) fn assets(db: &Connection, ids: &[i64]) -> Result<Value> {
    ensure!(ids.len() <= 20000, "Select at most 20,000 items");
    let mut stmt=db.prepare("SELECT a.id,a.name,a.format,a.width,a.height,a.bytes,a.added,a.modified,a.preview,a.trashed FROM json_each(?) j CROSS JOIN assets a ON a.id=j.value")?;
    let list=stmt.query_map([serde_json::to_string(ids)?],|r| Ok(json!({
 "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"format":r.get::<_,String>(2)?,
 "width":r.get::<_,i64>(3)?,"height":r.get::<_,i64>(4)?,"bytes":r.get::<_,i64>(5)?,
 "added":r.get::<_,i64>(6)?,"modified":r.get::<_,i64>(7)?,"preview":r.get::<_,Option<i64>>(8)?,
 "trashed":r.get::<_,bool>(9)?,"favorite":false
 })))?.collect::<rusqlite::Result<Vec<Value>>>()?;
    Ok(Value::Array(list))
}
fn open(db: &Connection, id: i64) -> Result<Value> {
    let mut info=db.query_row("SELECT name,revision,background,viewport,cover FROM boards WHERE id=?",[id],|r|Ok(json!({
 "id":id,"name":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"background":r.get::<_,String>(2)?,
 "view":r.get::<_,String>(3)?,"cover":r.get::<_,Option<i64>>(4)?
 })))?;
    let mut stmt = db.prepare(
        "SELECT uid,layer,payload,asset,font FROM board_items WHERE board=? ORDER BY layer,uid",
    )?;
    let mut rows = stmt.query([id])?;
    let mut objects = vec![];
    let mut refs = std::collections::BTreeSet::new();
    while let Some(row) = rows.next()? {
        let mut obj: Value = serde_json::from_str(&row.get::<_, String>(2)?)?;
        let map = obj.as_object_mut().context("Corrupt object")?;
        map.insert("uid".into(), row.get::<_, String>(0)?.into());
        map.insert("layer".into(), row.get::<_, i64>(1)?.into());
        for (i, key) in [(3, "asset"), (4, "font")] {
            if let Some(a) = row.get::<_, Option<i64>>(i)? {
                if key == "font" {
                    map.remove("family");
                }
                map.insert(key.into(), a.into());
                refs.insert(a);
            }
        }
        validate(&obj)?;
        objects.push(obj);
    }
    info["objects"] = Value::Array(objects);
    info["assets"] = assets(db, &refs.into_iter().collect::<Vec<_>>())?;
    db.execute("UPDATE boards SET opened=unixepoch() WHERE id=?", [id])?;
    Ok(info)
}
fn command(lib: &mut Library, mut req: Request) -> Result<Value> {
    let id = req.id;
    if req.action == "selection" {
        let (ids, rev) = req.resolve(lib)?;
        if let Some(rev) = rev {
            ensure!(
                rev == lib
                    .db
                    .query_row("SELECT revision FROM sequence", [], |r| r.get::<_, i64>(0))?,
                "Selection changed"
            );
        }
        return assets(&lib.db, &ids);
    }
    let db = &mut lib.db;
    if req.action == "list" {
        let order = match req.mode.as_str() {
            "name" => "b.name COLLATE NOCASE",
            "recent" => "b.opened DESC",
            _ => "b.modified DESC",
        };
        let mut stmt=db.prepare(&format!("SELECT b.id,b.name,b.favorite,b.modified,b.background,b.thumbnail,a.preview,b.items FROM boards b LEFT JOIN assets a ON a.id=b.cover AND a.trashed=0 WHERE instr(lower(b.name),lower(?))>0 AND b.favorite>=? ORDER BY {order},b.id DESC LIMIT 48 OFFSET ?"))?;
        let list=stmt.query_map(params![req.search,req.value,req.start],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"favorite":r.get::<_,bool>(2)?,"modified":r.get::<_,i64>(3)?,"background":r.get::<_,String>(4)?,"thumbnail":r.get::<_,String>(5)?,"preview":r.get::<_,Option<i64>>(6)?,"count":r.get::<_,i64>(7)?})))?.collect::<rusqlite::Result<Vec<Value>>>()?;
        return Ok(Value::Array(list));
    }
    if req.action == "open" {
        return open(db, id);
    }
    let tx = db.transaction()?;
    let mut result = Value::Null;
    match req.action.as_str() {
        "create" => {
            tx.execute(
                "INSERT INTO boards(name,modified,opened) VALUES(?,unixepoch(),unixepoch())",
                [name(&req.name)?],
            )?;
            result = json!(tx.last_insert_rowid());
        }
        "duplicate" => {
            ensure!(tx.execute("INSERT INTO boards(name,modified,opened,background,viewport,thumbnail,cover) SELECT ?,unixepoch(),unixepoch(),background,viewport,thumbnail,cover FROM boards WHERE id=?",params![name(&req.name)?,id])?==1,"Board missing");
            let new = tx.last_insert_rowid();
            tx.execute("INSERT INTO board_items SELECT ?,uid,layer,payload,asset,font FROM board_items WHERE board=?",params![new,id])?;
            result = json!(new);
        }
        "remove" => {
            tx.execute("DELETE FROM boards WHERE id=?", [id])?;
        }
        "rename" => {
            tx.execute(
                "UPDATE boards SET name=?,modified=unixepoch() WHERE id=?",
                params![name(&req.name)?, id],
            )?;
        }
        "favorite" => {
            tx.execute("UPDATE boards SET favorite=1-favorite WHERE id=?", [id])?;
        }
        "save" => {
            let expected = req.expected.context("Missing version")?;
            let view = req.data["view"].to_string();
            let thumb = req.data["thumbnail"].as_str();
            ensure!(
                view.len() < 1024
                    && hex(&req.color)
                    && thumb.is_none_or(|s| s.is_empty()
                        || s.len() < 96000 && s.starts_with("data:image/jpeg;base64,")),
                "Invalid board settings"
            );
            ensure!(tx.execute("UPDATE boards SET revision=revision+1,viewport=?,background=?,cover=?,thumbnail=coalesce(?,thumbnail),modified=CASE WHEN ? THEN unixepoch() ELSE modified END WHERE id=? AND revision=?",params![view,req.color,req.cover,thumb,req.data["content"]==true,id,expected])?==1,"Board changed. Reopen before editing.");
            patch(&tx, id, &req.data)?;
            result = json!(expected + 1);
        }
        _ => bail!("Unknown board command"),
    }
    tx.commit()?;
    Ok(result)
}
#[cfg(test)]
mod tests;
