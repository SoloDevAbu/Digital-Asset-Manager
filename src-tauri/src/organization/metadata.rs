//! One patch per gesture. Sparse properties share the existing edit history
//! and discovery queue. The writer never opens a managed original.
use super::*;
use rusqlite::params;

pub(crate) fn read(db: &Connection, ids: &[i64]) -> Result<Value> {
    ensure!(ids.len() <= 1_000_000, "Selection too large");
    let fields=db.prepare_cached("SELECT id,name,kind,options,hidden FROM fields ORDER BY rank,id")?.query_map([],|row|Ok(json!({
 "id":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,"kind":row.get::<_,String>(2)?,
 "options":serde_json::from_str::<Value>(&row.get::<_,String>(3)?).unwrap_or_default(),"hidden":row.get::<_,bool>(4)?
 })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut values = json!({});
    if !ids.is_empty() {
        let data = serde_json::to_string(ids)?;
        let (description,source):(Option<String>,Option<String>)=db.prepare_cached("
 WITH selected AS (SELECT coalesce(description,'') d,coalesce(source,'') s FROM json_each(?) j LEFT JOIN metadata m ON m.asset=j.value)
 SELECT CASE WHEN min(d)=max(d) THEN min(d) END,CASE WHEN min(s)=max(s) THEN min(s) END FROM selected")?.query_row([&data],|row|Ok((row.get(0)?,row.get(1)?)))?;
        values["description"] = json!(description);
        values["source"] = json!(source);
        let mut stmt=db.prepare_cached("SELECT p.key,CASE WHEN count(*)=?1 AND min(p.value)=max(p.value) THEN min(p.value) END
 FROM json_each(?2) j CROSS JOIN properties p ON p.asset=j.value WHERE ?1=1 OR p.key!='notes' GROUP BY p.key")?;
        let mut rows = stmt.query(params![ids.len(), data])?;
        while let Some(row) = rows.next()? {
            values[row.get::<_, String>(0)?] = json!(row.get::<_, Option<String>>(1)?);
        }
        if ids.len() == 1 {
            let (name,original):(String,String)=db.prepare_cached("SELECT a.name,coalesce(o.filename,a.name) FROM assets a LEFT JOIN original_names o ON o.asset=a.id WHERE a.id=?")?.query_row([ids[0]],|row|Ok((row.get(0)?,row.get(1)?)))?;
            values["name"] = json!(name);
            values["original"] = json!(original);
        }
    }
    Ok(json!({"fields":fields,"values":values}))
}
#[derive(Deserialize)]
struct Field {
    kind: String,
    options: Vec<String>,
    hidden: bool,
}
impl Field {
    fn choices(&self) -> bool {
        matches!(self.kind.as_str(), "single" | "multi")
    }
    fn validate(&self, db: &Connection, v: &str) -> Result<()> {
        if v.is_empty() {
            return Ok(());
        }
        match self.kind.as_str() {
            "text" => ensure!(
                v.len() <= 512 && !v.contains(['\n', '\r']),
                "Use a single line up to 512 bytes"
            ),
            "multiline" => {}
            "url" => {
                ensure!(
                    v.len() <= 2048
                        && !v.chars().any(char::is_whitespace)
                        && tauri::Url::parse(v).is_ok_and(|u| matches!(
                            u.scheme(),
                            "http" | "https"
                        ) && u.has_host()
                            && u.username().is_empty()
                            && u.password().is_none()),
                    "Use an HTTP or HTTPS URL without credentials"
                );
            }
            "number" => ensure!(
                v.parse::<f64>().is_ok_and(f64::is_finite),
                "Enter a finite number"
            ),
            "date" => ensure!(
                v.len() == 10
                    && db.query_row("SELECT date(?1,'+0 days') IS ?1", [v], |row| row
                        .get::<_, bool>(0))?,
                "Enter a valid YYYY-MM-DD date"
            ),
            "checkbox" => ensure!(matches!(v, "true" | "false"), "Choose yes or no"),
            "single" | "multi" => ensure!(
                (self.kind == "multi" || !v.contains('\n'))
                    && v.split('\n')
                        .all(|item| self.options.iter().any(|s| s == item)),
                "Choose from the configured options"
            ),
            _ => anyhow::bail!("Unsupported field type"),
        }
        Ok(())
    }
}
pub(super) fn definition(db: &Connection, r: &Request) -> Result<()> {
    let id = r.id;
    if id != 0 {
        ensure!(
            db.prepare("SELECT 1 FROM fields WHERE id=?")?
                .exists([id])?,
            "Field no longer exists"
        );
    }
    if r.remove {
        ensure!(
            id > 0 && r.data == "delete",
            "Confirm deletion of this field and its values"
        );
        db.execute(
            "DELETE FROM edits WHERE kind=?",
            [format!("property:c{id}")],
        )?;
        db.execute(
            "UPDATE fields SET rank=rank-1 WHERE rank>(SELECT rank FROM fields WHERE id=?)",
            [id],
        )?;
        db.execute("DELETE FROM fields WHERE id=?", [id])?;
        return Ok(());
    }
    if r.value != 0 {
        ensure!(id > 0 && matches!(r.value, -1 | 1), "Invalid move");
        let rank: i64 =
            db.query_row("SELECT rank FROM fields WHERE id=?", [id], |row| row.get(0))?;
        db.execute("UPDATE fields SET rank=CASE WHEN id=?1 THEN ?2 ELSE ?3 END WHERE rank IN (?2,?3) AND EXISTS(SELECT 1 FROM fields WHERE rank=?2)",params![id,rank+r.value,rank])?;
        return Ok(());
    }
    let name = named(&r.name)?;
    let f: Field = serde_json::from_value(r.data.clone())?;
    ensure!(
        matches!(
            f.kind.as_str(),
            "text" | "multiline" | "number" | "date" | "checkbox" | "single" | "multi" | "url"
        ),
        "Unknown type"
    );
    ensure!(
        f.choices() != f.options.is_empty()
            && f.options.len() <= 64
            && f.options
                .iter()
                .enumerate()
                .all(|(i, s)| !s.trim().is_empty()
                    && s.len() <= 128
                    && !s.contains(['\n', '\r', '\0'])
                    && !f.options[..i].contains(s)),
        "Enter up to 64 unique options, one per line"
    );
    let options = serde_json::to_string(&f.options)?;
    if id == 0 {
        ensure!(
            db.query_row("SELECT count(*)<64 FROM fields", [], |r| r
                .get::<_, bool>(0))?,
            "This library already has 64 custom fields"
        );
        db.execute("INSERT INTO fields(name,kind,options,hidden,rank) VALUES(?,?,?,?,(SELECT count(*) FROM fields))",params![name,f.kind,options,f.hidden])?;
    } else {
        let (kind, old): (String, String) =
            db.query_row("SELECT kind,options FROM fields WHERE id=?", [id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?;
        let compatible = kind == f.kind
            || matches!(
                (kind.as_str(), f.kind.as_str()),
                ("text", "multiline") | ("single", "multi")
            );
        let keeps = serde_json::from_str::<Vec<String>>(&old)?
            .iter()
            .all(|s| f.options.contains(s));
        if !compatible || !keeps {
            ensure!(!db.prepare("SELECT 1 FROM properties WHERE field=?1 UNION ALL SELECT 1 FROM edits WHERE kind='property:c'||?1 LIMIT 1")?.exists([id])?,"Existing values or undo history require this type and its options. Create a new field instead.");
        }
        db.execute(
            "UPDATE fields SET name=?,kind=?,options=?,hidden=? WHERE id=?",
            params![name, f.kind, options, f.hidden, id],
        )?;
    }
    Ok(())
}
fn notes(db: &Connection, id: i64, r: &Request) -> Result<String> {
    let raw: String = db.query_row(
        "SELECT coalesce((SELECT value FROM properties WHERE asset=? AND key='notes'),'[]')",
        [id],
        |row| row.get(0),
    )?;
    let mut list: Vec<Value> = serde_json::from_str(&raw)?;
    let now: i64 = db.query_row("SELECT unixepoch()", [], |row| row.get(0))?;
    let i = usize::try_from(r.id)?;
    if r.id != 0 {
        ensure!(
            i <= list.len() && list[i - 1] == r.data["before"],
            "Note changed. Reopen it to edit."
        );
    }
    if r.remove {
        ensure!(i > 0, "Choose a note");
        list.remove(i - 1);
    } else {
        ensure!(
            !r.description.trim().is_empty() && r.description.len() <= 8192,
            "Enter note text up to 8 KiB"
        );
        let mark = &r.data["mark"];
        let positive = |key: &str| {
            mark[key]
                .as_f64()
                .filter(|v| *v >= 0.)
                .context("Invalid position")
        };
        match mark["type"].as_str() {
            None if mark.is_null() => {}
            Some("point" | "rectangle") => {
                let (x, y) = (positive("x")?, positive("y")?);
                ensure!(x <= 1. && y <= 1., "Place the marker on the image");
                if mark["type"] == "rectangle" {
                    let (w, h) = (positive("w")?, positive("h")?);
                    ensure!(
                        w > 0. && h > 0. && x + w <= 1. && y + h <= 1.,
                        "Keep the rectangle on the image"
                    );
                }
            }
            Some("time") => ensure!(positive("seconds")? < 1e9, "Invalid time"),
            Some("page") => ensure!(
                mark["page"]
                    .as_u64()
                    .is_some_and(|n| (1..=1000000).contains(&n)),
                "Choose a valid page number"
            ),
            _ => anyhow::bail!("Invalid annotation"),
        }
        ensure!(mark.to_string().len() < 256, "Oversized annotation");
        let mut note = json!({"text":r.description,"created":now,"modified":now,"mark":mark});
        if i == 0 {
            list.push(note)
        } else {
            note["created"] = list[i - 1]["created"].clone();
            list[i - 1] = note;
        }
    }
    if list.is_empty() {
        return Ok(String::new());
    }
    let out = serde_json::to_string(&list)?;
    ensure!(
        list.len() <= 128 && out.len() <= 128 << 10,
        "Note limit reached"
    );
    Ok(out)
}
pub(super) fn change(
    db: &Connection,
    r: &Request,
    ids: &[i64],
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    ensure!(
        !ids.is_empty() && ids.len() <= 1_000_000,
        "Select assets first"
    );
    let key = r.name.as_str();
    let mut value = r.description.clone();
    ensure!(
        value.len() <= 16384 && !value.contains('\0'),
        "Enter at most 16 KiB of text"
    );
    let mut field = 0;
    let prior = match key {
        "name" => {
            ensure!(ids.len() == 1, "Rename one asset at a time");
            value = named(&value)?;
            "a.name"
        }
        "description" => "(SELECT description FROM metadata WHERE asset=a.id)",
        "source" => {
            Field {
                kind: "url".into(),
                options: vec![],
                hidden: false,
            }
            .validate(db, &value)?;
            "(SELECT source FROM metadata WHERE asset=a.id)"
        }
        _ => {
            match key {
                "notes" => {
                    if r.mode.is_empty() {
                        ensure!(ids.len() == 1, "Choose one asset to annotate");
                        value = notes(db, ids[0], r)?;
                    } else if r.mode == "clear" {
                        value.clear()
                    } else {
                        ensure!(
                            matches!(r.mode.as_str(), "append" | "replace")
                                && !value.trim().is_empty()
                                && value.len() <= 8192,
                            "Enter note text up to 8 KiB"
                        );
                        let now: i64 = db.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
                        value = json!([{"text":value,"mark":null,"created":now,"modified":now}])
                            .to_string();
                    }
                }
                "author" | "copyright" | "license" | "attribution" | "restrictions" | "project" => {
                }
                "licenseUrl" => Field {
                    kind: "url".into(),
                    options: vec![],
                    hidden: false,
                }
                .validate(db, &value)?,
                _ => {
                    field = key
                        .strip_prefix('c')
                        .context("Unknown property")?
                        .parse::<i64>()?;
                    ensure!(key == format!("c{field}"), "Invalid field");
                    let (kind, options): (String, String) = db
                        .query_row(
                            "SELECT kind,options FROM fields WHERE id=?",
                            [field],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .context("Field no longer exists")?;
                    Field {
                        kind,
                        options: serde_json::from_str(&options)?,
                        hidden: false,
                    }
                    .validate(db, &value)?;
                }
            }
            "(SELECT value FROM properties WHERE asset=a.id AND key=?4)"
        }
    };
    ensure!(
        value.len().saturating_mul(ids.len()) <= 128 << 20,
        "Apply this text to fewer assets at once"
    );
    let edit = edits::begin(db, &format!("property:{key}"))?;
    let after = if r.mode == "append" {
        if key == "notes" {
            format!("json_insert(coalesce({prior},'[]'),'$[#]',json_extract(?3,'$[0]'))")
        } else {
            ensure!(
                matches!(
                    key,
                    "description"
                        | "author"
                        | "license"
                        | "copyright"
                        | "attribution"
                        | "restrictions"
                        | "project"
                ) && !value.is_empty(),
                "Use replace for this field"
            );
            format!("coalesce(nullif({prior},'')||char(10),'')||?3")
        }
    } else {
        "nullif(?3,'')".into()
    };
    let sql=format!("INSERT INTO deltas SELECT ?1,a.id,?2,{prior},{after} FROM json_each(?5) j CROSS JOIN assets a ON a.id=j.value WHERE coalesce({prior},'')<>coalesce({after},'')");
    let data = serde_json::to_string(ids)?;
    let valid: usize = db.query_row(
        "SELECT count(*) FROM json_each(?) j CROSS JOIN assets a ON a.id=j.value WHERE a.trashed=0",
        [&data],
        |row| row.get(0),
    )?;
    ensure!(valid == ids.len(), "Selection contains removed assets");
    let n = db.execute(&sql, params![edit, field, value, key, data])?;
    if r.mode == "append" {
        let bad = if key == "notes" {
            "length(cast(updated AS blob))>131072 OR json_array_length(updated)>128"
        } else {
            "length(cast(updated AS blob))>16384"
        };
        ensure!(
            !db.prepare(&format!("SELECT 1 FROM deltas WHERE edit=? AND ({bad})"))?
                .exists([edit])?,
            "Append exceeds field limit"
        );
    }
    if n == 0 {
        db.execute("DELETE FROM edits WHERE id=?", [edit])?;
        return Ok(());
    }
    db.execute("UPDATE edits SET n=? WHERE id=?", params![n, edit])?;
    apply(db, edit, key, false, n, check)
}

pub(super) fn apply(
    db: &Connection,
    edit: i64,
    key: &str,
    undo: bool,
    n: usize,
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS patch(id INTEGER PRIMARY KEY,field INTEGER,v TEXT); DELETE FROM patch;")?;
    let col = if undo { "prior" } else { "updated" };
    let mut cursor = i64::MIN;
    let mut done = 0;
    // Fewer FTS segment flushes for large renames. Keep potentially
    // large multiline metadata on the smaller chunk size.
    let limit = if key == "name" { 8192 } else { 2048 };
    let mut fill=db.prepare(&format!("INSERT INTO patch SELECT target,nullif(field,0),{col} FROM deltas WHERE edit=? AND target>? ORDER BY target LIMIT ?"))?;
    while done < n {
        let count = fill.execute(params![edit, cursor, limit])?;
        ensure!(count > 0, "Incomplete metadata change");
        cursor = db.query_row("SELECT max(id) FROM patch", [], |r| r.get(0))?;
        match key{
 "name"=>db.execute_batch("INSERT OR IGNORE INTO original_names SELECT a.id,a.name FROM patch b CROSS JOIN assets a ON a.id=b.id;
 INSERT OR IGNORE INTO preferences VALUES('dynamic','1');
 UPDATE assets SET name=(SELECT v FROM patch WHERE id=assets.id) WHERE id IN (SELECT id FROM patch);
 DELETE FROM name_parts WHERE rowid IN (SELECT id FROM patch);
 INSERT INTO name_parts(rowid,name) SELECT id,v FROM patch;
 UPDATE search SET name=(SELECT v FROM patch WHERE id=search.asset) WHERE rowid IN (SELECT p.pos+1 FROM patch b CROSS JOIN positions p ON p.asset=b.id AND p.ordering='added');
 UPDATE archived SET name=(SELECT v FROM patch WHERE id=archived.asset) WHERE rowid IN (SELECT id FROM patch);")?,
 "source"|"description"=>db.execute_batch(&format!("INSERT INTO metadata(asset,{key}) SELECT id,v FROM patch WHERE true ON CONFLICT(asset) DO UPDATE SET {key}=excluded.{key};"))?,
 _=>{
 db.execute("DELETE FROM properties WHERE key=? AND asset IN (SELECT id FROM patch WHERE v IS NULL)",[key])?;
 db.execute("INSERT INTO properties(asset,key,field,value,searchable) SELECT id,?1,field,v,CASE WHEN ?1='notes' THEN (SELECT group_concat(json_extract(value,'$.text'),' ') FROM json_each(v)) ELSE v END FROM patch WHERE v IS NOT NULL ON CONFLICT(asset,key) DO UPDATE SET value=excluded.value,searchable=excluded.searchable",[key])?;
 }
 }
        db.execute("DELETE FROM patch", [])?;
        done += count;
        check(10 + done * 85 / n)?;
    }
    Ok(())
}
