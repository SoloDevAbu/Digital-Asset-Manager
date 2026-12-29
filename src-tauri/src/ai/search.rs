use super::index::VISION;
use crate::{
    catalog::{scope_conditions, Query},
    discovery,
};
use anyhow::{ensure, Result};
use rusqlite::{params, params_from_iter, types::Value as Sql, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::sync::OnceLock;

pub fn register() -> Result<()> {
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
fn hit(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id":r.get::<_,i64>(0)?, "name":r.get::<_,String>(1)?,
        "preview":r.get::<_,Option<i64>>(2)?, "score":r.get::<_,f64>(3)?
    }))
}

// A catalog can be much larger than the vector table. Read embeddings in
// primary key order and fetch names and thumbnails only for the winners.
// A provisional prefix and the remainder share one consistent WAL snapshot.
fn unfiltered(
    db: &Connection,
    id: i64,
    vector: &[u8],
    min: f64,
    limit: usize,
    progress: impl FnOnce(&[Value]),
) -> Result<Vec<Value>> {
    let tx = db.unchecked_transaction()?;
    let split = tx
        .query_row(
            "SELECT asset FROM ai_vectors ORDER BY asset LIMIT 1 OFFSET 8192",
            [],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let mut stmt = tx.prepare(&format!(
        "SELECT id,name,preview,score FROM (
            SELECT asset,1-vec_distance_cosine(vec_int8(embedding),vec_int8(?)) AS score
            FROM ai_vectors WHERE version={VISION} AND asset BETWEEN ? AND ? AND asset<>?
              AND asset NOT IN (SELECT id FROM assets WHERE trashed=1)
            ORDER BY score DESC, asset DESC LIMIT ?
        ) AS best CROSS JOIN assets ON id=best.asset WHERE score>=? ORDER BY score DESC,id DESC"
    ))?;
    let mut page = |lo: i64, hi: i64| -> Result<Vec<Value>> {
        let rows = stmt.query_map(params![vector, lo, hi, id, limit, min], hit)?;
        Ok(rows.collect::<Result<_, _>>()?)
    };
    let Some(split) = split else {
        return page(0, i64::MAX);
    };
    let mut first = page(0, split - 1)?;
    progress(&first);
    first.extend(page(split, i64::MAX)?);
    first.sort_by(|a, b| {
        b["score"]
            .as_f64()
            .unwrap()
            .total_cmp(&a["score"].as_f64().unwrap())
            .then_with(|| b["id"].as_i64().cmp(&a["id"].as_i64()))
    });
    first.truncate(limit);
    Ok(first)
}
pub fn rank(
    db: &Connection,
    mut q: Query,
    id: i64,
    vec: Vec<u8>,
    min: f64,
    skip: bool,
    limit: usize,
    progress: impl FnOnce(&[Value]),
) -> Result<Vec<Value>> {
    ensure!(
        vec.len() == 512 && (-1.0..=1.).contains(&min) && (1..=1000).contains(&limit),
        "Invalid search"
    );
    if q.scope == "all" && q.format.is_empty() && q.text.is_empty() && q.rules.is_none() && !skip {
        return unfiltered(db, id, &vec, min, limit, progress);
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
    let mut bind = vec![Sql::Blob(vec)];
    bind.extend(args.into_iter().map(Sql::Text));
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
        conditions.push("id NOT IN (SELECT b.asset FROM fingerprints a JOIN fingerprints b ON a.version=b.version WHERE a.asset=? AND a.version=? AND a.bits IS NOT NULL AND b.bits IS NOT NULL AND near_copy(a.bits,a.rgb,b.bits,b.rgb))");
        bind.extend([Sql::Integer(id), Sql::Integer(crate::similar::VERSION)]);
    }
    bind.extend([Sql::Integer(id), Sql::Integer(limit as i64), Sql::Real(min)]);
    let sql=format!("SELECT * FROM (SELECT id,name,preview,1-vec_distance_cosine(vec_int8(embedding),vec_int8(?)) AS score FROM ai_vectors v JOIN assets ON id=v.asset WHERE v.version={VISION} AND {} AND id<>? ORDER BY score DESC,id DESC LIMIT ?) WHERE score>=? ORDER BY score DESC,id DESC",conditions.join(" AND "));
    let mut stmt = db.prepare(&sql)?;
    let results = stmt.query_map(params_from_iter(bind), hit)?;
    Ok(results.collect::<Result<_, _>>()?)
}
