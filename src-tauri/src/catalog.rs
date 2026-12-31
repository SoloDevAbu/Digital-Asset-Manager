use crate::library::Library;
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, params_from_iter};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Info {
    pub library_id: Option<String>,
    pub device_key: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub name: String,
    pub path: String,
    pub created: i64,
    pub counts: BTreeMap<String, i64>,
    pub labels: Vec<(i64, String, String, i64)>,
    pub undo: bool,
    pub redo: bool,
    pub revision: i64,
    pub formats: Vec<String>,
    pub session: u64,
    pub cache_bytes: i64,
    pub original_bytes: i64,
}
impl Info {
    pub fn registered(mut self, entry: Option<&crate::registry::Entry>) -> Self {
        if let Some(e) = entry {
            self.name = e.name.clone();
            self.library_id = Some(e.id.clone());
            self.device_key = Some(e.key.clone());
            self.icon = Some(e.icon.clone());
            self.color = Some(e.color.clone());
        }
        self
    }
}

#[derive(Clone, Default, Deserialize, PartialEq)]
pub struct Query {
    pub scope: String,
    pub order: String,
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub rules: Option<crate::discovery::Rule>,
    #[serde(default)]
    pub fuzzy: bool,
    #[serde(default)]
    pub mapped: bool,
    #[serde(default)]
    pub relevance: bool,
    #[serde(default)]
    pub tick: u64,
    pub text: String,
    pub format: String,
}
#[derive(Serialize)]
pub struct Asset {
    pub id: i64,
    pub name: String,
    pub format: String,
    pub width: i64,
    pub height: i64,
    pub bytes: i64,
    pub added: i64,
    pub modified: i64,
    pub preview: Option<i64>,
    pub favorite: bool,
    pub stars: i64,
    pub label: Option<i64>,
    pub trashed: bool,
}
#[derive(Serialize)]
pub struct Page {
    pub revision: i64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<(String, usize)>,
    pub total: usize,
    pub items: Vec<Asset>,
}
#[derive(Serialize)]
pub struct Detail {
    pub created: i64,
    pub modified: i64,
    pub description: String,
    pub source: String,
    pub stars: i64,
    pub tags: Vec<String>,
    pub added: i64,
    pub path: String,
    pub digest: Option<String>,
    pub mime: Option<String>,
    pub status: String,
    pub cached: bool,
}
pub const RANGE: &str =
    "SELECT asset FROM positions WHERE ordering=? AND pos>=? ORDER BY pos LIMIT ?";
pub const SEARCH: &str =
    "SELECT rowid-1 FROM search WHERE search MATCH ? AND rowid<=? ORDER BY rowid";

