use super::*;
use crate::{catalog::Query, organization};
use index::VISION;
use rusqlite::{params, Connection};

fn seed(db: &Connection, n: usize) -> Result<()> {
    db.execute_batch(&format!("BEGIN; WITH RECURSIVE numbers(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM numbers WHERE x<{n})
 INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) SELECT x,'Clip '||x,'originals/'||x,'JPG',200,300,256,1000001-x,123,123 FROM numbers;
 INSERT INTO positions SELECT 'added',id-1,id FROM assets;
 INSERT INTO positions SELECT 'untagged',id-1,id FROM assets;
 INSERT INTO search(rowid,name,asset) SELECT id,name,id FROM assets;
 UPDATE counts SET total={n} WHERE scope IN ('untagged','all');
 INSERT INTO managed SELECT id,'hash'||id,'jpg','image/jpeg','ready' FROM assets; COMMIT;"))?;
    Ok(())
}
fn query(text: &str) -> Query {
    Query {
        scope: "all".into(),
        text: text.into(),
        order: "added".into(),
        ..Default::default()
    }
}
#[test]
fn offline_isolated_derived_data() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "A")?;
    let other = library::create(tmp.path(), "B")?;
    seed(&l.db, 3)?;
    assert_eq!(index::pending(&l.db, VISION, 0, 0, true, true)?.len(), 3);
    let v = vec![1; 512];
    for (id, x) in [(1, 1), (2, 2), (3, 255)] {
        index::store(
            &mut l.db,
            VISION,
            id,
            &format!("hash{id}"),
            Some((vec![x; 512], vec![("Coffee".into(), 0.44)])),
        )?;
    }
    let hits = search::rank(
        &l.db,
        VISION,
        query("type:image"),
        1,
        v.clone(),
        0.2,
        false,
        8,
        |_| {},
    )?;
    assert_eq!(
        search::rank(
            &l.db,
            VISION,
            query(""),
            1,
            v.clone(),
            0.2,
            false,
            8,
            |_| {}
        )?,
        hits
    );
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["id"], 2);
    assert!(search::rank(&other.db, VISION, query(""), 0, v, 0., false, 8, |_| {})?.is_empty());
    assert!(index::save_ocr(&mut l.db, 1, "wrong", Some("Sign up"), None).is_err());
    index::save_ocr(&mut l.db, 1, "hash1", Some("Sign up"), Some(95.))?;
    assert_eq!(l.page(query("ocr:\"Sign up\""), 0, 12)?.total, 1);
    assert_eq!(index::pending(&l.db, VISION, 0, 0, true, true)?.len(), 2);
    let apply = |db: &mut Connection, action: &str| {
        organization::write(
            db,
            &organization::Request {
                action: action.into(),
                kind: "tag".into(),
                description: "Coffee".into(),
                name: "Cafe".into(),
                ..Default::default()
            },
            &[1, 2],
            None,
            |_| Ok(()),
        )
    };
    apply(&mut l.db, "aiAccept")?;
    assert!(apply(&mut l.db, "aiAccept").is_err());
    assert_eq!(l.page(query("tag:Cafe"), 0, 12)?.total, 2);
    apply(&mut l.db, "undo")?;
    assert_eq!(l.page(query("tag:Cafe"), 0, 12)?.total, 0);
    apply(&mut l.db, "redo")?;
    l.db.execute("UPDATE ai_suggestions SET decision='' WHERE asset=3", [])?;
    assert!(index::details(&l.db, VISION, 0, "")?["items"]
        .as_array()
        .unwrap()
        .is_empty());
    l.db.execute("DELETE FROM managed WHERE asset=1", [])?;
    assert_eq!(l.page(query("ocr:\"Sign up\""), 0, 12)?.total, 0);
    assert_eq!(index::counts(&l.db, VISION)?["vision"], 2);
    index::clear(&mut l.db, "all")?;
    assert_eq!(index::counts(&l.db, VISION)?["vision"], 0);
    assert_eq!(l.page(query("tag:Cafe"), 0, 12)?.total, 2);
    let a = Manager::default();
    assert!(!a.valid(0));
    a.enabled.store(true, SeqCst);
    assert!(a.valid(0));
    a.reset();
    assert!(!a.valid(0));
    Ok(())
}
#[test]
fn original_only_documents_are_searchable_but_never_embedded() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut lib = library::create(tmp.path(), "Reading")?;
    seed(&lib.db, 2)?;
    lib.db.execute_batch("UPDATE managed SET ext='pdf',mime='application/pdf',status='original only' WHERE asset=1; UPDATE managed SET status='original only' WHERE asset=2")?;
    let items = index::pending(&lib.db, VISION, 0, 0, true, true)?;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["pdf"], true);
    assert_eq!(items[0]["vision"], false);
    assert_eq!(index::counts(&lib.db, VISION)?["total"], 1);
    assert!(index::check(&lib.db, 1, "hash1", false).is_err());
    index::save_ocr(&mut lib.db, 1, "hash1", Some("Invoice"), None)?;
    assert_eq!(lib.page(query("ocr:Invoice"), 0, 10)?.total, 1);
    assert!(index::pending(&lib.db, VISION, 0, 0, true, true)?.is_empty());
    lib.db
        .execute("UPDATE managed SET digest='updated' WHERE asset=1", [])?;
    assert_eq!(lib.page(query("ocr:Invoice"), 0, 10)?.total, 0);
    assert_eq!(index::pending(&lib.db, VISION, 0, 0, false, true)?.len(), 1);
    Ok(())
}

