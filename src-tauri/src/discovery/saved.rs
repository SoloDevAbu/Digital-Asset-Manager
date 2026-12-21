use super::parser::literal;
use super::*;
use rusqlite::{OptionalExtension, Params};

#[derive(Deserialize, Default)]
#[serde(default)]
struct Request {
    action: String,
    id: i64,
    ids: Vec<i64>,
    kind: String,
    name: String,
    category: String,
    icon: String,
    color: String,
    query: Option<Query>,
    rule: Option<Rule>,
    text: String,
    limit: usize,
    start: usize,
    direction: i32,
}
fn list(db: &Connection, sql: &str, params: impl Params) -> Result<Vec<Value>> {
    let mut stmt = db.prepare_cached(sql)?;
    let rows = stmt.query_map(params, |r| r.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

fn rule_query(rule: &Rule) -> Query {
    Query {
        rules: Some(rule.clone()),
        ..Default::default()
    }
}
fn combined(q: Query) -> Result<Rule> {
    let mut children = parser::parse(&q.text)?;
    if !q.format.is_empty() {
        children.push(Rule::new(Field::Ext, q.format));
    }
    if !q.scope.is_empty() && q.scope != "all" {
        let (key, id) = q.scope.split_once(':').unwrap_or((&q.scope, ""));
        let mut r = match key {
            "folder" | "nested" | "collection" | "tag" | "label" => Rule {
                id: Some(id.parse()?),
                ..Rule::new(serde_json::from_value(json!(key))?, String::new())
            },
            "favorites" => Rule::new(Field::Favorite, "true".into()),
            "recent" => Rule {
                op: Op::Within,
                ..Rule::new(Field::Added, "30d".into())
            },
            "unorganized" => Rule::new(Field::Unorganized, "true".into()),
            "untagged" => Rule::new(Field::Untagged, "true".into()),
            "rating" | "unrated" => Rule::new(
                Field::Rating,
                if id.is_empty() { "0".into() } else { id.into() },
            ),
            _ => bail!("Switch to All Assets to save this search"),
        };
        if r.id.is_some() {
            r.value = key.to_string()
        }
        children.push(r);
    }
    if let Some(rule) = q.rules {
        children.push(rule)
    }
    ensure!(!children.is_empty(), "Choose a filter or search first");
    Ok(
        if children.len() == 1 && matches!(children[0].field, Field::All | Field::Any) {
            children.remove(0)
        } else {
            Rule::group(children)
        },
    )
}

fn visit(rule: &mut Rule, f: &mut impl FnMut(&mut Rule) -> Result<()>) -> Result<()> {
    f(rule)?;
    for child in &mut rule.children {
        visit(child, f)?
    }
    Ok(())
}

// Resolve an unambiguous exact value once. Hydrate the current display
// name on edit, without rewriting every rule when a tag is renamed.
fn bind(db: &Connection, rule: &mut Rule, resolve: bool) -> Result<()> {
    visit(rule, &mut |leaf| {
        let Some(t) = plan::relation(leaf.field) else {
            return Ok(());
        };
        if leaf.op != Op::Eq {
            return Ok(());
        }
        if resolve && leaf.id.is_none() {
            let (col, key) = if t == "tags" {
                (
                    "normalized",
                    crate::library::clean_name(&leaf.value).to_lowercase(),
                )
            } else {
                ("fold(name)", leaf.value.trim().to_lowercase())
            };
            leaf.id = db.query_row(
                &format!("SELECT CASE WHEN count(*)=1 THEN min(id) END FROM {t} WHERE {col}=?"),
                [key],
                |r| r.get(0),
            )?;
        }
        if let Some(id) = leaf.id {
            let current = db
                .query_row(&format!("SELECT name FROM {t} WHERE id=?"), [id], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?;
            if let Some(name) = current {
                leaf.value = name
            } else {
                leaf.id = Some(0)
            }
        }
        Ok(())
    })
}
fn links(db: &Connection, id: i64, rule: &mut Rule) -> Result<()> {
    db.execute("DELETE FROM discovery_links WHERE owner=?", [id])?;
    let mut stmt = db.prepare_cached("INSERT OR IGNORE INTO discovery_links VALUES(?,?,?)")?;
    visit(rule, &mut |r| {
        if let (Some(table), Some(target)) = (plan::relation(r.field), r.id) {
            if target > 0 {
                stmt.execute(params![table, target, id])?;
            }
        }
        Ok(())
    })
}
pub fn repair_links(db: &Connection, kind: &str, replacement: i64) -> Result<()> {
    let table = match kind {
        "folder" => "folders",
        "collection" => "collections",
        "tag" => "tags",
        _ => return Ok(()),
    };
    // Only owners of removed IDs can need repair. Zero is a tombstone so
    // a newly created object reusing an old rowid never captures the rule.
    let mut next = 0;
    loop {
        let owner:Option<i64>=db.query_row(&format!("SELECT min(owner) FROM discovery_links l WHERE kind=? AND owner>? AND NOT EXISTS(SELECT 1 FROM {table} t WHERE t.id=l.target)"),params![table,next],|r|r.get(0))?;
        let Some(owner) = owner else { break };
        next = owner;
        let mut rule = load(db, owner)?;
        visit(&mut rule, &mut |r| {
            if plan::relation(r.field) == Some(table)
                && r.id.is_some_and(|v| v > 0)
                && !db
                    .prepare_cached(&format!("SELECT 1 FROM {table} WHERE id=?"))?
                    .exists([r.id])?
            {
                r.id = Some(replacement);
            }
            Ok(())
        })?;
        db.execute(
            "UPDATE discoveries SET rule=? WHERE id=?",
            params![serde_json::to_string(&rule)?, owner],
        )?;
        links(db, owner, &mut rule)?;
    }
    Ok(())
}

fn load(db: &Connection, id: i64) -> Result<Rule> {
    let (version, raw): (i64, String) = db
        .query_row(
            "SELECT version,rule FROM discoveries WHERE id=?",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .context("Saved search no longer exists")?;
    ensure!(
        version == 1 && raw.len() <= 65536,
        "Unsupported rule version or size"
    );
    Ok(serde_json::from_str(&raw)?)
}
fn save(db: &Connection, r: &Request, mut rule: Rule) -> Result<i64> {
    compile(db, &rule_query(&rule))?;
    bind(db, &mut rule, true)?;
    let name = crate::library::clean_name(&r.name);
    let group = crate::library::clean_name(&r.category);
    ensure!(
        !name.is_empty() && name.len() <= 240 && group.len() <= 160,
        "Enter a short name and group"
    );
    ensure!(
        matches!(r.kind.as_str(), "smart" | "saved"),
        "Choose a saved search or smart folder"
    );
    ensure!(
        matches!(
            r.icon.as_str(),
            "spark" | "star" | "heart" | "folder" | "camera" | "bookmark"
        ),
        "Invalid icon"
    );
    ensure!(
        r.color.len() == 7
            && r.color.starts_with('#')
            && r.color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
        "Choose a hex color"
    );
    let raw = serde_json::to_string(&rule)?;
    ensure!(raw.len() <= 65536, "Rule too large");
    let args = params![r.kind, name, group, r.icon, r.color, raw, r.id];
    let id = if r.id == 0 {
        db.execute(
            "INSERT INTO discoveries(kind,name,category,icon,color,position,version,rule)
          VALUES(?,?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM discoveries),1,?)",
            &args[..6],
        )?;
        db.last_insert_rowid()
    } else {
        ensure!(db.execute("UPDATE discoveries SET kind=?,name=?,category=?,icon=?,color=?,rule=? WHERE id=? AND version=1",args)?==1,"Saved search no longer exists");
        r.id
    };
    links(db, id, &mut rule)?;
    Ok(id)
}
const SUMMARY: &str =
    "json_object('id',id,'kind',kind,'name',name,'category',category,'icon',icon,'color',color,'chromatic',instr(rule,'\"field\":\"color\"')>0 OR instr(rule,'\"field\":\"dominant\"')>0 OR instr(rule,'\"field\":\"palette\"')>0 OR instr(rule,'\"field\":\"brightness\"')>0 OR instr(rule,'\"field\":\"saturation\"')>0 OR instr(rule,'\"field\":\"grayscale\"')>0 OR instr(rule,'\"field\":\"temperature\"')>0 OR instr(rule,'\"field\":\"indexed\"')>0,'relative',rule LIKE '%within%' OR rule LIKE '%today%' OR rule LIKE '%yesterday%' OR rule GLOB '*[0-9]d*')";
fn preview(db: &Connection, q: &Query) -> Result<Value> {
    let p = compile(db, q)?;
    let mut constraints = vec![
        if q.scope == "trash" {
            "trashed=1"
        } else {
            "trashed=0"
        },
        &p.predicate,
    ];
    let mut args = p.args;
    if q.scope == "viewed" {
        constraints.push("id IN (SELECT asset FROM viewed)");
    }
    if let Some(id) = q.scope.strip_prefix("asset:") {
        constraints.push("id=?");
        args.push(id.parse::<i64>()?.to_string())
    }
    if !q.format.is_empty() {
        constraints.push("format=?");
        args.push(q.format.clone())
    }
    let condition = constraints.join(" AND ");
    let sql = format!("SELECT count(*) FROM assets WHERE {condition}");
    let count: i64 = db
        .prepare_cached(&sql)?
        .query_row(params_from_iter(&args), |row| row.get(0))?;
    let names = if count > 0 {
        list(
            db,
            &format!("SELECT json_quote(name) FROM assets WHERE {condition} LIMIT 4"),
            params_from_iter(&args),
        )?
    } else {
        vec![]
    };
    Ok(json!({"count":count,"names":names}))
}
fn counts(db: &Connection, ids: &[i64]) -> Result<Value> {
    ensure!(ids.len() <= 12, "Request one sidebar page");
    let mut sql = vec![];
    let mut args = vec![];
    let mut rows=db.prepare_cached("SELECT id,rule FROM discoveries WHERE id IN (SELECT value FROM json_each(?)) AND version=1")?;
    for row in rows.query_map([serde_json::to_string(ids)?], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, raw) = row?;
        let rule: Rule = serde_json::from_str(&raw)?;
        let p = compile(db, &rule_query(&rule))?;
        sql.push(format!(
            "SELECT json_array({id},count(*)) FROM assets WHERE trashed=0 AND {}",
            p.predicate
        ));
        args.extend(p.args);
    }
    if sql.is_empty() {
        return Ok(json!([]));
    }
    Ok(json!(list(
        db,
        &sql.join(" UNION ALL "),
        params_from_iter(args)
    )?))
}

fn suggest(db: &Connection, r: &Request) -> Result<Value> {
    let term = crate::library::clean_name(&r.text);
    let normalized = term.to_lowercase();
    let mut options = vec![];
    if r.kind == "tag" || r.kind.is_empty() {
        options.extend(list(db,"SELECT json_array('tag',id,name) FROM tags WHERE normalized>=? AND normalized<? ORDER BY normalized LIMIT 5",
            params![normalized,format!("{normalized}\u{10ffff}")])?);
    }
    if matches!(r.kind.as_str(), "" | "folder" | "collection" | "nested") {
        if term.is_empty() {
            for (t, kind) in [("folders", "folder"), ("collections", "collection")] {
                if r.kind.is_empty() || kind == r.kind || kind == "folder" && r.kind == "nested" {
                    options.extend(list(db,&format!("SELECT json_array('{kind}',id,name) FROM {t} ORDER BY name COLLATE NOCASE LIMIT 4"),[])?)
                }
            }
        } else {
            let kind = if r.kind == "nested" {
                "folder"
            } else {
                &r.kind
            };
            options.extend(list(db,"SELECT json_array(kind,ref,name) FROM places WHERE places MATCH ?1 AND (?2='' OR kind=?2) LIMIT 6",params![format!("{}*",literal(&term)),kind])?);
        }
    }
    if r.kind == "group" {
        options.extend(list(db,"SELECT DISTINCT json_array('group',0,category) FROM tags WHERE category!='' AND instr(fold(category),?)=1 ORDER BY category LIMIT 8",[&normalized])?)
    }
    let saved=list(db,&format!("SELECT {SUMMARY} FROM discoveries WHERE kind='saved' AND name LIKE ? ORDER BY category,position LIMIT 5"),[format!("{term}%")])?;
    let history = if r.limit > 0 {
        list(db,"SELECT json_array(query,hits) FROM search_history WHERE instr(fold(query),?)=1 ORDER BY stamp DESC LIMIT 5",[r.name.to_lowercase()])?
    } else {
        vec![]
    };
    let frequent = if r.limit > 0 {
        list(db,"SELECT json_array(query,hits) FROM search_history WHERE hits>1 AND instr(query,':')>0 ORDER BY hits DESC,stamp DESC LIMIT 4",[])?
    } else {
        vec![]
    };
    Ok(json!({"options":options,"history":history,"frequent":frequent,"saved":saved}))
}

pub fn dispatch(db: &Connection, request: Value) -> Result<Value> {
    let r: Request = serde_json::from_value(request)?;
    ensure!(
        r.text.len() <= 2048 && r.name.len() <= 2048 && r.start <= 100000 && r.limit <= 100,
        "Invalid search request"
    );
    match r.action.as_str() {
        "suggest" => suggest(db, &r),
        "parse" => {
            let mut rule = combined(r.query.context("Missing query")?)?;
            compile(db, &rule_query(&rule))?;
            bind(db, &mut rule, true)?;
            Ok(json!(rule))
        }
        "preview" => {
            let rule = r.rule.context("Add a condition")?;
            let q = if let Some(mut query) = r.query {
                query.rules = Some(rule);
                query.relevance = false;
                if matches!(query.scope.as_str(), "viewed" | "trash")
                    || query.scope.starts_with("asset:")
                {
                    query
                } else {
                    Query {
                        fuzzy: query.fuzzy,
                        ..rule_query(&combined(query)?)
                    }
                }
            } else {
                rule_query(&rule)
            };
            preview(db, &q)
        }
        "counts" => counts(db, &r.ids),
        "get" => {
            let mut rule = load(db, r.id)?;
            bind(db, &mut rule, false)?;
            let mut item = list(
                db,
                &format!("SELECT {SUMMARY} FROM discoveries WHERE id=?"),
                [r.id],
            )?
            .remove(0);
            item["rule"] = json!(rule);
            Ok(item)
        }
        "list" => {
            ensure!(
                matches!(r.kind.as_str(), "saved" | "smart"),
                "Unknown section"
            );
            let pattern = r.text.to_lowercase();
            let rows=list(db,&format!("SELECT {SUMMARY} FROM discoveries WHERE kind=? AND (?2='' OR instr(fold(name),?2)>0) ORDER BY category,position,id LIMIT 13 OFFSET ?"),params![r.kind,pattern,r.start])?;
            Ok(json!({"more":rows.len()>12,"items":&rows[..rows.len().min(12)]}))
        }
        "save" => Ok(json!(save(
            db,
            &r,
            r.rule.clone().context("Missing rules")?
        )?)),
        "remove" => {
            db.execute("DELETE FROM discoveries WHERE id=?", [r.id])?;
            Ok(Value::Null)
        }
        "move" => {
            let (cmp, order) = if r.direction < 0 {
                ("<", "DESC")
            } else {
                (">", "ASC")
            };
            db.execute(&format!("WITH swap AS MATERIALIZED (
               SELECT id,position FROM discoveries WHERE id=?1 UNION ALL
               SELECT id,position FROM (SELECT b.id,b.position FROM discoveries a JOIN discoveries b ON b.kind=a.kind AND b.category=a.category WHERE a.id=?1 AND b.position {cmp} a.position ORDER BY b.position {order} LIMIT 1))
               UPDATE discoveries SET position=(SELECT s.position FROM swap s WHERE s.id!=discoveries.id)
               WHERE id IN (SELECT id FROM swap) AND (SELECT count(*) FROM swap)=2"),[r.id])?;
            Ok(Value::Null)
        }
        "remember" | "forget" | "trim" => {
            if r.action == "forget" {
                if r.text.is_empty() {
                    db.execute("DELETE FROM search_history", [])?;
                } else {
                    db.execute("DELETE FROM search_history WHERE query=?", [r.text])?;
                }
            } else {
                if r.action == "remember" && r.limit > 0 && !r.text.trim().is_empty() {
                    compile(
                        db,
                        &Query {
                            text: r.text.clone(),
                            ..Default::default()
                        },
                    )?;
                    db.execute("INSERT INTO search_history SELECT ?,1,coalesce(max(stamp),0)+1 FROM search_history WHERE 1 ON CONFLICT(query) DO UPDATE SET hits=hits+1,stamp=excluded.stamp",[r.text.trim()])?;
                }
                db.execute("DELETE FROM search_history WHERE query IN (SELECT query FROM search_history ORDER BY stamp DESC LIMIT -1 OFFSET ?)",[r.limit])?;
            }
            Ok(Value::Null)
        }
        "check" => {
            index::verify(db)?;
            Ok(Value::Null)
        }
        "rebuild" => {
            index::rebuild(db)?;
            Ok(Value::Null)
        }
        _ => bail!("Unknown search action"),
    }
}
