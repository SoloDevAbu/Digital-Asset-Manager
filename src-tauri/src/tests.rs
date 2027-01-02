use super::*;
use crate::library::{create, open};
use rusqlite::params;

#[test]
fn migration_reopens_and_rejects_future_formats() -> Result<()> {
    // RUSTSEC-2026-0459. Every platform must link a fixed SQLite WAL reader.
    assert!(rusqlite::version_number() >= 3_054_000);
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
#[test]
fn upgrade_original_catalog_with_trash_and_search() -> Result<()> {
    let dir = tempfile::tempdir()?;
    for name in library::DIRS {
        fs::create_dir(dir.path().join(name))?;
    }
    fs::write(
        dir.path().join("library.json"),
        r#"{"format":"digital-asset-manager","version":1}"#,
    )?;
    let db = rusqlite::Connection::open(dir.path().join("database/catalog.sqlite"))?;
    db.execute_batch(include_str!("../migrations/001.sql"))?;
    db.execute_batch("
 INSERT INTO libraries VALUES(1,'Previous',0);
 INSERT INTO assets VALUES(1,NULL,'Sky','originals/Sky','JPG',1,1,1,5,1,1,0,NULL),(2,NULL,'Bay','originals/Bay','JPG',1,1,1,4,1,1,1,NULL);
 INSERT INTO positions VALUES('added',0,1),('untagged',0,1),('name',0,1);
 INSERT INTO search(rowid,name,asset) VALUES(1,'Sky',1),(2,'Bay',2);
 UPDATE counts SET total=1 WHERE scope!='favorites';")?;
    drop(db);
    let mut lib = open(dir.path())?;
    let q = |scope: &str, text: &str| Query {
        scope: scope.into(),
        text: text.into(),
        order: "added".into(),
        format: String::new(),
        ..Default::default()
    };
    assert_eq!(lib.page(q("all", "sky"), 0, 1)?.items[0].id, 1);
    assert_eq!(lib.page(q("trash", "bay"), 0, 1)?.items[0].id, 2);
    manage::change(&mut lib.db, &[2], "restore")?;
    assert_eq!(lib.page(q("all", "bay"), 0, 1)?.items[0].id, 2);
    Ok(())
}
#[test]
fn concurrent_jobs_require_the_active_session() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = State::default();
    *state.active.lock().unwrap() = Some(create(temp.path(), "Work")?);
    state.session.store(10, SeqCst);
    assert!(state.with(9, |_| Ok(())).is_err());
    Ok(())
}

#[test]
fn gallery_tier_maintains_source_bounds_and_cache_integrity() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut lib = create(dir.path(), "Studio")?;
    let p = lib.root.join("previews/1.jpg");
    let source = include_bytes!("../../tests/fixtures/0.jpg");
    fs::write(&p, source)?;
    let (large, v, _) = thumbnails::load(&lib.root, 1, 1440, None)?;
    let image = image::load_from_memory(&large)?;
    assert_eq!(image.width(), 306);
    lib.store_thumb(1, 1440, &v, &large, true, 16 << 20)?;
    fs::write(lib.root.join("thumbnails/dam-v1-1-1440.jpg"), b"damaged")?;
    assert!(thumbnails::load(&lib.root, 1, 1440, Some(v))?.2);
    assert!(thumbnails::load(&lib.root, 1, 8192, None).is_err());
    assert_eq!(fs::read(p)?, source);
    Ok(())
}

#[test]
fn borrowed_rgb_encoding_matches_the_original_quality_and_bytes() -> Result<()> {
    for image in [
        image::load_from_memory(include_bytes!("../../tests/fixtures/0.jpg"))?,
        image::DynamicImage::new_luma8(128, 32),
    ] {
        let mut expected = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut expected, 85)
            .encode_image(&image.to_rgb8())?;
        assert_eq!(media::encode(&image)?, expected);
    }
    Ok(())
}
