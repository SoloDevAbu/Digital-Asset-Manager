use super::*;
use rusqlite::{params, params_from_iter};

fn list(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<Vec<Value>> {
    let mut stmt = db.prepare_cached(sql)?;
    let results = stmt.query_map(params, |row| row.get::<_, String>(0))?;
    results.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}

pub(super) fn trail(db: &Connection, r: &Request) -> Result<Value> {
    let t = table(&r.kind)?;
    let hierarchy = matches!(r.kind.as_str(), "folder" | "collection");
    let parent = if hierarchy { "parent" } else { "NULL" };
    let extra = match r.kind.as_str() {
        "folder" => ",'nested',nested",
        "collection" => ",'description',description,'cover',cover",
        _ => "",
    };
    let sql=format!("WITH RECURSIVE path(id,p,n,depth) AS (SELECT id,{parent},name,0 FROM {t} WHERE id=? UNION ALL SELECT f.id,{parent},f.name,depth+1 FROM {t} f JOIN path ON f.id=path.p WHERE depth<127)
 SELECT json_object('id',path.id,'name',n{extra}) FROM path JOIN {t} f ON f.id=path.id ORDER BY depth DESC");
    Ok(json!(list(db, &sql, [r.id])?))
}

pub(super) fn browse(db: &Connection, r: &Request) -> Result<Value> {
    ensure!(
        r.start <= 10_000_000 && r.search.len() <= 512,
        "Invalid sidebar range"
    );
    let t = table(&r.kind)?;
    let query = library::clean_name(&r.search);
    let mut args = vec![];
    let mut conditions = vec!["1"];
    let mut cached_count = None;
    let (from, columns, order) = match r.kind.as_str() {
        "tag" => {
            if !query.is_empty() {
                let key = query.to_lowercase();
                args.extend([key.clone(), format!("{key}\u{10ffff}")]);
                conditions.push("normalized>=? AND normalized<?");
            }
            if !r.category.is_empty() {
                conditions.push("category=?");
                args.push(r.category.clone());
            }
            let order = match r.filter.as_str() {
                "frequent" => "uses DESC,normalized",
                "recent" => {
                    conditions.push("touched>0");
                    "touched DESC,normalized"
                }
                "unused" => {
                    conditions
                        .push("uses=0 AND NOT EXISTS(SELECT 1 FROM asset_tags WHERE tag=tags.id)");
                    "normalized"
                }
                _ => "normalized",
            };
            ("tags".into(), "id,name,color,category,uses".into(), order)
        }
        "folder" | "collection" => {
            let extra = if t == "folders" {
                "color,icon,nested"
            } else {
                "description,cover,(SELECT preview FROM assets a WHERE a.id=f.cover AND trashed=0) AS preview"
            };
            let cols=format!("f.id,f.name,f.parent,f.expanded,f.uses,{extra},EXISTS(SELECT 1 FROM {t} c WHERE c.parent=f.id) AS children");
            if !query.is_empty() || r.filter == "flat" {
                conditions.push("name LIKE ? ESCAPE '\\'");
                args.push(format!(
                    "%{}%",
                    query
                        .replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                ));
                (
                    format!("{t} f"),
                    format!("{cols},0 AS depth"),
                    "name COLLATE NOCASE,f.id",
                )
            } else {
                // The connection owns a temporary index of expanded IDs. Counts,
                // colors and names still come from the live tables.
                cached_count = Some(tree_index(db, t)?);
                (
                    format!("nav_{t} v CROSS JOIN {t} f ON f.id=v.key"),
                    format!("{cols},depth"),
                    "v.rowid",
                )
            }
        }
        _ => anyhow::bail!("Invalid sidebar section"),
    };
    let predicate = conditions.join(" AND ");
    let total: i64 = if let Some(n) = cached_count {
        n
    } else {
        db.prepare_cached(&format!("SELECT count(*) FROM {from} WHERE {predicate}"))?
            .query_row(params_from_iter(&args), |row| row.get(0))?
    };
    let limit = if r.filter == "suggest" { 12 } else { 96 };
    let window = if cached_count.is_some() {
        "AND v.rowid>? ORDER BY v.rowid LIMIT 96".to_string()
    } else {
        format!("ORDER BY {order} LIMIT {limit} OFFSET ?")
    };
    let sql = format!("SELECT {columns} FROM {from} WHERE {predicate} {window}");
    args.push(r.start.to_string());
    let mut stmt = db.prepare_cached(&sql)?;
    let names = stmt
        .column_names()
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let mut rows = stmt.query(params_from_iter(args))?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item = json!({"kind":r.kind});
        for (i, name) in names.iter().enumerate() {
            use rusqlite::types::ValueRef::*;
            item[name] = match row.get_ref(i)? {
                Integer(n) => json!(n),
                Text(s) => json!(std::str::from_utf8(s)?),
                _ => Value::Null,
            };
        }
        items.push(item);
    }
    Ok(json!({"total":total,"items":items}))
}

pub(super) fn summary(db: &Connection, ids: &[i64]) -> Result<Value> {
    ensure!(!ids.is_empty(), "Select some assets first");
    let tx = db.unchecked_transaction()?;
    let value = membership(&tx, ids)?;
    tx.commit()?;
    Ok(value)
}

pub(crate) fn membership(tx: &Connection, ids: &[i64]) -> Result<Value> {
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS chosen(id INTEGER PRIMARY KEY); DELETE FROM chosen;",
    )?;
    for chunk in ids.chunks(2048) {
        tx.execute(
            "INSERT INTO chosen SELECT value FROM json_each(?)",
            [serde_json::to_string(chunk)?],
        )?;
    }
    let mut result:Value=serde_json::from_str(&tx.query_row(
 "SELECT json_object('count',count(*),'bytes',sum(a.bytes),'favorites',count(f.asset),
 'stars',CASE WHEN min(coalesce(r.stars,0))=max(coalesce(r.stars,0)) THEN coalesce(r.stars,0) ELSE -1 END,
 'folder',CASE WHEN min(coalesce(a.folder,0))=max(coalesce(a.folder,0)) THEN coalesce(a.folder,0) ELSE -1 END,
 'label',CASE WHEN min(coalesce(l.label,0))=max(coalesce(l.label,0)) THEN coalesce(l.label,0) ELSE -1 END)
 FROM chosen x CROSS JOIN assets a ON a.id=x.id LEFT JOIN ratings r ON r.asset=x.id LEFT JOIN favorites f ON f.asset=x.id LEFT JOIN asset_labels l ON l.asset=x.id",[],|row|row.get::<_,String>(0))?)?;
    ensure!(result["count"] == ids.len(), "Selection changed");
    result["location"] = json!(tx.query_row(
        "SELECT (SELECT name FROM folders WHERE id=?)",
        [result["folder"].as_i64()],
        |r| r.get::<_, Option<String>>(0)
    )?);
    for (kind, link, extra) in [
        ("tag", "asset_tags", ",'color',t.color"),
        ("collection", "asset_collections", ""),
    ] {
        let sql=format!("SELECT json_object('id',t.id,'name',t.name,'n',n{extra}) FROM (SELECT m.{kind} AS key,count(*) AS n FROM chosen x CROSS JOIN {link} m ON m.asset=x.id GROUP BY m.{kind} ORDER BY n DESC,m.{kind} LIMIT 101) JOIN {kind}s t ON t.id=key ORDER BY n DESC,t.name");
        result[kind] = json!(list(tx, &sql, params![])?);
    }
    tx.execute("DELETE FROM chosen", [])?;
    Ok(result)
}

fn tree_index(db: &Connection, t: &str) -> Result<i64> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS nav_index(name TEXT PRIMARY KEY, version INTEGER, n INTEGER)")?;
    let version:i64=tx.query_row("SELECT coalesce((SELECT CAST(value AS INTEGER) FROM preferences WHERE key='tree_version'),0)",[],|r|r.get(0))?;
    let mut n: i64 = tx.query_row(
        "SELECT coalesce((SELECT n FROM nav_index WHERE name=? AND version=?),-1)",
        params![t, version],
        |r| r.get(0),
    )?;
    if n < 0 {
        tx.execute_batch(&format!("CREATE TEMP TABLE IF NOT EXISTS nav_{t}(key INTEGER, depth INTEGER); DELETE FROM nav_{t};"))?;
        n = tx.execute(
            &format!(
                "WITH RECURSIVE visible(key,open,depth,path) AS (
        SELECT id,expanded,0,printf('%024.10f-%020d',rank,id) FROM {t} WHERE parent IS NULL
        UNION ALL SELECT f.id,f.expanded,v.depth+1,v.path||'/'||printf('%024.10f-%020d',f.rank,f.id)
        FROM visible v JOIN {t} f ON f.parent=v.key WHERE v.open AND v.depth<127)
        INSERT INTO nav_{t} SELECT key,depth FROM visible ORDER BY path"
            ),
            [],
        )? as i64;
        tx.execute(
            "INSERT OR REPLACE INTO nav_index VALUES(?,?,?)",
            params![t, version, n],
        )?;
    }
    tx.commit()?;
    Ok(n)
}
