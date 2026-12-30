use super::worker::Scores;
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

// Changing the checkpoint, tokenizer, preprocessing or storage requires a new version.
pub const VISION: i64 = 1;
pub const COMPACT: i64 = 2;
// Keep successful English v1 text searchable. New preprocessing is used
// on fresh pages, failed legacy scans and explicit reprocessing only.
pub const OCR: i64 = 2;

// Import marks PDFs "original only" because they do not have raster
// thumbnails. They are valid OCR inputs, never vision inputs.
// Drive the ordered keyset from managed.asset. Starting with assets can
// scan even an unmanaged catalog and sort all matches for a 32-row page.
const ELIGIBLE: &str = " FROM managed m CROSS JOIN assets a ON a.id=m.asset
 LEFT JOIN ai_vectors v ON v.asset=m.asset LEFT JOIN ai_ocr o ON o.asset=m.asset
 WHERE a.trashed=0 AND ((m.status='ready' AND m.mime LIKE 'image/%') OR (m.mime='application/pdf' AND m.status IN ('ready','original only')))";

pub(super) fn pending_sql(id: i64) -> String {
    let scope = if id > 0 { "m.asset=?5" } else { "?5=0" };
    format!("SELECT m.asset,m.digest,m.mime='application/pdf',?1 AND m.mime LIKE 'image/%' AND (?5>0 OR coalesce(abs(v.version),0)<>?3),?2 AND (?5>0 OR coalesce(o.version,0) NOT IN (1,?4,-?4))
 {ELIGIBLE} AND m.asset>?6 AND {scope}
 AND ((?1 AND m.mime LIKE 'image/%' AND (?5>0 OR coalesce(abs(v.version),0)<>?3)) OR (?2 AND (?5>0 OR coalesce(o.version,0) NOT IN (1,?4,-?4))))
 ORDER BY m.asset LIMIT 32")
}

pub fn pending(
    db: &Connection,
    version: i64,
    after: i64,
    id: i64,
    vision: bool,
    ocr: bool,
) -> Result<Vec<Value>> {
    let sql = pending_sql(id);
    let mut statement = db.prepare(&sql)?;
    let rows=statement.query_map(params![vision,ocr,version,OCR,id,after],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"digest":r.get::<_,String>(1)?,"pdf":r.get::<_,bool>(2)?,"vision":r.get::<_,bool>(3)?,"ocr":r.get::<_,bool>(4)?})))?;
    Ok(rows.collect::<Result<_, _>>()?)
}
pub fn counts(db: &Connection, version: i64) -> Result<Value> {
    Ok(db.query_row(&format!("SELECT count(*),count(*) FILTER(WHERE m.mime LIKE 'image/%'),count(*) FILTER(WHERE v.version=?1),count(*) FILTER(WHERE o.version IN (1,?2)),count(*) FILTER(WHERE v.version=-?1),count(*) FILTER(WHERE o.version=-?2),total(o.bytes)+total(length(v.embedding)) {ELIGIBLE}"),params![version,OCR],|r|Ok(json!({"total":r.get::<_,i64>(0)?,"images":r.get::<_,i64>(1)?,"vision":r.get::<_,i64>(2)?,"ocr":r.get::<_,i64>(3)?,"errors":[r.get::<_,i64>(4)?,r.get::<_,i64>(5)?],"bytes":r.get::<_,f64>(6)?})))?)
}
pub fn check(db: &Connection, id: i64, digest: &str, pdf: bool) -> Result<()> {
    ensure!(db.query_row("SELECT EXISTS(SELECT 1 FROM managed m JOIN assets a ON a.id=m.asset WHERE m.asset=? AND m.digest=? AND a.trashed=0 AND ((m.status='ready' AND m.mime LIKE 'image/%') OR (? AND m.mime='application/pdf' AND m.status IN ('ready','original only'))))",params![id,digest,pdf],|r|r.get::<_,bool>(0))?,"Asset changed");
    Ok(())
}
pub fn store(
    db: &mut Connection,
    version: i64,
    id: i64,
    digest: &str,
    result: Option<(Vec<u8>, Scores)>,
) -> Result<Scores> {
    let tx = db.transaction()?;
    check(&tx, id, digest, false)?;
    let (embedding, scores) = result.map_or((None, vec![]), |(v, s)| (Some(v), s));
    tx.execute("INSERT INTO ai_vectors VALUES(?,?,?) ON CONFLICT(asset) DO UPDATE SET version=excluded.version,embedding=excluded.embedding",params![id,if embedding.is_some(){version}else{-version},embedding])?;
    tx.execute(
        "DELETE FROM ai_suggestions WHERE asset=? AND decision IS NULL",
        [id],
    )?;
    let mut fresh = vec![];
    for (label, score) in scores {
        if tx.execute(
            "INSERT OR IGNORE INTO ai_suggestions VALUES(?,?,?,NULL)",
            params![id, label, score],
        )? == 1
        {
            fresh.push((label, score));
        }
    }
    tx.commit()?;
    Ok(fresh)
}
pub fn save_ocr(
    db: &mut Connection,
    id: i64,
    digest: &str,
    text: Option<&str>,
    confidence: Option<f64>,
) -> Result<()> {
    let tx = db.transaction()?;
    check(&tx, id, digest, true)?;
    ensure!(
        text.is_none_or(|s| s.len() <= 1_048_576 && !s.contains('\0'))
            && confidence.is_none_or(|n| (0.0..=100.).contains(&n)),
        "Invalid OCR result"
    );
    tx.execute("DELETE FROM ai_ocr WHERE asset=?", [id])?;
    tx.execute(
        "INSERT INTO ai_ocr VALUES(?,?,?,?)",
        params![
            id,
            if text.is_some() { OCR } else { -OCR },
            confidence,
            text.map_or(0, str::len)
        ],
    )?;
    if let Some(text) = text {
        tx.execute(
            "INSERT INTO ai_text(rowid,body) VALUES(?,?)",
            params![id, text],
        )?;
        tx.execute(
            "UPDATE preferences SET value=value+1 WHERE key='color_epoch'",
            [],
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub fn details(db: &Connection, version: i64, id: i64, label: &str) -> Result<Value> {
    let scope = if id > 0 {
        "s.asset=?2"
    } else {
        "s.decision IS NULL AND ?2=0"
    };
    let mut q=db.prepare(&format!("SELECT s.asset,a.name,a.preview,s.label,s.score,s.decision FROM ai_suggestions s JOIN assets a ON a.id=s.asset JOIN ai_vectors v ON v.asset=s.asset WHERE a.trashed=0 AND v.version=? AND {scope} AND (?3='' OR s.label=?3) ORDER BY s.asset DESC,s.score DESC LIMIT 100"))?;
    let items=q.query_map(params![version,id,label],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"preview":r.get::<_,Option<i64>>(2)?,"label":r.get::<_,String>(3)?,"score":r.get::<_,f64>(4)?,"decision":r.get::<_,Option<String>>(5)?})))?.collect::<Result<Vec<_>,_>>()?;
    let text=db.query_row("SELECT t.body,o.confidence FROM ai_ocr o JOIN ai_text t ON t.rowid=o.asset WHERE o.asset=? AND o.version IN (1,?)",params![id,OCR],|r|Ok(json!({"body":r.get::<_,String>(0)?,"confidence":r.get::<_,Option<f64>>(1)?}))).optional()?;
    Ok(json!({"items":items,"text":text}))
}
pub fn clear(db: &mut Connection, kind: &str) -> Result<()> {
    let tx = db.transaction()?;
    if kind != "ocr" {
        tx.execute("DELETE FROM ai_vectors", [])?;
    }
    if kind != "vision" {
        tx.execute("DELETE FROM ai_ocr", [])?;
        tx.execute("DELETE FROM ai_text", [])?;
    }
    tx.commit()?;
    Ok(())
}