#[test]
fn upgrade_preserves_ocr_and_decisions_but_refreshes_failures_and_suggestions() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "Upgrade")?;
    seed(&l.db, 2)?;
    index::save_ocr(&mut l.db, 1, "hash1", Some("Invoice"), Some(88.))?;
    index::save_ocr(&mut l.db, 2, "hash2", None, None)?;
    l.db.execute(
        "UPDATE ai_ocr SET version=CASE WHEN version>0 THEN 1 ELSE -1 END",
        [],
    )?;
    let pending = index::pending(&l.db, VISION, 0, 0, false, true)?;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0]["id"], 2);
    assert_eq!(index::counts(&l.db, VISION)?["ocr"], 1);
    assert_eq!(
        index::details(&l.db, VISION, 1, "")?["text"]["body"],
        "Invoice"
    );
    assert_eq!(l.page(query("ocr:Invoice"), 0, 10)?.total, 1);
    index::save_ocr(&mut l.db, 2, "hash2", None, None)?;
    assert!(index::pending(&l.db, VISION, 0, 0, false, true)?.is_empty());
    assert_eq!(index::counts(&l.db, VISION)?["errors"][1], 1);
    assert_eq!(
        index::pending(&l.db, VISION, 0, 1, false, true)?[0]["ocr"],
        true
    );
    index::save_ocr(&mut l.db, 1, "hash1", Some("Receipt"), None)?;
    assert_eq!(l.page(query("ocr:Invoice"), 0, 10)?.total, 0);
    assert_eq!(l.page(query("ocr:Receipt"), 0, 10)?.total, 1);

    let scores = |candidate: &str| {
        Some((
            vec![1; 512],
            vec![("Rejected".to_string(), 0.5), (candidate.to_string(), 0.4)],
        ))
    };
    index::store(&mut l.db, VISION, 1, "hash1", scores("Old"))?;
    l.db.execute(
        "UPDATE ai_suggestions SET decision='' WHERE label='Rejected'",
        [],
    )?;
    let compact = index::COMPACT;
    assert_eq!(index::details(&l.db, compact, 0, "")?["items"], json!([]));
    assert_eq!(index::details(&l.db, compact, 1, "")?["items"], json!([]));
    let fresh = index::store(&mut l.db, compact, 1, "hash1", scores("New"))?;
    assert_eq!(fresh.len(), 1);
    assert_eq!(fresh[0].0, "New");
    assert_eq!(index::details(&l.db, VISION, 0, "")?["items"], json!([]));
    assert_eq!(
        index::details(&l.db, compact, 0, "")?["items"][0]["label"],
        "New"
    );
    assert_eq!(
        index::details(&l.db, compact, 1, "Rejected")?["items"][0]["decision"],
        ""
    );
    assert_eq!(
        index::details(&l.db, compact, 1, "Old")?["items"],
        json!([])
    );
    Ok(())
}

