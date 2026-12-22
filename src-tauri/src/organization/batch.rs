//! One planner for display-name changes and export. The full plan remains in
//! temporary SQLite storage, only a preview window crosses the bridge.
use super::*;
use regex::{Regex, RegexBuilder};
use rusqlite::params;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Pattern {
    template: String,
    prefix: String,
    suffix: String,
    find: String,
    replace: String,
    regex: bool,
    case: String,
    pad: usize,
    first: usize,
}
struct Naming {
    p: Pattern,
    search: Option<Regex>,
    tokens: Regex,
}
pub(super) fn portable(name: &str) -> Result<()> {
    let key = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        key.as_str(),
        "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        key.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    ensure!(
        !reserved
            && !name.trim().is_empty()
            && name.len() <= 240
            && !name.ends_with(['.', ' '])
            && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
            && !name.chars().any(char::is_control),
        "Invalid or reserved filename"
    );
    Ok(())
}
impl Naming {
    fn new(data: &Value) -> Result<Self> {
        let p: Pattern = serde_json::from_value(data.clone())?;
        ensure!(
            p.pad <= 12
                && p.first <= 1_000_000_000
                && p.template.len() <= 240
                && p.find.len() <= 128
                && p.replace.len() <= 128
                && p.prefix.len() + p.suffix.len() <= 240,
            "Limit patterns and padding"
        );
        let search = if p.regex && !p.find.is_empty() {
            Some(
                RegexBuilder::new(&p.find)
                    .size_limit(256 << 10)
                    .dfa_size_limit(256 << 10)
                    .nest_limit(16)
                    .build()
                    .context("Invalid or oversized expression")?,
            )
        } else {
            None
        };
        let tokens = Regex::new(r"\{[^{}]*\}")?;
        Ok(Self { p, search, tokens })
    }
    fn render(&self, r: &rusqlite::Row, n: usize, export: bool) -> Result<String> {
        let p = &self.p;
        let before: String = r.get(1)?;
        let original: String = r.get(2)?;
        ensure!(
            before.len() <= 1024 && original.len() <= 1024,
            "Filename too long"
        );
        let format: String = r.get(3)?;
        let width: i64 = r.get(4)?;
        let height: i64 = r.get(5)?;
        let date: String = r.get(6)?;
        let (orig, extension) = original
            .rsplit_once('.')
            .filter(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
            .unwrap_or((&original, ""));
        let stem = before
            .rsplit_once('.')
            .filter(|(_, ext)| ext.eq_ignore_ascii_case(extension))
            .map_or(before.as_str(), |v| v.0);
        let base = if let Some(regex) = &self.search {
            regex
                .replace_all(stem, regex::NoExpand(&p.replace))
                .into_owned()
        } else if p.find.is_empty() {
            stem.to_owned()
        } else {
            stem.replace(&p.find, &p.replace)
        };
        ensure!(base.len() <= 1024, "Replacement too long");
        let mut out = p.prefix.clone();
        let mut last = 0;
        for m in self.tokens.find_iter(&p.template) {
            out.push_str(&p.template[last..m.start()]);
            let token = match m.as_str() {
                "{name}" => base.clone(),
                "{original}" => orig.to_owned(),
                "{format}" => format.clone(),
                "{n}" => format!("{:0width$}", n + p.first, width = p.pad),
                "{date}" => date.clone(),
                "{width}" => width.to_string(),
                "{height}" => height.to_string(),
                _ => anyhow::bail!("Unknown variable {}", m.as_str()),
            };
            out.push_str(&token);
            last = m.end();
            ensure!(out.len() <= 1024, "Name too long");
        }
        out.push_str(&p.template[last..]);
        out.push_str(&p.suffix);
        out = match p.case.as_str() {
            "upper" => out.to_uppercase(),
            "lower" => out.to_lowercase(),
            _ => out,
        };
        portable(&out)?;
        let ext = if export && extension.is_empty() {
            r.get::<_, Option<String>>(7)?
                .context("No managed extension")?
        } else {
            extension.to_string()
        };
        if !ext.is_empty() {
            out.push('.');
            out.push_str(&ext)
        }
        portable(&out)?;
        Ok(out)
    }
}
pub(super) fn plan(
    db: &Connection,
    data: &Value,
    ids: &[i64],
    export: bool,
    mut check: impl FnMut(usize) -> Result<()>,
) -> Result<Value> {
    ensure!(!ids.is_empty() && ids.len() <= 1_000_000, "Select assets");
    let naming = Naming::new(data)?;
    db.execute_batch("DROP TABLE IF EXISTS temp.planned;CREATE TEMP TABLE planned(pos INTEGER PRIMARY KEY,asset INTEGER UNIQUE,prior TEXT,new TEXT,k TEXT,problem TEXT);")?;
    let mut read=db.prepare("SELECT a.id,a.name,coalesce(o.filename,a.name),a.format,a.width,a.height,coalesce(strftime('%Y-%m-%d',a.added,'unixepoch'),''),m.ext FROM json_each(?) j CROSS JOIN assets a ON a.id=j.value LEFT JOIN original_names o ON o.asset=a.id LEFT JOIN managed m ON m.asset=a.id WHERE a.trashed=0")?;
    let mut put = db.prepare("INSERT INTO planned VALUES(?,?,?,?,?,?)")?;
    let mut n = 0;
    for chunk in ids.chunks(1024) {
        check(n * 25 / ids.len())?;
        let mut rows = read.query([serde_json::to_string(chunk)?])?;
        while let Some(row) = rows.next()? {
            let (name, error) = match naming.render(row, n, export) {
                Ok(v) => (v, None),
                Err(e) => (String::new(), Some(e.to_string())),
            };
            put.execute(params![
                n,
                row.get::<_, i64>(0)?,
                row.get_ref(1)?.as_str()?,
                name,
                name.to_lowercase(),
                error
            ])?;
            n += 1;
        }
    }
    ensure!(ids.len() == n, "Selection changed");
    // Bulk-load before indexing. Avoid maintaining a second B-tree per
    // insert while preserving the same normalized conflict keys.
    db.execute_batch("CREATE INDEX plan_key ON planned(k); UPDATE planned SET problem='Repeated name' WHERE problem IS NULL AND k IN (SELECT k FROM planned GROUP BY k HAVING count(*)>1);")?;
    if !export {
        db.execute_batch("UPDATE planned SET problem='Name already in library' WHERE problem IS NULL AND prior!=new AND EXISTS(SELECT 1 FROM assets a WHERE a.trashed=0 AND a.name=planned.new COLLATE NOCASE AND NOT EXISTS(SELECT 1 FROM planned x WHERE x.asset=a.id));")?;
    }
    let (invalid,conflicts,changed):(usize,usize,usize)=db.query_row("SELECT count(*) FILTER(WHERE new=''),count(problem),count(*) FILTER(WHERE prior!=new) FROM planned",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let rows = db
        .prepare("SELECT prior,new,problem FROM planned ORDER BY problem IS NULL,pos LIMIT 60")?
        .query_map([], |r| {
            Ok(json!([
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?
            ]))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"rows":rows,"invalid":invalid,"conflicts":conflicts,"changed":changed,"count":n}))
}
pub(super) fn rename(
    db: &Connection,
    r: &Request,
    ids: &[i64],
    check: &mut impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    let preview = plan(db, &r.data, ids, false, &mut *check)?;
    ensure!(preview["conflicts"] == 0, "Resolve name conflicts");
    let edit = edits::begin(db, "property:name")?;
    let n = db.execute(
        "INSERT INTO deltas SELECT ?,asset,0,prior,new FROM planned WHERE prior!=new",
        [edit],
    )?;
    ensure!(n > 0, "No names changed");
    db.execute("UPDATE edits SET n=? WHERE id=?", params![n, edit])?;
    metadata::apply(db, edit, "name", false, n, check)
}
