use crate::library::Library;
use anyhow::{bail, ensure, Result};
use rusqlite::{params, params_from_iter};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Info {
    pub name: String,
    pub path: String,
    pub created: i64,
    pub counts: BTreeMap<String, i64>,
    pub folders: Vec<(i64, String)>,
    pub tags: Vec<(i64, String)>,
    pub formats: Vec<String>,
    pub session: u64,
}
#[derive(Clone, Default, Deserialize, PartialEq)]
pub struct Query {
    pub scope: String,
    pub order: String,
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
    pub preview: Option<i64>,
    pub favorite: bool,
}
#[derive(Serialize)]
pub struct Page {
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
}
pub const RANGE: &str =
    "SELECT asset FROM positions WHERE ordering=? AND pos>=? ORDER BY pos LIMIT ?";
pub const SEARCH: &str =
    "SELECT rowid-1 FROM search WHERE search MATCH ? AND rowid<=? ORDER BY rowid";

impl Query {
    fn ranked(&self) -> bool {
        self.scope == "all"
            && self.order == "added"
            && self.format.is_empty()
            && !self.text.is_empty()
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
                "SELECT count(*) FROM assets WHERE trashed=0 AND added>=unixepoch('-30 days')",
                [],
                |r| r.get(0),
            )?,
        );
        let pairs = |sql: &str| -> rusqlite::Result<Vec<(i64, String)>> {
            db.prepare(sql)?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        };
        let formats = counts
            .keys()
            .filter_map(|key| key.strip_prefix("format:").map(str::to_owned))
            .collect();
        Ok(Info {
            name,
            created,
            session,
            path: self.root.to_string_lossy().into_owned(),
            counts,
            folders: pairs("SELECT id,name FROM folders ORDER BY name LIMIT 100")?,
            tags: pairs("SELECT id,name FROM tags ORDER BY name LIMIT 100")?,
            formats,
        })
    }

    fn matching(&self, q: &Query) -> Result<Vec<i64>> {
        let mut args = vec![];
        let mut conditions = vec![if q.scope == "trash" {
            "trashed=1"
        } else {
            "trashed=0"
        }];
        match q.scope.as_str() {
            "favorites" => conditions.push("id IN (SELECT asset FROM favorites)"),
            "untagged" => {
                conditions.push("id IN (SELECT asset FROM positions WHERE ordering='untagged')")
            }
            "recent" => conditions.push("added>=unixepoch('-30 days')"),
            "all" | "trash" => (),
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
        // Active FTS rowids match one-based date ranks. Other sorts use asset IDs.
        if !q.text.is_empty() {
            ensure!(q.text.len() <= 512, "Search is too long");
            let terms = q
                .text
                .split_whitespace()
                .map(|w| format!("\"{}\"*", w.replace('"', "\"\"")))
                .collect::<Vec<_>>();
            if q.ranked() {
                let count: i64 =
                    self.db
                        .query_row("SELECT total FROM counts WHERE scope='all'", [], |r| {
                            r.get(0)
                        })?;
                let mut stmt = self.db.prepare_cached(SEARCH)?;
                let result = stmt
                    .query_map(params![terms.join(" AND "), count], |r| r.get(0))?
                    .take(500001)
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                ensure!(result.len() <= 500000, "Narrow the search");
                return Ok(result);
            }
            conditions.push("id IN (SELECT asset FROM search WHERE search MATCH ?)");
            args.push(terms.join(" AND "));
        }
        let ordering = if q.order == "name" {
            "name COLLATE NOCASE,id"
        } else {
            "added DESC,id DESC"
        };
        let sql = format!(
            "SELECT id FROM assets WHERE {} ORDER BY {ordering} LIMIT 500001",
            conditions.join(" AND ")
        );
        let ids = self
            .db
            .prepare_cached(&sql)?
            .query_map(params_from_iter(args), |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(
            ids.len() <= 500000,
            "Narrow the search to at most 500,000 matches"
        );
        Ok(ids)
    }

    pub fn page(&mut self, q: Query, start: usize, limit: usize) -> Result<Page> {
        ensure!(limit <= 160 && start <= i64::MAX as usize, "Invalid range");
        ensure!(matches!(q.order.as_str(), "added" | "name"), "Invalid sort");
        let ranked = q.ranked();
        let direct = q.format.is_empty()
            && q.text.is_empty()
            && (q.scope == "all" || (q.scope == "untagged" && q.order == "added"));
        let (total, ids) = if direct {
            let key = if q.scope == "all" { &q.order } else { &q.scope };
            let total =
                self.db
                    .query_row("SELECT total FROM counts WHERE scope=?", [&q.scope], |r| {
                        r.get(0)
                    })?;
            let ids = self
                .db
                .prepare_cached(RANGE)?
                .query_map(params![key, start, limit], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            (total, ids)
        } else {
            if self.view.as_ref().map(|(key, _)| key) != Some(&q) {
                let ids = self.matching(&q)?;
                self.view = Some((q, ids));
            }
            let ids = &self.view.as_ref().unwrap().1;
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
        let join = if ranked {
            "CROSS JOIN positions p ON p.ordering='added' AND p.pos=j.value CROSS JOIN assets a ON a.id=p.asset"
        } else {
            "CROSS JOIN assets a ON a.id=j.value"
        };
        let mut stmt = self.db.prepare_cached(&format!(
            "SELECT a.id,a.name,a.format,a.width,a.height,a.bytes,a.preview,f.asset IS NOT NULL
 FROM json_each(?) j {join} LEFT JOIN favorites f ON f.asset=a.id ORDER BY j.key"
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
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Page { total, items })
    }
    pub fn detail(&self, id: i64) -> Result<Detail> {
        let mut detail = self.db.prepare_cached(
            "SELECT a.created, a.modified, coalesce(m.description,''), coalesce(m.source,''), coalesce(r.stars,0)
             FROM assets a LEFT JOIN metadata m ON m.asset=a.id
             LEFT JOIN ratings r ON r.asset=a.id WHERE a.id=?"
        )?.query_row([id], |row| Ok(Detail {
            created: row.get(0)?,
            modified: row.get(1)?,
            description: row.get(2)?,
            source: row.get(3)?,
            stars: row.get(4)?,
            tags: vec![],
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
        if let Some(on) = favorite {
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
                tx.execute("INSERT OR REPLACE INTO ratings VALUES(?,?)", params![id, n])?;
            }
        }
        tx.commit()?;
        if favorite.is_some()
            && self
                .view
                .as_ref()
                .is_some_and(|(query, _)| query.scope == "favorites")
        {
            self.view = None;
        }
        Ok(())
    }
}