#[test]
fn pending_page_uses_managed_order_and_no_temp_sort() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let lib = library::create(tmp.path(), "Page")?;
    seed(&lib.db, 100)?;
    for id in [0, 75] {
        let mut explain = lib
            .db
            .prepare(&format!("EXPLAIN QUERY PLAN {}", index::pending_sql(id)))?;
        let steps = explain
            .query_map(params![true, true, VISION, index::OCR, id, 0], |r| {
                r.get::<_, String>(3)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert!(
            steps[0].contains("SEARCH m USING INTEGER PRIMARY KEY"),
            "{steps:?}"
        );
        assert!(
            !steps.iter().any(|x| x.contains("TEMP B-TREE")),
            "{steps:?}"
        );
    }
    let page = index::pending(&lib.db, VISION, 32, 0, true, true)?;
    assert_eq!(page.len(), 32);
    assert_eq!(page[0]["id"], 33);
    assert_eq!(page[31]["id"], 64);
    assert_eq!(
        index::pending(&lib.db, VISION, 0, 75, true, true)?[0]["id"],
        75
    );
    Ok(())
}

#[test]
fn migration_rollback() -> Result<()> {
    let db = Connection::open_in_memory()?;
    db.execute_batch("PRAGMA user_version=11; CREATE TABLE ai_suggestions(bad);")?;
    {
        let tx = db.unchecked_transaction()?;
        assert!(tx
            .execute_batch(include_str!("../../migrations/012.sql"))
            .is_err());
    }
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))?,
        11
    );
    assert!(db.prepare("SELECT * FROM ai_vectors").is_err());
    Ok(())
}
fn synthetic(bits: &mut u64) -> [u8; 512] {
    std::array::from_fn(|_| {
        *bits = bits.wrapping_mul(6364136223846793005).wrapping_add(1);
        (*bits >> 56) as u8
    })
}

