use super::*;
use crate::library::Library;
use std::path::PathBuf;
const PHOTO: &[u8] = include_bytes!("../../../tests/fixtures/0.jpg");

fn seeded(parent: &Path) -> Result<(Library, PathBuf)> {
    let lib = library::create(parent, "Personal")?;
    registry::write_identity(&lib.root, &registry::new_id()?)?;
    let src = parent.join("Photo.jpg");
    fs::write(&src, PHOTO)?;
    let result = crate::import::run(
        &lib.root,
        crate::import::Sources::Paths(vec![src]),
        1,
        &Default::default(),
        |_| {},
    )?;
    assert_eq!(result.imported, 1);
    let path = storage::managed(&lib.root, &lib.db, 1)?;
    Ok((lib, path))
}
fn inspect_lib(lib: &Library) -> Result<Report> {
    check(
        &lib.root,
        &registry::identity(&lib.root)?.unwrap(),
        &Arc::default(),
        &|_, _| {},
    )
}

#[test]
fn hashes_trashed_originals_and_reports_same_size_changes_without_writes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, path) = seeded(tmp.path())?;
    crate::manage::change(&mut lib.db, &[1], "trash")?;
    let report = inspect_lib(&lib)?;
    assert!(report.issues.is_empty(), "{:?}", report.issues);
    assert_eq!((report.checked, report.bytes), (1, PHOTO.len() as u64));
    let mut damaged = PHOTO.to_vec();
    damaged[200] ^= 1;
    fs::write(&path, &damaged)?;
    let report = inspect_lib(&lib)?;
    assert!(report
        .issues
        .iter()
        .any(|v| v.contains("modified") && v.contains("#1")));
    assert_eq!(fs::read(&path)?, damaged);
    fs::remove_file(path)?;
    assert!(inspect_lib(&lib)?
        .issues
        .iter()
        .any(|v| v.contains("missing") && v.contains("#1")));
    assert_eq!(
        lib.db
            .query_row("SELECT trashed FROM assets WHERE id=1", [], |r| r
                .get::<_, i64>(0))?,
        1
    );
    Ok(())
}

#[test]
fn repairs_only_rebuildable_indexes_and_tracked_thumbnails() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, path) = seeded(tmp.path())?;
    let raw = lib.root.join("thumbnails/untouched");
    fs::write(&raw, b"not a cache file")?;
    lib.store_thumb(-1, 128, "1", PHOTO, true, 1 << 25)?;
    fs::remove_file(thumbnails::cache_file(&lib.root, -1, 128))?;
    lib.db.execute_batch("UPDATE cache_usage SET bytes=0; INSERT INTO metadata(asset,description) VALUES(1,'Preserve this description'); DELETE FROM search;")?;
    let report = inspect_lib(&lib)?;
    assert!(report.issues.iter().any(|v| v.contains("thumbnails")));
    assert!(report.issues.iter().any(|v| v.contains("Search")));
    let stop = Arc::default();
    repair(&mut lib, "search", &stop, &|_, _| {})?;
    repair(&mut lib, "thumbnails", &stop, &|_, _| {})?;
    assert!(inspect_lib(&lib)?.issues.is_empty());
    assert!(thumbnails::previous(&lib.db, -1, 128)?.is_none());
    assert!(lib
        .db
        .prepare("SELECT 1 FROM search WHERE search MATCH 'Preserve'")?
        .exists([])?);
    assert_eq!(fs::read(&raw)?, b"not a cache file");
    assert_eq!(fs::read(&path)?, PHOTO);
    assert!(repair(&mut lib, "delete", &stop, &|_, _| {}).is_err());
    Ok(())
}

#[test]
fn cancelled_probe_and_rebuild_never_commit_partial_results() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, path) = seeded(tmp.path())?;
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = |_, _| stop.store(true, Ordering::Relaxed);
    assert!(check(
        &lib.root,
        &registry::identity(&lib.root)?.unwrap(),
        &stop,
        &cancel
    )
    .is_err());
    stop.store(false, Ordering::Relaxed);
    let revision = lib.revision;
    let db_revision =
        |db: &Connection| db.query_row("SELECT revision FROM sequence", [], |r| r.get::<_, i64>(0));
    let before = db_revision(&lib.db)?;
    assert!(repair(&mut lib, "search", &stop, &cancel).is_err());
    assert_eq!(before, db_revision(&lib.db)?);
    assert_eq!(lib.revision, revision);
    assert!(inspect_lib(&lib)?.issues.is_empty());
    assert_eq!(fs::read(path)?, PHOTO);
    Ok(())
}

