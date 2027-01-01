use super::*;

const ORIGINAL: &[u8] = include_bytes!("../../../tests/fixtures/0.jpg");

pub(crate) fn seed(parent: &Path) -> Result<(Library, PathBuf)> {
    let lib = library::create(parent, "Catalog")?;
    registry::write_identity(&lib.root, &registry::new_id()?)?;
    let src = parent.join("Sunrise.jpg");
    fs::write(&src, ORIGINAL)?;
    let report = crate::import::run(
        &lib.root,
        crate::import::Sources::Paths(vec![src]),
        1,
        &Default::default(),
        |_| {},
    )?;
    assert_eq!(report.imported, 1);
    let path = storage::managed(&lib.root, &lib.db, 1)?;
    assert_eq!(fs::read(&path)?, ORIGINAL);
    Ok((lib, path))
}

#[test]
fn verified_copy_and_relocation_preserve_catalog_and_originals() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, original) = seed(tmp.path())?;
    let id = registry::identity(&lib.root)?;
    // Ensure committed, as-yet uncheckpointed writes and relationship data
    // survive. The source is still open when the destination is verified.
    lib.db.execute_batch(
        "PRAGMA wal_autocheckpoint=0;
      INSERT OR REPLACE INTO metadata(asset,description) VALUES(1,'Sunrise');
      INSERT INTO tags(id,name,normalized) VALUES(1,'Light','light');
      INSERT INTO asset_tags VALUES(1,1);
      INSERT INTO image_recipes VALUES(1,1,'Warm','{}',5);
      INSERT INTO boards(id,name,modified,opened,cover) VALUES(1,'Project',1,1,1);
      INSERT INTO board_items(board,uid,layer,payload,asset) VALUES(1,'start',1,'{}',1);
      INSERT INTO ai_vectors VALUES(1,1,zeroblob(512));
      INSERT INTO ai_text(rowid,body) VALUES(1,'Sample text');
      INSERT INTO ai_ocr VALUES(1,1,90,11);",
    )?;
    assert!(
        lib.root
            .join("database/catalog.sqlite-wal")
            .metadata()?
            .len()
            > 0
    );
    fs::write(lib.root.join("previews/1.jpg"), ORIGINAL)?;
    fs::write(lib.root.join("metadata/custom"), b"Metadata")?;
    fs::write(lib.root.join("backups/record"), b"Record")?;
    let stop = Arc::new(AtomicBool::new(false));
    for (name, relocate) in [("Copy", false), ("Relocated", true)] {
        let target = copy(&lib, tmp.path(), name, relocate, &stop, |_, _| {})?;
        assert_eq!(registry::identity(&target)? == id, relocate);
        assert_eq!(registry::identity(&lib.root)?, id);
        let result = library::open(&target)?;
        let count:i64=result.db.query_row("SELECT count(*) FROM metadata m JOIN board_items b USING(asset)
          JOIN ai_vectors v USING(asset) JOIN image_recipes i ON i.source=m.asset JOIN asset_tags t ON t.asset=m.asset
          JOIN ai_text x ON x.rowid=m.asset WHERE m.description='Sunrise' AND length(v.embedding)=512 AND i.name='Warm' AND t.tag=1 AND x.body='Sample text'",[],|r|r.get(0))?;
        assert_eq!(count, 1);
        assert_eq!(
            fs::read(storage::managed(&target, &result.db, 1)?)?,
            ORIGINAL
        );
        assert_eq!(fs::read(target.join("previews/1.jpg"))?, ORIGINAL);
        assert_eq!(fs::read(target.join("metadata/custom"))?, b"Metadata");
        assert_eq!(fs::read(target.join("backups/record"))?, b"Record");
        result
            .db
            .execute("UPDATE metadata SET description='Changed'", [])?;
        assert_eq!(
            lib.db
                .query_row("SELECT description FROM metadata WHERE asset=1", [], |r| {
                    r.get::<_, String>(0)
                })?,
            "Sunrise"
        );
        assert_eq!(fs::read(&original)?, ORIGINAL);
    }
    Ok(())
}

#[test]
fn measurement_and_cleanup_never_clear_legacy_previews_or_unowned_files() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, path) = seed(tmp.path())?;
    let preview = lib.root.join("previews/1.jpg");
    fs::write(&preview, ORIGINAL)?;
    let other = lib.root.join("thumbnails/Keep.txt");
    fs::write(&other, b"Keep!")?;
    lib.store_thumb(1, 160, "v", ORIGINAL, true, 1 << 24)?;
    let signal = Arc::new(AtomicBool::new(false));
    let sizes = measure(&mut lib, &signal, |_, _| {})?;
    assert!(sizes.ai > 0 && sizes.database > 0);
    assert_eq!(sizes.originals, ORIGINAL.len() as u64);
    assert_eq!(sizes.trash, 0);
    assert_eq!(sizes.previews, sizes.originals);
    assert!(sizes.thumbnails >= sizes.originals + 5);
    assert!(sizes.total() >= sizes.thumbnails + sizes.ai + sizes.database);
    lib.db
        .execute("UPDATE assets SET trashed=1 WHERE id=1", [])?;
    clean(&mut lib, &signal, |_, _| {})?;
    let refreshed = measure(&mut lib, &signal, |_, _| {})?;
    assert_eq!(refreshed.thumbnails, 5);
    assert_eq!(refreshed.trash, sizes.originals);
    assert_eq!(refreshed.originals, 0);
    assert_eq!(fs::read(other)?, b"Keep!");
    assert_eq!(fs::read(preview)?, ORIGINAL);
    assert_eq!(fs::read(path)?, ORIGINAL);
    Ok(())
}