// Independent oracle using the Phase 14 extension and SQL ordering.
fn reference(db: &Connection, vector: &[u8], min: f64, limit: usize) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT id,name,preview,score FROM (
          SELECT asset,1-vec_distance_cosine(vec_int8(embedding),vec_int8(?)) AS score
          FROM ai_vectors WHERE version=? AND asset NOT IN (SELECT id FROM assets WHERE trashed=1)
          ORDER BY score DESC,asset DESC LIMIT ?
        ) AS best CROSS JOIN assets ON id=best.asset WHERE score>=? ORDER BY score DESC,id DESC",
    )?;
    let rows = stmt.query_map(params![vector, VISION, limit, min], |row| {
        Ok(json!({
            "id":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,
            "preview":row.get::<_,Option<i64>>(2)?,"score":row.get::<_,f64>(3)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[test]
fn exact_rank_matches_sqlite_vec() -> Result<()> {
    search::register()?;
    let tmp = tempfile::tempdir()?;
    let l = library::create(tmp.path(), "Exact")?;
    seed(&l.db, 208)?;
    let mut bits = 13;
    let mut stmt = l.db.prepare("INSERT INTO ai_vectors VALUES(?,1,?)")?;
    for id in 1..=208 {
        let row = match id {
            1 => [0; 512],
            2 => [128; 512],
            3..=55 => [127; 512],
            _ => synthetic(&mut bits),
        };
        stmt.execute(params![id, &row[..]])?;
    }
    l.db.execute("UPDATE assets SET trashed=1 WHERE id=55", [])?;
    for v in [[0; 512], [128; 512], [127; 512], synthetic(&mut bits)] {
        for (min, k) in [(-1., 1), (0., 10), (1., 40), (-1., 100), (-1., 1000)] {
            let expected = reference(&l.db, &v, min, k)?;
            for q in [query(""), query("type:image")] {
                assert_eq!(
                    search::rank(&l.db, VISION, q, 0, v.to_vec(), min, false, k, |_| {})?,
                    expected
                );
            }
        }
    }
    Ok(())
}

#[test]
fn scoped_similarity_respects_duplicates_trash_and_model() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "Versions")?;
    seed(&l.db, 6)?;
    l.db.execute_batch(
        "INSERT INTO favorites VALUES(2),(3),(4);
        UPDATE assets SET trashed=1 WHERE id=4;
        INSERT INTO ai_vectors SELECT id,1,zeroblob(512) FROM assets;
        UPDATE ai_vectors SET version=-1,embedding=NULL WHERE asset=5;",
    )?;
    l.db.execute(
        "UPDATE ai_vectors SET embedding=? WHERE version=1",
        [vec![1u8; 512]],
    )?;
    l.db.execute(
        "UPDATE ai_vectors SET version=? WHERE asset=6",
        [index::COMPACT],
    )?;
    l.db.execute(
        "INSERT INTO fingerprints SELECT id,?,'v1',zeroblob(16),0 FROM assets WHERE id IN (1,3)",
        [crate::similar::VERSION],
    )?;
    let ids = |q, version, skip| -> Result<Vec<i64>> {
        Ok(
            search::rank(&l.db, version, q, 1, vec![1; 512], 0.99, skip, 10, |_| {})?
                .iter()
                .map(|h| h["id"].as_i64().unwrap())
                .collect(),
        )
    };
    let mut q = query("type:image");
    q.scope = "favorites".into();
    q.format = "JPG".into();
    q.rules = Some(serde_json::from_value(
        json!({"field":"width","op":"gt","value":"100"}),
    )?);
    assert_eq!(ids(q.clone(), VISION, false)?, [3, 2]);
    assert_eq!(ids(q, VISION, true)?, [2]);
    assert_eq!(
        ids(
            Query {
                scope: "trash".into(),
                ..query("")
            },
            VISION,
            false
        )?,
        [4]
    );
    assert_eq!(ids(query(""), VISION, false)?, [3, 2]);
    assert_eq!(ids(query(""), index::COMPACT, false)?, [6]);
    l.db.execute("UPDATE assets SET trashed=0 WHERE id=4", [])?;
    assert_eq!(ids(query(""), VISION, true)?, [4, 2]);
    l.db.execute("UPDATE managed SET digest='new' WHERE asset=4", [])?;
    assert_eq!(ids(query(""), VISION, true)?, [2]);
    assert_eq!(index::pending(&l.db, VISION, 0, 0, true, false)?.len(), 2);
    index::store(
        &mut l.db,
        index::COMPACT,
        2,
        "hash2",
        Some((vec![2; 512], vec![])),
    )?;
    assert_eq!(index::counts(&l.db, index::COMPACT)?["vision"], 2);
    assert_eq!(index::counts(&l.db, VISION)?["vision"], 2);
    Ok(())
}

#[test]
fn snapshot_interrupt_and_rebuild() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "Snapshot")?;
    seed(&l.db, 8300)?;
    l.db.execute(
        "INSERT INTO ai_vectors SELECT id,1,? FROM assets",
        [vec![1u8; 512]],
    )?;
    let cancel = Arc::new(AtomicBool::new(false));
    let signal = cancel.clone();
    l.db.progress_handler(100, Some(move || signal.load(SeqCst)))?;
    let broad = |db: &rusqlite::Connection, progress: &mut dyn FnMut(&[Value])| {
        search::rank(
            db,
            VISION,
            query(""),
            0,
            vec![1; 512],
            0.,
            false,
            10,
            progress,
        )
    };
    let result = broad(&l.db, &mut |hits| {
        assert_eq!(hits[0]["id"], 8192);
        cancel.store(true, SeqCst);
    });
    assert!(cancel.load(SeqCst));
    let error = result.unwrap_err().downcast::<rusqlite::Error>()?;
    assert_eq!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::OperationInterrupted)
    );
    l.db.progress_handler(0, None::<fn() -> bool>)?;
    assert!(l.db.is_autocommit());
    let writer = library::writer(&l.root)?;
    let result = broad(&l.db, &mut |_| {
        writer
            .execute("UPDATE assets SET trashed=1 WHERE id=8300", [])
            .unwrap();
    })?;
    assert_eq!(result[0]["id"], 8300);
    assert_eq!(broad(&l.db, &mut |_| {})?[0]["id"], 8299);
    index::clear(&mut l.db, "vision")?;
    index::store(&mut l.db, VISION, 1, "hash1", Some((vec![1; 512], vec![])))?;
    drop(writer);
    let root = l.root.clone();
    drop(l);
    let l = library::open(&root)?;
    let hits = search::rank(
        &l.db,
        VISION,
        query(""),
        0,
        vec![1; 512],
        0.,
        false,
        1000,
        |_| {},
    )?;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["id"], 1);
    Ok(())
}