#[test]
fn reports_broken_references_incomplete_import_and_sparse_indexes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, path) = seeded(tmp.path())?;
    lib.db.execute_batch(
        "PRAGMA foreign_keys=OFF;
      INSERT INTO boards(id,name,modified,opened,cover) VALUES(1,'Project',1,1,99);
      INSERT INTO pending VALUES('unknown','jpg');
      UPDATE assets SET preview=999 WHERE id=1;
      INSERT INTO color_analysis VALUES(1,1,'version',0,0,0,0);
      INSERT INTO ai_ocr VALUES(1,2,85,11);
      PRAGMA foreign_keys=ON;",
    )?;
    let report = inspect_lib(&lib)?;
    for category in [
        "references",
        "Interrupted",
        "legacy previews",
        "Color",
        "OCR",
    ] {
        assert!(
            report.issues.iter().any(|m| m.contains(category)),
            "{:?}",
            report.issues
        );
    }
    assert!(repair(&mut lib, "search", &Arc::default(), &|_, _| {}).is_err());
    assert_eq!(fs::read(&path)?, PHOTO);
    assert!(lib.db.prepare("SELECT 1 FROM pending")?.exists([])?);
    let id = registry::identity(&lib.root)?.unwrap();
    fs::write(lib.root.join("library.json"), b"not a manifest")?;
    assert!(check(&lib.root, &id, &Arc::default(), &|_, _| {})?
        .issues
        .iter()
        .any(|m| m.contains("manifest")));
    Ok(())
}

#[test]
fn unsafe_original_paths_are_never_followed_and_broken_databases_fail_closed() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, path) = seeded(tmp.path())?;
    lib.db
        .execute("UPDATE assets SET path='../Photo.jpg'", [])?;
    let report = inspect_lib(&lib)?;
    assert_eq!(report.bytes, 0);
    assert!(report
        .issues
        .iter()
        .any(|m| m.contains("incorrectly referenced")));
    let root = lib.root.clone();
    drop(lib);
    fs::write(root.join("database/catalog.sqlite"), b"corrupt catalog")?;
    let report = check(
        &root,
        &registry::identity(&root)?.unwrap(),
        &Arc::default(),
        &|_, _| {},
    )?;
    assert!(report.issues.iter().any(|m| m.contains("integrity")));
    assert_eq!(fs::read(path)?, PHOTO);
    assert_eq!(
        fs::read(root.join("database/catalog.sqlite"))?,
        b"corrupt catalog"
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn symlinked_original_and_cache_directories_stay_untouched() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, original) = seeded(tmp.path())?;
    fs::remove_file(&original)?;
    std::os::unix::fs::symlink(tmp.path().join("Photo.jpg"), &original)?;
    let dir = lib.root.join("thumbnails");
    let moved = tmp.path().join("moved");
    fs::rename(&dir, &moved)?;
    std::os::unix::fs::symlink(&moved, &dir)?;
    let report = inspect_lib(&lib)?;
    assert_eq!(report.bytes, 0);
    assert!(report.issues.iter().any(|v| v.contains("unsafe")));
    assert!(repair(&mut lib, "thumbnails", &Arc::default(), &|_, _| {}).is_err());
    assert!(storage::linked(&dir));
    assert_eq!(fs::read(tmp.path().join("Photo.jpg"))?, PHOTO);
    Ok(())
}

#[test]
fn only_owned_interrupted_imports_are_reported_and_removed() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, original) = seeded(tmp.path())?;
    let stage = storage::staging(&lib.root)?;
    let other = [
        "dam-.part",
        "dam-manual.part",
        "dam-123456789012345.part",
        "dam-12345678901234567.part",
        "dam-12345678_1234567.part",
        "dam-1234567890123456.part.bak",
        "dam-12345678901234é.part",
    ];
    for name in other {
        fs::write(stage.join(name), b"mine")?;
    }
    let dir = stage.join("dam-AAAAAAAAAAAAAAAA.part");
    fs::create_dir(&dir)?;
    #[cfg(unix)]
    let link = stage.join("dam-0123456789abcdef.part");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&original, &link)?;
    assert!(inspect_lib(&lib)?.issues.is_empty());
    let part = stage.join("dam-AaZz0123456789ab.part");
    fs::write(&part, b"interrupted")?;
    assert!(inspect_lib(&lib)?
        .issues
        .iter()
        .any(|s| s.contains("Interrupted")));
    storage::recover(&lib.root, &lib.db)?;
    assert!(!part.exists() && dir.is_dir());
    assert!(inspect_lib(&lib)?.issues.is_empty());
    for name in other {
        assert_eq!(fs::read(stage.join(name))?, b"mine");
    }
    #[cfg(unix)]
    assert!(link.is_symlink());
    assert_eq!(fs::read(original)?, PHOTO);
    Ok(())
}
