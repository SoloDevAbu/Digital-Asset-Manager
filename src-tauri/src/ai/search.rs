mod cosine;
use crate::{
    catalog::{scope_conditions, Query},
    discovery,
};
use anyhow::{ensure, Context, Result};
use cosine::{Cosine, Embedding};
use rusqlite::{params_from_iter, types::Value as Sql, Connection};
use serde_json::{json, Value};

// The old extension remains an independent test oracle.
#[cfg(test)]
pub fn register() -> Result<()> {
    use std::sync::OnceLock;
    static INIT: OnceLock<i32> = OnceLock::new();
    // sqlite-vec 0.1.9 exposes its statically linked SQLite extension entry
    // point without the callback signature. No dynamic loading is enabled.
    let rc = *INIT.get_or_init(|| unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )))
    });
    ensure!(rc == 0, "Vector runtime unavailable");
    Ok(())
}

// Stream the vector table directly for broad searches. A catalog can be
// much larger than the index, and the usual empty Trash needs just one probe.
fn candidates(
    db: &Connection,
    mut q: Query,
    id: i64,
    skip: bool,
) -> Result<(String, Vec<Sql>, bool)> {
    if q.scope == "all"
        && q.format.is_empty()
        && q.text.is_empty()
        && q.rules.is_none()
        && !(skip && id > 0)
    {
        let trash = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE trashed=1)",
            [],
            |r| r.get::<_, bool>(0),
        )?;
        let exclude = if trash {
            "asset NOT IN (SELECT id FROM assets WHERE trashed=1) AND "
        } else {
            ""
        };
        let sql = format!(
            "SELECT asset,embedding FROM ai_vectors
             WHERE {exclude}version=? AND asset<>? ORDER BY asset"
        );
        return Ok((sql, vec![], true));
    }
    let mut args = vec![];
    let mut conditions = scope_conditions(&q, &mut args)?;
    let plan;
    if !q.text.is_empty() || q.rules.is_some() {
        q.relevance = false;
        q.group = "ignore-order".into();
        plan = discovery::compile(db, &q)?;
        conditions.push(&plan.predicate);
        args.extend(plan.args);
    }
    let mut bind: Vec<_> = args.into_iter().map(Sql::Text).collect();
    if skip && id > 0 {
        db.create_scalar_function(
            "near_copy",
            4,
            rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC
                | rusqlite::functions::FunctionFlags::SQLITE_UTF8,
            |c| {
                Ok(crate::similar::near(
                    c.get(0)?,
                    c.get(1)?,
                    c.get(2)?,
                    c.get(3)?,
                ))
            },
        )?;
        conditions.push(
            "id NOT IN (
            SELECT b.asset FROM fingerprints a JOIN fingerprints b ON a.version=b.version
            WHERE a.asset=? AND a.version=? AND a.bits IS NOT NULL AND b.bits IS NOT NULL
              AND near_copy(a.bits,a.rgb,b.bits,b.rgb)
        )",
        );
        bind.extend([Sql::Integer(id), Sql::Integer(crate::similar::VERSION)]);
    }

    let sql = format!(
        "SELECT v.asset,v.embedding FROM ai_vectors v JOIN assets ON id=v.asset
        WHERE {} AND v.version=? AND id<>?",
        conditions.join(" AND ")
    );
    Ok((sql, bind, false))
}

// Keep at most two pages of scores. Partitioning on overflow retains the
// exact top K even on long runs of ties, without shifting K entries per row.
struct Hit {
    id: i64,
    score: f64,
}
impl Hit {
    fn best_first(&self, other: &Self) -> std::cmp::Ordering {
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| other.id.cmp(&self.id))
    }
}
fn render(db: &Connection, hits: &mut [Hit], limit: usize) -> Result<Vec<Value>> {
    hits.sort_unstable_by(Hit::best_first);
    let mut detail = db.prepare("SELECT name,preview FROM assets WHERE id=?")?;
    hits.iter()
        .take(limit)
        .map(|hit| {
            Ok(detail.query_row([hit.id], |row| {
                Ok(json!({
                    "id":hit.id,"name":row.get::<_,String>(0)?,
                    "preview":row.get::<_,Option<i64>>(1)?,"score":hit.score
                }))
            })?)
        })
        .collect()
}

pub fn rank(
    db: &Connection,
    version: i64,
    q: Query,
    id: i64,
    vec: Vec<u8>,
    min: f64,
    skip: bool,
    limit: usize,
    progress: impl FnOnce(&[Value]),
) -> Result<Vec<Value>> {
    ensure!(
        version > 0 && (-1.0..=1.).contains(&min) && (1..=1000).contains(&limit),
        "Invalid search"
    );
    let query: &Embedding = vec
        .as_slice()
        .try_into()
        .context("Invalid query embedding")?;
    let cosine = Cosine::new(query);
    // One WAL snapshot covers filters, provisional results and final names.
    let tx = db.unchecked_transaction()?;
    let (sql, mut bind, broad) = candidates(&tx, q, id, skip)?;
    bind.extend([Sql::Integer(version), Sql::Integer(id)]);
    let mut stmt = tx.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(bind))?;
    let mut best = Vec::with_capacity(2 * limit);
    let mut floor = min;
    let mut progress = Some(progress);
    let mut seen = 0usize;
    while let Some(row) = rows.next()? {
        if broad && seen == 8192 {
            if let Some(send) = progress.take() {
                send(&render(&tx, &mut best, limit)?);
            }
        }
        seen += 1;
        let bytes: &Embedding = row
            .get_ref(1)?
            .as_blob()?
            .try_into()
            .context("Invalid stored embedding")?;
        let score = cosine.score(bytes);
        // As in SQLite, an undefined cosine (zero norm) cannot match.
        if score >= floor {
            best.push(Hit {
                id: row.get(0)?,
                score,
            });
            if best.len() == 2 * limit {
                let (_, last, _) = best.select_nth_unstable_by(limit - 1, Hit::best_first);
                floor = last.score;
                best.truncate(limit);
            }
        }
    }
    render(&tx, &mut best, limit)
}
