use super::*;
use rusqlite::params;

fn style(color: &str) -> Result<&str> {
    ensure!(
        color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|c| c.is_ascii_hexdigit()),
        "Choose a hex color"
    );
    Ok(color)
}
fn snapshot(db: &Connection, t: &str, id: i64) -> Result<String> {
    let extra = if t == "folders" {
        "color,icon"
    } else {
        "description,cover"
    };
    Ok(db.query_row(
        &format!("SELECT json_array(name,parent,rank,{extra}) FROM {t} WHERE id=?"),
        [id],
        |r| r.get(0),
    )?)
}
pub(super) fn replay(db: &Connection, edit: i64, t: &str, undo: bool) -> Result<()> {
    let (id, before, after): (i64, String, String) = db.query_row(
        "SELECT target,prior,updated FROM deltas WHERE edit=?",
        [edit],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let (expected, desired) = if undo {
        (after, before)
    } else {
        (before, after)
    };
    ensure!(
        snapshot(db, t, id)? == expected,
        "This item changed since the edit"
    );
    let (a, b) = if t == "folders" {
        ("color", "icon")
    } else {
        ("description", "cover")
    };
    db.execute(&format!("UPDATE {t} SET name=json_extract(?1,'$[0]'),parent=json_extract(?1,'$[1]'),rank=json_extract(?1,'$[2]'),{a}=json_extract(?1,'$[3]'),{b}=json_extract(?1,'$[4]') WHERE id=?2"),params![desired,id])?;
    Ok(())
}

fn tree(db: &Connection, r: &Request, t: &str) -> Result<()> {
    let id = r.id;
    if r.action == "expandAll" {
        db.execute(
            &format!("UPDATE {t} SET expanded=?1 WHERE expanded!=?1"),
            [r.value != 0],
        )?;
        return Ok(());
    }
    if let Some(parent) = r.parent {
        exists(db, &r.kind, parent)?;
    }
    if matches!(r.action.as_str(), "create" | "move") {
        let (cycle,depth):(bool,i64)=db.query_row(&format!("WITH RECURSIVE ancestors(id,parent) AS (SELECT id,parent FROM {t} WHERE id=?1 UNION SELECT f.id,f.parent FROM {t} f JOIN ancestors a ON a.parent=f.id)
    SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=?2), count(*) FROM ancestors"),params![r.parent,id],|row|Ok((row.get(0)?,row.get(1)?)))?;
        ensure!(!cycle, "An item cannot contain itself or its ancestor");
        let height: i64 = if r.action == "create" {
            1
        } else {
            db.query_row(&format!("WITH RECURSIVE sub(id,d) AS (SELECT id,1 FROM {t} WHERE id=? UNION ALL SELECT t.id,d+1 FROM {t} t JOIN sub ON t.parent=sub.id WHERE d<129) SELECT max(d) FROM sub"),[id],|row|row.get(0))?
        };
        ensure!(depth + height <= 128, "Hierarchy depth limit reached");
    }
    if r.action == "create" {
        db.execute(&format!("INSERT INTO {t}(name,parent,rank) SELECT ?1,?2,coalesce(max(rank),0)+1024 FROM {t} WHERE parent IS ?2"),params![named(&r.name)?,r.parent])?;
        let created = db.last_insert_rowid();
        if t == "folders" && !r.icon.is_empty() {
            ensure!(
                matches!(
                    r.icon.as_str(),
                    "folder" | "camera" | "heart" | "briefcase" | "star" | "image"
                ),
                "Choose an icon"
            );
            db.execute(
                "UPDATE folders SET color=?,icon=? WHERE id=?",
                params![style(&r.color)?, r.icon, created],
            )?;
        } else if t == "collections" {
            ensure!(r.description.len() <= 4096, "Description too long");
            db.execute(
                "UPDATE collections SET description=?,cover=? WHERE id=?",
                params![r.description, r.cover, created],
            )?;
        }
        db.execute(&format!("UPDATE {t} SET expanded=1 WHERE id=?"), [r.parent])?;
        db.execute("DELETE FROM edits WHERE applied=0", [])?;
        return Ok(());
    }
    exists(db, &r.kind, id)?;
    let old = snapshot(db, t, id)?;
    match r.action.as_str() {
        "expand" => {
            db.execute(
                &format!("UPDATE {t} SET expanded=? WHERE id=?"),
                params![r.value != 0, id],
            )?;
            return Ok(());
        }
        "nested" if t == "folders" => {
            db.execute(
                "UPDATE folders SET nested=? WHERE id=?",
                params![r.value != 0, id],
            )?;
            return Ok(());
        }
        "rename" => {
            db.execute(
                &format!("UPDATE {t} SET name=? WHERE id=?"),
                params![named(&r.name)?, id],
            )?;
        }
        "style" if t == "folders" => {
            ensure!(
                matches!(
                    r.icon.as_str(),
                    "folder" | "camera" | "heart" | "briefcase" | "star" | "image"
                ),
                "Choose an icon"
            );
            db.execute(
                "UPDATE folders SET name=?,color=?,icon=? WHERE id=?",
                params![named(&r.name)?, style(&r.color)?, r.icon, id],
            )?;
        }
        "style" => {
            ensure!(r.description.len() <= 4096, "Description too long");
            db.execute(
                "UPDATE collections SET name=?,description=?,cover=? WHERE id=?",
                params![named(&r.name)?, r.description, r.cover, id],
            )?;
        }
        "move" => {
            let rank: f64 = if let Some(next) = r.before {
                ensure!(id != next, "Choose a different destination");
                let high: f64 = db.query_row(
                    &format!("SELECT rank FROM {t} WHERE id=? AND parent IS ?"),
                    params![next, r.parent],
                    |row| row.get(0),
                )?;
                let low: f64 = db.query_row(
                    &format!("SELECT coalesce(max(rank),0) FROM {t} WHERE parent IS ? AND rank<?"),
                    params![r.parent, high],
                    |row| row.get(0),
                )?;
                ensure!(
                    high - low > 0.000000001,
                    "Move the next sibling to the end first"
                );
                (high + low) / 2.
            } else {
                db.query_row(
                    &format!("SELECT coalesce(max(rank),0)+1024 FROM {t} WHERE parent IS ?"),
                    [r.parent],
                    |row| row.get(0),
                )?
            };
            db.execute(
                &format!("UPDATE {t} SET parent=?,rank=? WHERE id=?"),
                params![r.parent, rank, id],
            )?;
            db.execute(&format!("UPDATE {t} SET expanded=1 WHERE id=?"), [r.parent])?;
        }
        "delete" => {
            let parent: Option<i64> =
                db.query_row(&format!("SELECT parent FROM {t} WHERE id=?"), [id], |row| {
                    row.get(0)
                })?;
            db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS removed(id INTEGER PRIMARY KEY); DELETE FROM removed;")?;
            if r.remove {
                db.execute(&format!("WITH RECURSIVE subtree(id) AS (SELECT ? UNION SELECT f.id FROM {t} f JOIN subtree ON f.parent=subtree.id) INSERT INTO removed SELECT id FROM subtree"),[id])?;
            } else {
                db.execute("INSERT INTO removed VALUES(?)", [id])?;
                db.execute(
                    &format!("UPDATE {t} SET parent=? WHERE parent=?"),
                    params![parent, id],
                )?;
            }
            if t == "folders" {
                let dest = if r.value == 1 { parent } else { None };
                db.execute(
                    "UPDATE assets SET folder=? WHERE folder IN (SELECT id FROM removed)",
                    [dest],
                )?;
            }
            db.execute(
                &format!("DELETE FROM {t} WHERE id IN (SELECT id FROM removed)"),
                [],
            )?;
            db.execute("DELETE FROM edits", [])?;
            return Ok(());
        }
        _ => anyhow::bail!("Unsupported tree action"),
    }
    let new = snapshot(db, t, id)?;
    if old != new {
        let edit = edits::begin(db, t)?;
        db.execute(
            "INSERT INTO deltas VALUES(?,?,0,?,?)",
            params![edit, id, old, new],
        )?;
        db.execute("UPDATE edits SET n=1 WHERE id=?", [edit])?;
    }
    Ok(())
}

pub(super) fn change(db: &Connection, r: &Request) -> Result<()> {
    let t = table(&r.kind)?;
    if t == "folders" || t == "collections" {
        return tree(db, r, t);
    }
    if t == "labels" {
        ensure!(r.action == "style", "Invalid label change");
        exists(db, "label", r.id)?;
        db.execute(
            "UPDATE labels SET name=?,color=? WHERE id=?",
            params![named(&r.name)?, style(&r.color)?, r.id],
        )?;
        return Ok(());
    }
    ensure!(r.category.len() <= 120, "Use a shorter tag group");
    let group = library::clean_name(&r.category);
    if r.action == "create" {
        let name = named(&r.name)?;
        db.execute(
            "INSERT INTO tags(name,normalized,category,color) VALUES(?,?,?,?)",
            params![name, name.to_lowercase(), group, style(&r.color)?],
        )
        .context("Tag already exists or is invalid")?;
        return Ok(());
    }
    let selected = if r.targets.is_empty() {
        vec![r.id]
    } else {
        r.targets.clone()
    };
    ensure!(selected.len() <= 1000, "Select fewer tags");
    let ids = serde_json::to_string(&selected)?;
    let valid: usize = db.query_row(
        "SELECT count(*) FROM tags WHERE id IN (SELECT value FROM json_each(?))",
        [&ids],
        |r| r.get(0),
    )?;
    ensure!(valid == selected.len(), "Tags have changed");
    match r.action.as_str() {
        "group" => {
            db.execute(
                "UPDATE tags SET category=? WHERE id IN (SELECT value FROM json_each(?))",
                params![group, ids],
            )?;
            return Ok(());
        }
        "style" => {
            db.execute(
                "UPDATE tags SET category=?,color=? WHERE id IN (SELECT value FROM json_each(?))",
                params![group, style(&r.color)?, ids],
            )?;
            if selected.len() > 1
                || db.query_row("SELECT name FROM tags WHERE id=?", [selected[0]], |row| {
                    row.get::<_, String>(0)
                })? == r.name
            {
                return Ok(());
            }
        }
        "merge" | "delete" => {}
        _ => anyhow::bail!("Unsupported tag action"),
    }
    db.execute("INSERT OR IGNORE INTO affected SELECT asset FROM asset_tags WHERE tag IN (SELECT value FROM json_each(?))",[&ids])?;
    if r.action == "style" {
        let name = named(&r.name)?;
        db.execute(
            "UPDATE tags SET name=?,normalized=? WHERE id=?",
            params![name, name.to_lowercase(), selected[0]],
        )
        .context("This tag already exists. Try merging instead.")?;
    } else {
        if r.action == "merge" {
            ensure!(!selected.contains(&r.value), "Choose a different tag");
            exists(db, "tag", r.value)?;
            db.execute(
                "INSERT OR IGNORE INTO asset_tags SELECT id,? FROM affected",
                [r.value],
            )?;
        }
        db.execute(
            "DELETE FROM tags WHERE id IN (SELECT value FROM json_each(?))",
            [&ids],
        )?;
        db.execute("DELETE FROM edits", [])?;
    }
    library::sync_tags(db)
}
