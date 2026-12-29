use super::*;
use crate::{catalog::Query, organization};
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
    search::register()?;
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "A")?;
    let other = library::create(tmp.path(), "B")?;
    seed(&l.db, 3)?;
    assert_eq!(index::pending(&l.db, 0, 0, true, true)?.len(), 3);
    let v = vec![1; 512];
    for (id, x) in [(1, 1), (2, 2), (3, 255)] {
        index::store(
            &mut l.db,
            id,
            &format!("hash{id}"),
            Some((vec![x; 512], vec![("Coffee".into(), 0.44)])),
        )?;
    }
    let hits = search::rank(
        &l.db,
        query("type:image"),
        1,
        v.clone(),
        0.2,
        false,
        8,
        |_| {},
    )?;
    assert_eq!(
        search::rank(&l.db, query(""), 1, v.clone(), 0.2, false, 8, |_| {})?,
        hits
    );
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["id"], 2);
    assert!(search::rank(&other.db, query(""), 0, v, 0., false, 8, |_| {})?.is_empty());
    assert!(index::save_ocr(&mut l.db, 1, "wrong", Some("Sign up"), None).is_err());
    index::save_ocr(&mut l.db, 1, "hash1", Some("Sign up"), Some(95.))?;
    assert_eq!(l.page(query("ocr:\"Sign up\""), 0, 12)?.total, 1);
    assert_eq!(index::pending(&l.db, 0, 0, true, true)?.len(), 2);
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
    assert!(index::details(&l.db, 0, "")?["items"]
        .as_array()
        .unwrap()
        .is_empty());
    l.db.execute("DELETE FROM managed WHERE asset=1", [])?;
    assert_eq!(l.page(query("ocr:\"Sign up\""), 0, 12)?.total, 0);
    assert_eq!(index::counts(&l.db)?["vision"], 2);
    index::clear(&mut l.db, "all")?;
    assert_eq!(index::counts(&l.db)?["vision"], 0);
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
    let items = index::pending(&lib.db, 0, 0, true, true)?;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["pdf"], true);
    assert_eq!(items[0]["vision"], false);
    assert_eq!(index::counts(&lib.db)?["total"], 1);
    assert!(index::check(&lib.db, 1, "hash1", false).is_err());
    index::save_ocr(&mut lib.db, 1, "hash1", Some("Invoice"), None)?;
    assert_eq!(lib.page(query("ocr:Invoice"), 0, 10)?.total, 1);
    assert!(index::pending(&lib.db, 0, 0, true, true)?.is_empty());
    lib.db
        .execute("UPDATE managed SET digest='updated' WHERE asset=1", [])?;
    assert_eq!(lib.page(query("ocr:Invoice"), 0, 10)?.total, 0);
    assert_eq!(index::pending(&lib.db, 0, 0, false, true)?.len(), 1);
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
    let base = usage(&l.db)?;
    let mut start = 1;
    let mut bits = 8745u64;
    for count in [10000, 100000, 500000] {
        let tx = l.db.transaction()?;
        {
            let mut stmt = tx.prepare("INSERT INTO ai_vectors VALUES(?,1,?)")?;
            let mut vector = [0u8; 512];
            for i in start..=count {
                for x in &mut vector {
                    bits = bits.wrapping_mul(6364136223846793005).wrapping_add(1);
                    *x = (bits >> 56) as u8;
                }
                stmt.execute(params![i, &vector[..]])?;
            }
        }
        tx.commit()?;
        let mut times = vec![];
        for i in 1..=5 {
            let t = std::time::Instant::now();
            assert_eq!(
                search::rank(
                    &l.db,
                    query(""),
                    0,
                    vec![i; 512],
                    0.,
                    false,
                    80,
                    |items| assert_eq!(items.len(), 80)
                )?
                .len(),
                80
            );
            times.push(t.elapsed().as_millis());
        }
        times.sort();
        println!(
            "Synthetic INT8 n={count} bytes={} median={}ms all={times:?}",
            usage(&l.db)? - base,
            times[2]
        );
        start = count + 1;
    }
    Ok(())
}
