use super::*;
use crate::library::{create, open};
use rusqlite::params;

#[test]
fn migration_reopens_and_rejects_future_formats() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let lib = create(dir.path(), "Studio")?;
    assert_eq!(lib.info(1)?.counts["all"], 0);
    assert_eq!(
        lib.db
            .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))?,
        "wal"
    );
    assert!(lib
        .db
        .execute("INSERT INTO favorites VALUES(1)", [])
        .is_err());
    assert!(create(dir.path(), "Studio").is_err());
    assert!(create(dir.path(), "..").is_err());
    let root = lib.root.clone();
    drop(lib);
    let lib = open(&root)?;
    assert_eq!(lib.info(2)?.name, "Studio");
    lib.db.execute_batch("PRAGMA user_version=50")?;
    drop(lib);
    assert!(open(&root).is_err());
    Ok(())
}

#[test]
fn protect_existing_files_and_missing_libraries() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("Original");
    fs::write(&path, b"keep")?;
    assert!(create(dir.path(), "Original").is_err());
    assert!(open(dir.path()).is_err());
    assert_eq!(fs::read(&path)?, b"keep");
    let root = create(dir.path(), "Example")?.root;
    fs::remove_dir(root.join("metadata"))?;
    assert!(open(&root).is_err());
    Ok(())
}

#[test]
fn mutations_are_atomic_and_persist() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut lib = create(dir.path(), "Test")?;
    lib.db.execute("INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) VALUES(1,'sky','sky.jpg','jpg',1,1,1,1,1,1)",[])?;
    assert!(lib.update(1, Some(true), Some(7)).is_err());
    assert_eq!(lib.info(1)?.counts["favorites"], 0);
    lib.update(1, Some(true), Some(4))?;
    lib.update(1, Some(true), None)?;
    let root = lib.root.clone();
    drop(lib);
    let mut lib = open(&root)?;
    assert_eq!(lib.info(2)?.counts["favorites"], 1);
    assert_eq!(lib.detail(1)?.stars, 4);
    lib.update(1, Some(false), Some(0))?;
    assert_eq!(lib.detail(1)?.stars, 0);
    assert_eq!(lib.info(2)?.counts["favorites"], 0);
    Ok(())
}

#[test]
fn thumbnails_regenerate_and_obey_budget() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut lib = create(dir.path(), "Studio")?;
    let path = lib.root.join("previews/1.jpg");
    fs::write(&path, include_bytes!("../../tests/fixtures/0.jpg"))?;
    let (small, v, _) = thumbnails::load(&lib.root, 1, 160, None)?;
    lib.store_thumb(1, 160, &v, &small, true, 1024 * 1024)?;
    let (_, _, changed) = thumbnails::load(&lib.root, 1, 160, Some(v.clone()))?;
    assert!(!changed);
    fs::write(&path, include_bytes!("../../tests/fixtures/1.jpg"))?;
    let (new, version, changed) = thumbnails::load(&lib.root, 1, 160, Some(v))?;
    assert!(changed);
    lib.store_thumb(1, 160, &version, &new, true, 1024 * 1024)?;
    let used: i64 = lib
        .db
        .query_row("SELECT bytes FROM cache_usage", [], |r| r.get(0))?;
    assert_eq!(used, new.len() as i64);
    lib.db.execute(
        "UPDATE thumbnails SET accessed=0 WHERE preview=?",
        params![1],
    )?;
    let (large, v, _) = thumbnails::load(&lib.root, 1, 320, None)?;
    lib.store_thumb(1, 320, &v, &large, true, large.len() as i64)?;
    assert!(thumbnails::previous(&lib.db, 1, 160)?.is_none());
    assert!(thumbnails::previous(&lib.db, 1, 320)?.is_some());
    assert!(path.is_file());
    Ok(())
}