#[test]
#[ignore = "disk-backed synthetic scaling, no ML quality claims"]
fn vector_profile() -> Result<()> {
    search::register()?;
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "Scale")?;
    seed(&l.db, 500000)?;
    let usage = |db: &Connection| {
        db.query_row(
            "SELECT page_count * page_size FROM pragma_page_count,pragma_page_size",
            [],
            |r| r.get::<_, i64>(0),
        )
    };
    l.db.execute(
        "INSERT INTO favorites SELECT id FROM assets WHERE id%100=0",
        [],
    )?;
    let base = usage(&l.db)?;
    let mut start = 1;
    let mut bits = 8745u64;
    for count in [10000, 100000, 500000] {
        let build = std::time::Instant::now();
        let tx = l.db.transaction()?;
        {
            let mut stmt = tx.prepare("INSERT INTO ai_vectors VALUES(?,1,?)")?;
            for i in start..=count {
                stmt.execute(params![i, &synthetic(&mut bits)[..]])?;
            }
        }
        tx.commit()?;
        let incremental = build.elapsed();
        // Cold SQLite connection, warm OS pages. Avoid dropping system
        // caches. Keep the original five top-80 probes below unchanged.
        let cold = std::time::Instant::now();
        let reopened = library::writer(&l.root)?;
        let direction = synthetic(&mut (bits ^ 0x53ae)).to_vec();
        let first = search::rank(
            &reopened,
            VISION,
            query(""),
            0,
            direction.clone(),
            0.,
            false,
            80,
            |_| {},
        )?;
        let elapsed = cold.elapsed();
        let warm = std::time::Instant::now();
        let second = search::rank(
            &reopened,
            VISION,
            query(""),
            0,
            direction.clone(),
            0.,
            false,
            80,
            |_| {},
        )?;
        println!(
            "Reopened n={count} first={elapsed:?} repeated={:?}",
            warm.elapsed()
        );
        assert_eq!(first, second);
        assert_eq!(first, reference(&reopened, &direction, 0., 80)?);
        drop(reopened);
        let mut totals = vec![];
        let mut prefix = vec![];
        let mut filtered = vec![];
        let mut baseline = vec![];
        for i in 1..=5 {
            let v = vec![i; 512];
            let t = std::time::Instant::now();
            let hits = search::rank(
                &l.db,
                VISION,
                query(""),
                0,
                v.clone(),
                0.,
                false,
                80,
                |items| {
                    prefix.push(t.elapsed());
                    assert_eq!(items.len(), 80);
                },
            )?;
            totals.push(t.elapsed());
            assert_eq!(hits.len(), 80);
            let t = std::time::Instant::now();
            let expected = reference(&l.db, &v, 0., 80)?;
            baseline.push(t.elapsed());
            assert_eq!(hits, expected);
            let t = std::time::Instant::now();
            let q = Query {
                scope: "favorites".into(),
                ..query("")
            };
            let favorites = search::rank(&l.db, VISION, q, 0, v, -1., false, 80, |_| {})?;
            filtered.push(t.elapsed());
            assert_eq!(favorites.len(), 80);
            assert!(favorites
                .iter()
                .all(|hit| hit["id"].as_i64().unwrap() % 100 == 0));
        }
        for times in [&mut totals, &mut prefix, &mut baseline, &mut filtered] {
            times.sort_unstable();
        }
        println!("Synthetic INT8 n={count} bytes={} append={incremental:?} provisional={:?} median={:?} all={totals:?} sqlite_vec={:?} favorites={:?}",
            usage(&l.db)?-base,prefix[2],totals[2],baseline[2],filtered[2]);
        start = count + 1;
    }
    Ok(())
}