#[test]
fn cancelled_or_disconnected_copies_are_never_published() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (lib, path) = seed(temp.path())?;
    let stop = Arc::new(AtomicBool::new(false));
    stop.store(true, Relaxed);
    let stopped = copy(&lib, temp.path(), "Preflight", false, &stop, |_, _| {
        panic!("Started despite cancellation")
    });
    assert!(stopped.unwrap_err().to_string().contains("cancelled"));
    stop.store(false, Relaxed);
    let failed = copy(&lib, temp.path(), "Stop", true, &stop, |done, total| {
        if total != 0 && done > 0 {
            stop.store(true, Relaxed)
        }
    });
    assert!(failed.unwrap_err().to_string().contains("cancelled"));
    assert!(!temp.path().join("Stop").exists());
    assert_eq!(fs::read(&path)?, ORIGINAL);
    stop.store(false, Relaxed);
    // Simulate losing a source after preflight. Restore the fixture after the check.
    let offline = temp.path().join("offline");
    let failed = copy(&lib, temp.path(), "Missing", false, &stop, |n, total| {
        if total != 0 && n == 0 {
            fs::rename(&path, &offline).unwrap();
        }
    });
    assert!(failed.is_err());
    fs::rename(&offline, &path)?;
    assert!(!temp.path().join("Missing").exists());
    fs::write(&path, b"changed")?;
    let failed = copy(&lib, temp.path(), "Tampered", true, &stop, |_, _| {});
    assert!(failed.unwrap_err().to_string().contains("modified managed"));
    assert_eq!(fs::read(&path)?, b"changed");
    assert!(!temp.path().join("Tampered").exists());
    for item in fs::read_dir(temp.path())? {
        assert!(!item?
            .file_name()
            .to_string_lossy()
            .starts_with(".dam-copy-"));
    }
    Ok(())
}

#[test]
fn destination_space_collision_and_safety_guards() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (lib, path) = seed(temp.path())?;
    let stop = Arc::new(AtomicBool::new(false));
    assert!(preflight(1024, 1000).is_err());
    assert!(preflight(1024, 16 * 1024 * 1024 + 1024).is_ok());
    let existing = temp.path().join("Exists");
    fs::create_dir(&existing)?;
    let stage = tempfile::tempdir_in(temp.path())?;
    assert!(publish(stage.path(), &existing).is_err());
    assert!(stage.path().is_dir());
    for name in ["Exists", "../outside", "A:B", "NUL", "Catalog"] {
        assert!(copy(&lib, temp.path(), name, false, &stop, |_, _| {}).is_err());
    }
    assert!(copy(
        &lib,
        &lib.root.join("backups"),
        "Nested",
        false,
        &stop,
        |_, _| {}
    )
    .is_err());
    #[cfg(unix)]
    {
        let link = lib.root.join("metadata/link");
        std::os::unix::fs::symlink(&path, &link)?;
        assert!(copy(&lib, temp.path(), "Linked", false, &stop, |_, _| {}).is_err());
        fs::remove_file(link)?;
    }
    lib.db
        .execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO favorites VALUES(999);")?;
    assert!(copy(&lib, temp.path(), "Orphan", false, &stop, |_, _| {})
        .unwrap_err()
        .to_string()
        .contains("integrity"));
    assert!(!temp.path().join("Orphan").exists());
    assert_eq!(fs::read(&path)?, ORIGINAL);
    Ok(())
}

#[test]
fn abandoned_stage_never_publishes_or_cleans_a_replacement() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let stage = Stage::new(tmp.path(), ".dam-copy-")?;
    let path = stage.path().to_owned();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(path.metadata()?.permissions().mode() & 0o077, 0);
    }
    fs::rename(&path, tmp.path().join("Interrupted"))?;
    fs::create_dir(&path)?;
    let unrelated = path.join("Other.txt");
    fs::write(&unrelated, b"Keep")?;
    let dest = tmp.path().join("Published");
    assert!(stage.publish(&dest).is_err());
    assert!(!dest.exists());
    assert_eq!(fs::read(unrelated)?, b"Keep");
    Ok(())
}
