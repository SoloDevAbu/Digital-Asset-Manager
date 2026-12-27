use super::*;
use crate::library;
fn run(lib: &mut Library, r: Value) -> Result<Value> {
    command(lib, serde_json::from_value(r)?)
}
fn item(i: usize) -> Value {
    json!({"kind":"note","uid":format!("item{i}"),"x":i%100*250,"y":i/100*190,"w":220,"h":160,"angle":12,"layer":i,"text":"A study of proportion"})
}
fn save(id: &Value, version: i64, changes: Value) -> Value {
    json!({"action":"save","id":id,"expected":version,"color":"#fffaaa","data":{"view":{"k":2},"content":true,"changes":changes}})
}
#[test]
fn lifecycle_and_recovery() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut l = library::create(temp.path(), "Design")?;
    let root = l.root.clone();
    let photo = temp.path().join("Source.jpg");
    let bytes = include_bytes!("../../../tests/fixtures/0.jpg");
    std::fs::write(&photo, bytes)?;
    let report = crate::import::run(
        &root,
        crate::import::Sources::Paths(vec![photo.clone()]),
        1,
        &Default::default(),
        |_| {},
    )?;
    assert_eq!(report.imported, 1);
    let asset =
        l.db.query_row("SELECT id FROM assets", [], |r| r.get::<_, i64>(0))?;
    let id = run(&mut l, json!({"action":"create","name":"Study"}))?;
    let mut v = item(1);
    v["kind"] = "asset".into();
    v["asset"] = asset.into();
    let valid = save(&id, 0, json!([v, item(2)]));
    assert_eq!(run(&mut l, valid.clone())?, 1);
    assert!(run(&mut l, valid).is_err());
    assert!(run(&mut l, save(&id, 1, json!(["item1", {}]))).is_err());
    drop(l);
    let mut l = library::open(&root)?;
    let board = run(&mut l, json!({"action":"open","id":id}))?;
    assert_eq!(board["objects"].as_array().unwrap().len(), 2);
    assert_eq!(board["revision"], 1);
    let copy = run(&mut l, json!({"action":"duplicate","id":id,"name":"Copy"}))?;
    run(&mut l, json!({"action":"remove","id":id}))?;
    assert_eq!(run(&mut l, json!({"action":"list"}))?[0]["count"], 2);
    assert_eq!(std::fs::read(&photo)?, bytes);
    assert_eq!(
        std::fs::read(crate::storage::managed(&root, &l.db, asset)?)?,
        bytes
    );
    l.db.execute("UPDATE assets SET trashed=1 WHERE id=?", [asset])?;
    assert_eq!(
        open(&l.db, copy.as_i64().unwrap())?["assets"][0]["trashed"],
        true
    );
    l.db.execute("DELETE FROM assets WHERE id=?", [asset])?;
    assert!(open(&l.db, copy.as_i64().unwrap())?["objects"][0]["asset"].is_null());
    assert!(l
        .db
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_none());
    Ok(())
}
#[test]
fn rollback_upgrade() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let lib = library::create(tmp.path(), "Board")?;
    let root = lib.root.clone();
    lib.db.execute_batch("DROP TABLE board_items;DROP TABLE boards;PRAGMA user_version=10;CREATE TABLE board_items(bad)")?;
    drop(lib);
    assert!(library::open(&root).is_err());
    let db = library::writer(&root)?;
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))?,
        10
    );
    assert!(db.prepare("SELECT * FROM boards").is_err());
    db.execute_batch("DROP TABLE board_items")?;
    drop(db);
    let l = library::open(&root)?;
    assert!(l.db.prepare("SELECT * FROM boards").is_ok());
    Ok(())
}
#[test]
#[ignore = "real SQLite board writes and reopen"]
fn board_benchmark() -> Result<()> {
    use std::time::Instant;
    let tmp = tempfile::tempdir()?;
    let mut l = library::create(tmp.path(), "Scale")?;
    for n in [100, 1000, 5000, 10000] {
        let id = run(&mut l, json!({"action":"create","name":"Sample"}))?;
        let changes = save(&id, 0, Value::Array((0..n).map(item).collect()));
        let start = Instant::now();
        run(&mut l, changes)?;
        let insert = start.elapsed();
        let mut edits = vec![];
        for i in 1..=40 {
            let mut change = item(i);
            change["x"] = i.into();
            let start = Instant::now();
            run(&mut l, save(&id, i as i64, json!([change])))?;
            edits.push(start.elapsed());
        }
        edits.sort();
        let start = Instant::now();
        let board = run(&mut l, json!({"action":"open","id":id}))?;
        assert_eq!(board["objects"].as_array().unwrap().len(), n);
        eprintln!("{n} board insert {insert:?}, patch p50 {:?} p95 {:?}, open and serialize {:?}, {} bytes",edits[20],edits[38],{let _=board.to_string();start.elapsed()},board.to_string().len());
    }
    Ok(())
}