pub struct View {
    query: Query,
    ids: Vec<i64>,
    groups: Vec<(String, usize)>,
}
// Backtracking during typing and history navigation should not repeat a
// complete sort. Retain only ID vectors, never asset data or selection state.
// Scope, grouping and time-relative queries deliberately bypass this cache.
#[derive(Default)]
pub struct Recent {
    revision: i64,
    views: Vec<View>,
}
impl Recent {
    const IDS: usize = 2 * 1024 * 1024 / std::mem::size_of::<i64>();
    fn push(&mut self, mut view: View) {
        let q = &view.query;
        if q.scope != "all"
            || !q.group.is_empty()
            || q.rules.is_some()
            || q.text.is_empty()
            || q.text.len() > 2048
            || q.tick != 0
            || q.format.len() > 32
            || q.order.len() > 32
            || q.direction.len() > 8
            || view.ids.len() > Self::IDS
            || !crate::discovery::reusable_text(&q.text)
        {
            return;
        }
        view.ids.shrink_to_fit();
        while self.views.len() >= 8
            || self.views.iter().map(|v| v.ids.capacity()).sum::<usize>() + view.ids.capacity()
                > Self::IDS
        {
            self.views.remove(0);
        }
        self.views.push(view);
    }
}
impl View {
    #[allow(dead_code)]
    pub fn stable_after_organization(&self) -> bool {
        self.query.scope == "all"
            && self.query.text.is_empty()
            && self.query.rules.is_none()
            && !matches!(self.query.order.as_str(), "favorite" | "stars" | "name")
    }
    #[allow(dead_code)]
    pub fn is_history(&self) -> bool {
        self.query.scope == "viewed"
    }
}
impl Query {
    fn standard(&self) -> bool {
        self.group.is_empty()
            && (self.direction.is_empty()
                || (self.order == "added" && self.direction == "desc")
                || (self.order == "name" && self.direction == "asc"))
    }
    fn sort(&self) -> Result<String> {
        let col = match self.order.as_str() {
            "name" => "name COLLATE NOCASE",
            "added" => "added",
            "modified" => "modified",
            "bytes" => "bytes",
            "width" => "width",
            "height" => "height",
            "format" => "format",
            "ratio" => "(1.0*width/nullif(height,0))",
            "stars" => "coalesce((SELECT stars FROM ratings WHERE asset=assets.id),0)",
            "favorite" => "EXISTS(SELECT 1 FROM favorites WHERE asset=assets.id)",
            _ => bail!("Unknown sort column"),
        };
        let dir = match self.direction.as_str() {
            "" if self.order == "added" => "DESC",
            "" | "asc" => "ASC",
            "desc" => "DESC",
            _ => bail!("Invalid sort direction"),
        };
        Ok(format!("{col} {dir}, id {dir}"))
    }
    fn group_by(&self) -> Result<&'static str> {
        Ok(match self.group.as_str(){
            ""=>"NULL","format"=>"format",
            "family"=>"coalesce((SELECT nullif(family,'') FROM font_faces WHERE asset=assets.id AND version=1),'Unidentified fonts')",
            "added"=>"CASE WHEN added>0 THEN coalesce(strftime('%Y-%m',added,'unixepoch'),'Unknown') ELSE 'Unknown' END",
            "modified"=>"CASE WHEN modified>0 THEN coalesce(strftime('%Y-%m',modified,'unixepoch'),'Unknown') ELSE 'Unknown' END",
            "bytes"=>"CASE WHEN bytes<1048576 THEN '1 Under 1 MB' WHEN bytes<10485760 THEN '2 1–10 MB' WHEN bytes<104857600 THEN '3 10–100 MB' ELSE '4 100 MB and over' END",
            _=>bail!("Unknown grouping")
        })
    }
    fn ranked(&self) -> bool {
        self.standard()
            && self.scope == "all"
            && self.order == "added"
            && self.format.is_empty()
            && self.rules.is_none()
            && !self.text.is_empty()
            && !self.text.contains([':', '*', '\\'])
            && self
                .text
                .split_whitespace()
                .all(|s| !s.starts_with('-') && s.chars().any(char::is_alphanumeric))
    }
}
impl Library {
    pub fn info(&self, session: u64) -> Result<Info> {
        let db = &self.db;
        let (name, created) =
            db.query_row("SELECT name,created FROM libraries WHERE id=1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        let mut counts: BTreeMap<String, i64> = db
            .prepare("SELECT scope,total FROM counts")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        counts.insert(
            "recent".into(),
            db.query_row(
                "WITH boundary(cut) AS (SELECT unixepoch('now','-30 days'))
 SELECT coalesce((SELECT sum(n) FROM hours WHERE hour>cut/3600),0)
 +(SELECT count(*) FROM assets WHERE trashed=0 AND added>=cut AND added<(cut/3600+1)*3600) FROM boundary",
                [],
                |r| r.get(0),
            )?,
        );
        counts.insert(
            "viewed".into(),
            db.query_row(
                "SELECT count(*) FROM viewed v CROSS JOIN assets a ON a.id=v.asset WHERE trashed=0",
                [],
                |r| r.get(0),
            )?,
        );
        let formats = counts
            .iter()
            .filter(|(_, n)| **n > 0)
            .map(|(k, _)| k)
            .filter_map(|key| key.strip_prefix("format:").map(str::to_owned))
            .collect();
        Ok(Info {
            library_id: None,
            device_key: None,
            icon: None,
            color: None,
            name,
            created,
            session,
            path: self.root.to_string_lossy().into_owned(),

            labels: db
                .prepare_cached("SELECT id,name,color,uses FROM labels ORDER BY id")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                .collect::<rusqlite::Result<_>>()?,
            undo: db.query_row(
                "SELECT EXISTS(SELECT 1 FROM edits WHERE applied=1)",
                [],
                |r| r.get(0),
            )?,
            redo: db.query_row(
                "SELECT EXISTS(SELECT 1 FROM edits WHERE applied=0)",
                [],
                |r| r.get(0),
            )?,
            revision: db.query_row("SELECT revision FROM sequence", [], |r| r.get(0))?,
            formats,
            cache_bytes: db.query_row("SELECT bytes FROM cache_usage", [], |r| r.get(0))?,
            original_bytes: *counts.get("bytes").unwrap_or(&0),
            counts,
        }
        .registered(self.manager.as_ref()))
    }

    fn matching(&self, q: &Query) -> Result<View> {
        #[cfg(feature = "bench-ui")]
        let started = std::time::Instant::now();
        let mut view = View {
            query: q.clone(),
            ids: vec![],
            groups: vec![],
        };
        let mut args = vec![];
        if let Some(id) = q
            .scope
            .strip_prefix("asset:")
            .filter(|_| q.text.is_empty() && q.rules.is_none() && q.format.is_empty())
        {
            let id = id.parse::<i64>()?;
            view.ids = self
                .db
                .prepare("SELECT id FROM assets WHERE id=?")?
                .query_map([id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            return Ok(view);
        }
        let mut conditions = scope_conditions(q, &mut args)?;
        if q.ranked() {
            view.ids = crate::discovery::quick_ranks(&self.db, q)?;
            return Ok(view);
        }
        let plan;
        let mut relevance = None;
        let mut from = "assets";
        if !q.text.is_empty() || q.rules.is_some() {
            plan = crate::discovery::catalog_plan(&self.db, q)?;
            // For selective membership tests prefer primary-key probes over
            // walking every row of the default date index to avoid a sort.
            if !plan.from.is_empty() {
                from = &plan.from;
            } else if plan.predicate.contains("id IN (SELECT")
                && !plan.predicate.contains("NOT ")
                && !plan.predicate.contains(" OR ")
            {
                from = "assets NOT INDEXED";
            }
            conditions.push(&plan.predicate);
            args.extend(plan.args);
            relevance = plan.ordering;
        }
        let ordering = if let Some(order) = relevance {
            order
        } else if q.scope == "viewed" && q.order == "added" && q.group.is_empty() {
            "(SELECT stamp FROM viewed WHERE asset=assets.id) DESC,id DESC".into()
        } else {
            q.sort()?
        };
        // Keep the index scan ordered. A second SQL sort of a large result
        // for coarse buckets is much more expensive than a stable partition.
        let sizes = q.group == "bytes" && matches!(q.order.as_str(), "name" | "bytes");
        let dates = q.group == q.order && matches!(q.group.as_str(), "added" | "modified");
        let key = if sizes {
            "bytes"
        } else if dates {
            q.order.as_str()
        } else {
            q.group_by()?
        };
        let prefix = match q.group.as_str() {
            _ if sizes || dates => "",
            "" => "",
            "added" | "modified" => "bucket DESC,",
            _ => "bucket,",
        };
        let sql = format!("SELECT id,{key} AS bucket FROM {from} WHERE {} ORDER BY {prefix} {ordering} LIMIT 1000001",conditions.join(" AND "));
        #[cfg(feature = "bench-ui")]
        if std::env::var_os("DAM_QUERY_PLAN").is_some() && self.view.is_none() {
            let mut explain = self.db.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
            for row in explain.query_map(params_from_iter(&args), |r| r.get::<_, String>(3))? {
                println!("PLAN {}", row?);
            }
        }
        let mut stmt = self.db.prepare_cached(&sql)?;
        #[cfg(feature = "bench-ui")]
        let planned = started.elapsed();
        let mut rows = stmt.query(params_from_iter(args))?;
        let mut parts: [Vec<i64>; 4] = Default::default();
        let mut previous_day = None;
        let mut month = String::new();
        let mut n = 0;
        while let Some(row) = rows.next()? {
            #[cfg(feature = "bench-ui")]
            if n == 0 && std::env::var_os("DAM_TRACE").is_some() {
                println!(
                    "SQL plan_us={} first_step_us={}",
                    planned.as_micros(),
                    (started.elapsed() - planned).as_micros()
                );
            }
            n += 1;
            ensure!(n <= 1_000_000, "Narrow the search to one million results");
            if sizes {
                let size = row.get::<_, i64>(1)?;
                let index = [1 << 20, 10 << 20, 100 << 20].partition_point(|&b| size >= b);
                parts[index].push(row.get(0)?);
                continue;
            }
            view.ids.push(row.get(0)?);
            if !q.group.is_empty() {
                let label = if dates {
                    let seconds = row.get::<_, i64>(1)?;
                    let day = (seconds > 0, seconds / 86400);
                    if previous_day != Some(day) {
                        month=self.db.prepare_cached("SELECT CASE WHEN ?1>0 THEN coalesce(strftime('%Y-%m',?1,'unixepoch'),'Unknown') ELSE 'Unknown' END")?.query_row([seconds],|r|r.get(0))?;
                        previous_day = Some(day);
                    }
                    month.as_str()
                } else {
                    row.get_ref(1)?.as_str()?
                };
                match view.groups.last_mut() {
                    Some((prev, n)) if prev == label => *n += 1,
                    _ => view.groups.push((label.into(), 1)),
                }
            }
        }
        if sizes {
            view.ids.reserve(n);
            for (label, ids) in [
                "1 Under 1 MB",
                "2 1–10 MB",
                "3 10–100 MB",
                "4 100 MB and over",
            ]
            .into_iter()
            .zip(parts)
            {
                if !ids.is_empty() {
                    view.groups.push((label.into(), ids.len()));
                    view.ids.extend(ids);
                }
            }
        }
        Ok(view)
    }

    fn block(&self, key: &str, start: usize) -> Result<(i64, usize)> {
        let mut stmt = self
            .db
            .prepare_cached("SELECT block,n FROM spans WHERE ordering=? ORDER BY block")?;
        let mut rows = stmt.query([key])?;
        let mut skip = start;
        while let Some(row) = rows.next()? {
            let n: usize = row.get(1)?;
            if skip < n {
                return Ok((row.get::<_, i64>(0)? << 9, skip));
            }
            skip -= n;
        }
        Ok((i64::MAX, 0))
    }
    #[allow(dead_code)]
    pub fn page(&mut self, q: Query, start: usize, limit: usize) -> Result<Page> {
        self.page_at(q, start, limit, None)
    }
    pub fn page_at(
        &mut self,
        q: Query,
        start: usize,
        limit: usize,
        snapshot: Option<usize>,
    ) -> Result<Page> {
        ensure!(limit <= 160 && start <= i64::MAX as usize, "Invalid range");
        let revision: i64 = self
            .db
            .query_row("SELECT revision FROM sequence", [], |r| r.get(0))?;
        let revision = crate::discovery::revision(&self.db, &q, revision)?;
        let mut groups = Vec::new();
        let ranked = q.ranked();
        let pristine_name = q.order != "name"
            || !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM preferences WHERE key='dynamic')",
                [],
                |r| r.get::<_, bool>(0),
            )?;
        let direct = q.standard()
            && matches!(q.order.as_str(), "added" | "name")
            && pristine_name
            && q.format.is_empty()
            && q.text.is_empty()
            && q.rules.is_none()
            && (q.scope == "all" || (q.scope == "untagged" && q.order == "added"));
        #[cfg(feature = "bench-ui")]
        let started = std::time::Instant::now();
        let (total, ids) = if direct {
            let key = if q.scope == "all" { &q.order } else { &q.scope };
            let total =
                self.db
                    .query_row("SELECT total FROM counts WHERE scope=?", [&q.scope], |r| {
                        r.get(0)
                    })?;
            let (total, start) = match snapshot {
                Some(pinned) if key == "added" && pinned < total => {
                    (pinned, start.saturating_add(total - pinned))
                }
                _ => (total, start),
            };
            let (base, skip) = if key == "name" {
                (start as i64, 0)
            } else {
                self.block(key, start)?
            };
            let mut ids = self
                .db
                .prepare_cached(RANGE)?
                .query_map(params![key, base, limit + skip], |r| r.get(0))?
                .skip(skip)
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            ids.truncate(limit);
            (total, ids)
        } else {
            let pinned = snapshot.is_some_and(|len| {
                self.view
                    .as_ref()
                    .is_some_and(|v| v.query == q && v.ids.len() == len)
            });
            if self.revision != revision && !pinned {
                self.view = None;
                self.revision = revision;
            }
            if self.view.as_ref().map(|v| &v.query) != Some(&q) {
                if self.view.is_none() || self.recent.revision != revision {
                    self.recent.views.clear();
                    self.recent.revision = revision;
                }
                let next = match self.recent.views.iter().position(|v| v.query == q) {
                    Some(i) => self.recent.views.remove(i),
                    None => self.matching(&q)?,
                };
                if let Some(old) = self.view.replace(next) {
                    self.recent.push(old);
                }
            }
            let view = self.view.as_ref().unwrap();
            if start == 0 {
                groups = view.groups.clone();
            }
            let ids = &view.ids;
            (
                ids.len(),
                ids.get(start..)
                    .unwrap_or_default()
                    .iter()
                    .take(limit)
                    .copied()
                    .collect(),
            )
        };
        #[cfg(feature = "bench-ui")]
        if start == 0 && std::env::var_os("DAM_TRACE").is_some() {
            println!(
                "CATALOG order_count_us={} total={total}",
                started.elapsed().as_micros()
            );
        }
        let join = if ranked {
            "CROSS JOIN positions p ON p.ordering='added' AND p.pos=j.value CROSS JOIN assets a ON a.id=p.asset"
        } else {
            "CROSS JOIN assets a ON a.id=j.value"
        };
        let mut stmt = self.db.prepare_cached(&format!(
            "SELECT a.id,a.name,a.format,a.width,a.height,a.bytes,a.preview,f.asset IS NOT NULL,a.trashed,a.added,a.modified,coalesce(r.stars,0),l.label
 FROM json_each(?) j {join} LEFT JOIN ratings r ON r.asset=a.id LEFT JOIN asset_labels l ON l.asset=a.id LEFT JOIN favorites f ON f.asset=a.id ORDER BY j.key"
        ))?;
        let items = stmt
            .query_map([serde_json::to_string(&ids)?], |r| {
                Ok(Asset {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    format: r.get(2)?,
                    width: r.get(3)?,
                    height: r.get(4)?,
                    bytes: r.get(5)?,
                    preview: r.get(6)?,
                    favorite: r.get(7)?,
                    trashed: r.get(8)?,
                    added: r.get(9)?,
                    modified: r.get(10)?,
                    stars: r.get(11)?,
                    label: r.get(12)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Page {
            total,
            items,
            groups,
            revision: if direct { revision } else { self.revision },
        })
    }
    pub fn detail(&self, id: i64) -> Result<Detail> {
        let mut detail = self.db.prepare_cached(
            "SELECT a.created, a.modified, coalesce(m.description,''), coalesce(m.source,''), coalesce(r.stars,0),a.added,a.path,g.digest,g.mime,coalesce(g.status,'fixture'),EXISTS(SELECT 1 FROM thumbnails WHERE preview=a.preview)
             FROM assets a LEFT JOIN managed g ON g.asset=a.id LEFT JOIN metadata m ON m.asset=a.id
             LEFT JOIN ratings r ON r.asset=a.id WHERE a.id=?"
        )?.query_row([id], |row| Ok(Detail {
            created: row.get(0)?,
            modified: row.get(1)?,
            description: row.get(2)?,
            source: row.get(3)?,
            stars: row.get(4)?,
            tags: vec![],added:row.get(5)?,path:row.get(6)?,digest:row.get(7)?,mime:row.get(8)?,status:row.get(9)?,cached:row.get(10)?,
        }))?;
        detail.tags = self
            .db
            .prepare_cached(
                "SELECT t.name FROM asset_tags a JOIN tags t ON t.id=a.tag
             WHERE a.asset=? ORDER BY t.name LIMIT 100",
            )?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(detail)
    }

    pub fn update(&mut self, id: i64, favorite: Option<bool>, stars: Option<u8>) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM edits", [])?;
        if stars.is_some() {
            tx.execute("UPDATE sequence SET revision=revision+1", [])?;
        }
        if let Some(on) = favorite {
            tx.execute("UPDATE sequence SET revision=revision+1", [])?;
            tx.execute(
                if on {
                    "INSERT OR IGNORE INTO favorites VALUES(?)"
                } else {
                    "DELETE FROM favorites WHERE asset=?"
                },
                [id],
            )?;
        }
        if let Some(n) = stars {
            if n == 0 {
                tx.execute("DELETE FROM ratings WHERE asset=?", [id])?;
            } else {
                tx.execute("INSERT INTO ratings VALUES(?,?) ON CONFLICT(asset) DO UPDATE SET stars=excluded.stars", params![id, n])?;
            }
        }
        tx.commit()?;
        if favorite.is_some()
            && self
                .view
                .as_ref()
                .is_some_and(|v| v.query.scope == "favorites" || v.query.order == "favorite")
        {
            self.view = None;
        }
        Ok(())
    }
}

// Half-open ranges in one immutable ordering. Never apply stale positions to
// a different catalog revision or reconstruct a vanished filtered snapshot.
#[derive(Deserialize)]
pub struct RangeSelection {
    pub query: Query,
    pub revision: i64,
    pub ranges: Vec<(usize, usize)>,
    pub total: usize,
}
impl Library {
    pub fn resolve(&self, selection: RangeSelection) -> Result<Vec<i64>> {
        let RangeSelection {
            query: q,
            revision,
            ranges,
            total,
        } = selection;
        let current: i64 = self
            .db
            .query_row("SELECT revision FROM sequence", [], |r| r.get(0))?;
        ensure!(
            crate::discovery::revision(&self.db, &q, current)? == revision,
            "Library changed. Select the assets again."
        );
        ensure!(
            total <= 1_000_000 && !ranges.is_empty() && ranges.len() <= 16384,
            "Invalid selection size"
        );
        let mut last = 0;
        for &(start, end) in &ranges {
            ensure!(
                start >= last && end > start && end <= total,
                "Invalid selection range"
            );
            last = end;
        }
        let mut result = Vec::new();
        if let Some(view) = self
            .view
            .as_ref()
            .filter(|v| v.query == q && self.revision == revision && v.ids.len() == total)
        {
            for (start, end) in ranges {
                let slice = &view.ids[start..end];
                if q.ranked() {
                    let mut lookup = self.db.prepare_cached("SELECT p.asset FROM json_each(?) j CROSS JOIN positions p ON p.ordering='added' AND p.pos=j.value ORDER BY j.key")?;
                    for ranks in slice.chunks(2048) {
                        let rows = lookup
                            .query_map([serde_json::to_string(ranks)?], |r| r.get::<_, i64>(0))?
                            .collect::<rusqlite::Result<Vec<_>>>()?;
                        ensure!(rows.len() == ranks.len(), "Missing selection");
                        result.extend(rows);
                    }
                } else {
                    result.extend_from_slice(slice);
                }
            }
        } else {
            ensure!(
                q.standard()
                    && q.text.is_empty()
                    && q.rules.is_none()
                    && q.format.is_empty()
                    && (q.scope == "all" && matches!(q.order.as_str(), "added" | "name")
                        || q.scope == "untagged" && q.order == "added"),
                "Results changed. Select again."
            );
            let now: usize =
                self.db
                    .query_row("SELECT total FROM counts WHERE scope=?", [&q.scope], |r| {
                        r.get(0)
                    })?;
            ensure!(now == total, "Refresh new arrivals and select again");
            if q.order == "name" {
                ensure!(
                    !self.db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM preferences WHERE key='dynamic')",
                        [],
                        |r| r.get::<_, bool>(0)
                    )?,
                    "Result ordering changed. Select again"
                );
            }
            let key = if q.scope == "all" { q.order } else { q.scope };
            let mut stmt = self
                .db
                .prepare_cached("SELECT asset FROM positions WHERE ordering=? ORDER BY pos")?;
            let mut rows = stmt.query([key])?;
            let mut index = 0;
            for (start, end) in ranges {
                while index < end {
                    let row = rows.next()?.context("Selection is no longer available")?;
                    if index >= start {
                        result.push(row.get(0)?);
                    }
                    index += 1;
                }
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
#[test]
fn bounded_query_history() {
    let mut cache = Recent::default();
    for n in 1..=16 {
        let size = if n <= 12 { 1 } else { Recent::IDS / 3 };
        cache.push(View {
            query: Query {
                scope: "all".into(),
                text: n.to_string(),
                ..Default::default()
            },
            ids: vec![0; size],
            groups: vec![],
        });
        assert!(cache.views.len() <= 8);
        assert!(cache.views.iter().map(|v| v.ids.capacity()).sum::<usize>() <= Recent::IDS);
    }
    assert_eq!(cache.views.len(), 3);
}

pub(crate) fn scope_conditions<'a>(q: &Query, args: &mut Vec<String>) -> Result<Vec<&'a str>> {
    let mut conditions = vec![if q.scope == "trash" {
        "trashed=1"
    } else {
        "trashed=0"
    }];
    match q.scope.as_str() {
        "fonts" => conditions.push("format IN ('TTF','OTF','WOFF','WOFF2')"),
        "unorganized" => conditions.push(
            "folder IS NULL AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=assets.id)",
        ),
        "unrated" => conditions.push("id NOT IN (SELECT asset FROM ratings)"),
        "viewed" => conditions.push("id IN (SELECT asset FROM viewed)"),
        s if s.starts_with("collection:")
            || s.starts_with("label:")
            || s.starts_with("rating:")
            || s.starts_with("nested:") =>
        {
            let (kind, id) = s.split_once(':').unwrap();
            args.push(id.parse::<i64>()?.to_string());
            conditions.push(match kind{
                    "collection"=>"id IN (SELECT asset FROM asset_collections WHERE collection=?)",
                    "label"=>"id IN (SELECT asset FROM asset_labels WHERE label=?)",
                    "rating"=>"id IN (SELECT asset FROM ratings WHERE stars=?)",
                    _=>"folder IN (WITH RECURSIVE tree(id) AS (SELECT id FROM folders WHERE id=? UNION SELECT f.id FROM folders f JOIN tree ON f.parent=tree.id) SELECT id FROM tree)"
                })
        }
        "favorites" => conditions.push("id IN (SELECT asset FROM favorites)"),
        "untagged" => {
            conditions.push("id IN (SELECT asset FROM positions WHERE ordering='untagged')")
        }
        "recent" => conditions.push("added>=unixepoch('now','-30 days')"),
        "all" | "trash" => (),
        s if s.starts_with("asset:") => {
            args.push(s[6..].parse::<i64>()?.to_string());
            conditions.push("id=?");
        }
        s if s.starts_with("folder:") || s.starts_with("tag:") => {
            let (kind, id) = s.split_once(':').unwrap();
            args.push(id.parse::<i64>()?.to_string());
            conditions.push(if kind == "tag" {
                "id IN (SELECT asset FROM asset_tags WHERE tag=?)"
            } else {
                "folder=?"
            });
        }
        _ => bail!("Unknown section"),
    }
    if !q.format.is_empty() {
        conditions.push("format=?");
        args.push(q.format.clone());
    }
    Ok(conditions)
}
