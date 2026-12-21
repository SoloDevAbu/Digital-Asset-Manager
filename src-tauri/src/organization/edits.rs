use super::*;
use rusqlite::params;

pub(super) fn begin(db: &Connection, kind: &str) -> Result<i64> {
    db.execute("DELETE FROM edits WHERE applied=0", [])?;
    db.execute("INSERT INTO edits(kind) VALUES(?)", [kind])?;
    Ok(db.last_insert_rowid())
}

pub(super) fn assign(
    db: &Connection,
    r: &Request,
    ids: &[i64],
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    ensure!(
        !ids.is_empty() && ids.len() <= 1_000_000,
        "Select up to one million assets"
    );
    let edit = begin(db, &r.kind)?;
    let mut keys = vec![r.id];
    let prior = match r.kind.as_str() {
        "favorite" => {
            ensure!((0..=2).contains(&r.value), "Invalid favorite");
            "EXISTS(SELECT 1 FROM favorites WHERE asset=a.id)"
        }
        "rating" => {
            ensure!((0..=5).contains(&r.value), "Invalid rating");
            "coalesce((SELECT stars FROM ratings WHERE asset=a.id),0)"
        }
        "folder" => {
            if r.value != 0 {
                exists(db, "folder", r.value)?
            };
            "coalesce(a.folder,0)"
        }
        "label" => {
            if r.value != 0 {
                exists(db, "label", r.value)?
            };
            "coalesce((SELECT label FROM asset_labels WHERE asset=a.id),0)"
        }
        "collection" | "tag" => {
            if !r.targets.is_empty() {
                keys = r.targets.clone();
            }
            if r.kind == "tag" && !r.name.is_empty() {
                keys.clear();
                for raw in r.name.split([',', '\n']).filter(|s| !s.trim().is_empty()) {
                    let name = named(raw)?;
                    ensure!(keys.len() < 64, "Paste up to 64 tags");
                    let key = name.to_lowercase();
                    if !r.remove {
                        db.execute("INSERT INTO tags(name,normalized) VALUES(?,?) ON CONFLICT(normalized) DO NOTHING",params![name,key])?;
                    }
                    keys.push(db.query_row(
                        "SELECT id FROM tags WHERE normalized=?",
                        [key],
                        |row| row.get(0),
                    )?);
                }
            }
            keys.sort_unstable();
            keys.dedup();
            ensure!(
                !keys.is_empty() && keys.len() <= 64,
                "Select between 1 and 64 destinations"
            );
            for &id in &keys {
                exists(db, &r.kind, id)?;
                if r.kind == "tag" && !r.remove {
                    db.execute("UPDATE tags SET touched=unixepoch() WHERE id=?", [id])?;
                }
            }
            if r.kind == "tag" {
                "EXISTS(SELECT 1 FROM asset_tags WHERE asset=a.id AND tag=?2)"
            } else {
                "EXISTS(SELECT 1 FROM asset_collections WHERE asset=a.id AND collection=?2)"
            }
        }
        _ => anyhow::bail!("Invalid asset change"),
    };
    let value = if matches!(r.kind.as_str(), "tag" | "collection") {
        i64::from(!r.remove)
    } else {
        r.value
    };
    let after = if r.kind == "favorite" && value == 2 {
        "1-old"
    } else {
        "?3"
    };
    let sql=format!("INSERT INTO deltas SELECT ?1,id,?2,old,{after} FROM
 (SELECT a.id,{prior} AS old FROM json_each(?4) j CROSS JOIN assets a ON a.id=j.value WHERE a.trashed=0)
 WHERE old!={after}");
    let mut n = 0;
    let mut insert = db.prepare_cached(&sql)?;
    for (i, batch) in ids.chunks(2048).enumerate() {
        let data = serde_json::to_string(batch)?;
        let valid:usize=db.query_row("SELECT count(*) FROM json_each(?) j CROSS JOIN assets a ON a.id=j.value WHERE a.trashed=0",[&data],|row|row.get(0))?;
        ensure!(valid == batch.len(), "Selection contains removed assets");
        if r.kind == "tag" && r.mode == "replace" {
            ensure!(!r.remove, "Choose replace or remove");
            n+=db.execute("INSERT INTO deltas SELECT ?,asset,tag,1,0 FROM json_each(?) j CROSS JOIN asset_tags t ON t.asset=j.value WHERE tag NOT IN (SELECT value FROM json_each(?))",params![edit,data,serde_json::to_string(&keys)?])?;
        }
        for &key in &keys {
            n += insert.execute(params![edit, key, value, data])?;
            ensure!(n <= 1_000_000, "Apply fewer changes at once");
        }
        check((i + 1) * 25 / ids.len().div_ceil(2048))?;
    }
    if n == 0 {
        db.execute("DELETE FROM edits WHERE id=?", [edit])?;
        return Ok(());
    }
    db.execute("UPDATE edits SET n=? WHERE id=?", params![n, edit])?;
    apply(db, edit, &r.kind, false, n, check)
}

pub(super) fn replay(
    db: &Connection,
    undo: bool,
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    let order = if undo { "DESC" } else { "ASC" };
    let (id, kind, n): (i64, String, usize) = db
        .query_row(
            &format!("SELECT id,kind,n FROM edits WHERE applied=? ORDER BY id {order} LIMIT 1"),
            [undo],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .context("No change to replay")?;
    if let Some(key) = kind.strip_prefix("property:") {
        metadata::apply(db, id, key, undo, n, check)?;
    } else if matches!(kind.as_str(), "folders" | "collections") {
        nodes::replay(db, id, &kind, undo)?;
    } else {
        apply(db, id, &kind, undo, n, check)?;
    }
    db.execute("UPDATE edits SET applied=? WHERE id=?", params![!undo, id])?;
    Ok(())
}

// Stream changes with a composite key cursor, never OFFSET through the log.
// The surrounding transaction also owns the count, position and FTS writes.
fn apply(
    db: &Connection,
    edit: i64,
    kind: &str,
    undo: bool,
    n: usize,
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS batch(id INTEGER,k INTEGER,v INTEGER,PRIMARY KEY(id,k)) WITHOUT ROWID; DELETE FROM batch;")?;
    let column = if undo { "prior" } else { "updated" };
    let sql=format!("INSERT INTO batch SELECT target,field,{column} FROM deltas WHERE edit=? AND (target,field)>(?,?) ORDER BY target,field LIMIT 2048");
    let (mut id, mut field) = (i64::MIN, i64::MIN);
    let mut processed = 0;
    while processed < n {
        let len = db.execute(&sql, params![edit, id, field])?;
        ensure!(len > 0, "Incomplete change record");
        (id, field) = db.query_row(
            "SELECT id,k FROM batch ORDER BY id DESC,k DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        match kind{
    "folder"=>db.execute_batch("UPDATE assets SET folder=nullif(b.v,0) FROM batch b WHERE assets.id=b.id;")?,
    "rating"=>db.execute_batch("DELETE FROM ratings WHERE asset IN (SELECT id FROM batch WHERE v=0);
      INSERT INTO ratings SELECT id,v FROM batch WHERE v>0 ON CONFLICT(asset) DO UPDATE SET stars=excluded.stars;")?,
    "favorite"=>db.execute_batch("DELETE FROM favorites WHERE asset IN (SELECT id FROM batch WHERE v=0);
      INSERT INTO favorites SELECT id FROM batch WHERE v=1;")?,
    "label"=>db.execute_batch("DELETE FROM asset_labels WHERE asset IN (SELECT id FROM batch);
      INSERT INTO asset_labels SELECT id,v FROM batch WHERE v>0;")?,
    "collection"|"tag"=>{
       db.execute_batch(&format!("DELETE FROM asset_{kind}s WHERE (asset,{kind}) IN (SELECT id,k FROM batch WHERE v=0);
          INSERT INTO asset_{kind}s SELECT id,k FROM batch WHERE v=1;"))?;
       if kind=="tag"{
          db.execute("INSERT OR IGNORE INTO affected SELECT id FROM batch",[])?;
          library::sync_tags(db)?;
       }
    }
    _=>anyhow::bail!("Unknown change type")
   }
        db.execute("DELETE FROM batch", [])?;
        processed += len;
        check(25 + processed * 74 / n)?;
    }
    Ok(())
}
