use super::{safe_path, Point, Vault};
use crate::{
    catalog::Query,
    import::{self, Sources},
    library::{self, Library},
    manage, organization,
    portable::tests::seed,
    registry, storage, thumbnails,
};
use anyhow::Result;
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

const SECOND: &[u8] = include_bytes!("../../../../tests/fixtures/1.jpg");

fn import_one(lib: &Library, file: &str, bytes: &[u8]) -> Result<()> {
    let incoming = tempfile::tempdir()?;
    let src = incoming.path().join(file);
    fs::write(&src, bytes)?;
    let report = import::run(
        &lib.root,
        Sources::Paths(vec![src]),
        1,
        &Default::default(),
        |_| {},
    )?;
    assert_eq!(report.imported, 1);
    Ok(())
}

fn vault_for(parent: &Path, lib: &Library) -> Result<Vault> {
    Vault::create(
        &parent.canonicalize()?,
        &registry::identity(&lib.root)?.unwrap(),
    )
}

fn save(vault: &Vault, lib: &Library, incremental: bool) -> Result<Point> {
    vault.create_point(
        &lib.root,
        "Studio",
        incremental,
        false,
        &Arc::default(),
        &|_, _| {},
    )
}

fn recover(vault: &Vault, id: &str, parent: &Path, name: &str) -> Result<Library> {
    let restored = vault.restore(
        id,
        &parent.canonicalize()?,
        name,
        &Arc::default(),
        &|_, _| {},
    )?;
    library::open(&restored)
}

#[test]
fn missing_legacy_preview_blocks_new_verified_point_and_relocation() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let base = tmp.path().canonicalize()?;
    let (lib, _) = seed(&base)?;
    let vault = vault_for(&base, &lib)?;
    lib.db.execute(
        "INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified,trashed,preview)
        VALUES(2,'Legacy.jpg','originals/Legacy.jpg','JPG',200,300,256,123,123,123,1,0)", [],
    )?;
    let legacy = lib.root.join("previews/0.jpg");
    fs::write(&legacy, SECOND)?;
    let good = save(&vault, &lib, false)?;
    fs::remove_file(&legacy)?;
    assert!(save(&vault, &lib, true).is_err());
    assert!(crate::portable::copy(&lib, &base, "Move", true, &Arc::default(), |_, _| {}).is_err());
    fs::write(&legacy, [])?;
    assert!(save(&vault, &lib, false).is_err());
    assert_eq!(vault.list()?.len(), 1);
    let restored = recover(&vault, &good.id, &base, "Recovered")?;
    assert_eq!(fs::read(restored.root.join("previews/0.jpg"))?, SECOND);
    Ok(())
}

#[test]
fn interrupted_verification_never_writes_to_an_unrelated_folder() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let base = tmp.path().canonicalize()?;
    let (lib, _) = seed(&base)?;
    let vault = vault_for(&base, &lib)?;
    let point = save(&vault, &lib, false)?;
    let path = vault.root.join(&point.id);
    let detached = base.join("Detached");
    let swap = |done, _| {
        if done == 0 {
            fs::rename(&path, &detached).unwrap();
            fs::create_dir(&path).unwrap();
            fs::write(path.join("check"), b"Keep").unwrap();
        }
    };
    assert!(vault
        .verify(&point.id, true, &Arc::default(), &swap)
        .is_err());
    assert_eq!(fs::read(path.join("check"))?, b"Keep");
    assert_eq!(fs::read(detached.join("check"))?, b"verified");
    Ok(())
}

// POSIX permits renaming a directory with an open, locked child.
#[cfg(unix)]
#[test]
fn changed_repository_path_invalidates_lock() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let base = tmp.path().canonicalize()?;
    let (lib, _) = seed(&base)?;
    let vault = vault_for(&base, &lib)?;
    let point = save(&vault, &lib, false)?;
    let detached = base.join("Detached");
    fs::rename(&vault.root, &detached)?;
    fs::create_dir(&vault.root)?;
    assert!(vault.list().is_err());
    assert!(save(&vault, &lib, true).is_err());
    assert_eq!(fs::read_dir(&vault.root)?.count(), 0);
    assert!(detached.join(point.id).exists());
    Ok(())
}

#[test]
fn restore_without_source_recovers_wal_trash_and_relationships() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let disk = temp.path().join("Drive");
    fs::create_dir(&disk)?;
    let (mut lib, original) = seed(&disk.canonicalize()?)?;
    let contents = fs::read(&original)?;
    let id = registry::identity(&lib.root)?;
    let vault = vault_for(temp.path(), &lib)?;
    import_one(&lib, "Second.jpg", SECOND)?;
    manage::change(&mut lib.db, &[2], "trash")?;
    lib.update(1, Some(true), Some(5))?;
    let tags = organization::Request {
        action: "assign".into(),
        kind: "tag".into(),
        name: "Light".into(),
        ..Default::default()
    };
    organization::write(&mut lib.db, &tags, &[1], None, |_| Ok(()))?;
    lib.store_thumb(-1, 160, "test", &contents, true, 1 << 24)?;
    fs::write(lib.root.join("metadata/brief.txt"), b"Concept")?;
    fs::write(
        storage::staging(&lib.root)?.join("dam-0123456789abcdef.part"),
        b"unfinished",
    )?;
    lib.db.execute_batch(
        "PRAGMA wal_autocheckpoint=0;
        INSERT INTO boards(id,name,modified,opened,cover) VALUES(1,'Launch',1,1,1);
        INSERT INTO board_items(board,uid,layer,payload,asset) VALUES(1,'sample',1,'{}',1);
        INSERT INTO image_recipes VALUES(1,1,'Glow','{}',5);
        INSERT INTO ai_vectors VALUES(1,1,zeroblob(512));
        INSERT INTO ai_suggestions VALUES(1,'Nature',0.95,'accepted');
        INSERT INTO ai_text(rowid,body) VALUES(1,'Summer');
        INSERT INTO ai_ocr VALUES(1,1,94,6);",
    )?;
    assert!(
        lib.root
            .join("database/catalog.sqlite-wal")
            .metadata()?
            .len()
            > 0
    );
    let full = save(&vault, &lib, false)?;
    let with_cache = vault.create_point(
        &lib.root,
        "Studio",
        false,
        true,
        &Arc::default(),
        &|_, _| {},
    )?;
    let repo = vault.root.clone();
    drop(vault);
    drop(lib);
    fs::rename(&disk, temp.path().join("Disconnected"))?;
    let vault = Vault::open(&repo)?;
    let mut restored = recover(&vault, &full.id, temp.path(), "Restored")?;
    let independent = recover(&vault, &with_cache.id, temp.path(), "Other")?;
    assert_ne!(registry::identity(&restored.root)?, id);
    assert_ne!(
        registry::identity(&restored.root)?,
        registry::identity(&independent.root)?
    );
    assert!(!thumbnails::cache_file(&restored.root, -1, 160).exists());
    assert_eq!(restored.info(1)?.cache_bytes, 0);
    assert_eq!(
        fs::read(thumbnails::cache_file(&independent.root, -1, 160))?,
        contents
    );
    assert_eq!(
        fs::read(restored.root.join("metadata/brief.txt"))?,
        b"Concept"
    );
    assert!(!repo
        .join(&full.id)
        .join("data/originals/.dam-staging/dam-0123456789abcdef.part")
        .exists());
    assert_eq!(
        fs::read(storage::managed(&restored.root, &restored.db, 1)?)?,
        contents
    );
    assert_eq!(
        fs::read(storage::managed(&restored.root, &restored.db, 2)?)?,
        SECOND
    );
    assert_eq!(restored.info(1)?.counts["trash"], 1);
    assert_eq!(restored.detail(1)?.tags, ["Light"]);
    let intact:bool=restored.db.query_row("SELECT EXISTS(
        SELECT 1 FROM board_items b JOIN image_recipes i ON i.source=b.asset
        JOIN favorites f USING(asset) JOIN ratings r USING(asset) JOIN ai_vectors v USING(asset)
        JOIN ai_suggestions s USING(asset) JOIN ai_ocr o USING(asset) JOIN ai_text t ON t.rowid=b.asset
        WHERE b.asset=1 AND i.name='Glow' AND r.stars=5 AND length(v.embedding)=512
        AND s.decision='accepted' AND t.body='Summer')",[],|r|r.get(0))?;
    assert!(intact);
    manage::change(&mut restored.db, &[2], "restore")?;
    assert_eq!(restored.info(1)?.counts["all"], 2);
    assert_eq!(independent.info(1)?.counts["trash"], 1);
    Ok(())
}

#[test]
fn incremental_points_survive_deletions_and_retention() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (mut lib, original) = seed(&tmp.path().canonicalize()?)?;
    let vault = vault_for(tmp.path(), &lib)?;
    let full = save(&vault, &lib, false)?;
    vault.pin(&full.id)?;
    import_one(&lib, "Second.jpg", SECOND)?;
    lib.update(1, None, Some(4))?;
    let both = save(&vault, &lib, true)?;
    manage::change(&mut lib.db, &[1], "trash")?;
    manage::purge(&lib.root, &mut lib.db, &[1], false)?;
    assert!(!original.exists());
    let latest = save(&vault, &lib, true)?;
    assert_eq!(vault.list()?.len(), 3);
    let data = |id: &str| vault.root.join(id).join("data");
    assert!(!data(&latest.id)
        .join(original.strip_prefix(&lib.root)?)
        .exists());
    // Probe actual volume support. An unsupported filesystem must copy instead.
    let probe = tempfile::NamedTempFile::new_in(tmp.path())?;
    if fs::hard_link(probe.path(), tmp.path().join("probe")).is_ok() {
        assert!(latest.added < latest.bytes);
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let second = storage::managed(&lib.root, &lib.db, 2)?;
            let rel = second.strip_prefix(&lib.root)?;
            let file = data(&latest.id).join(rel).metadata()?;
            assert_eq!(file.ino(), data(&both.id).join(rel).metadata()?.ino());
            assert_ne!(file.ino(), second.metadata()?.ino());
        }
    }
    let previous = recover(&vault, &both.id, tmp.path(), "Middle")?;
    assert_eq!(previous.detail(1)?.stars, 4);
    assert_eq!(previous.info(1)?.counts["all"], 2);
    // A stale task must never prune newer successful recovery points.
    assert!(vault.retain(&both.id, 1, &Arc::default()).is_err());
    assert!(data(&latest.id).exists());
    vault.retain(&latest.id, 1, &Arc::default())?;
    assert!(data(&full.id).exists());
    assert!(!data(&both.id).exists());
    let after = recover(&vault, &latest.id, tmp.path(), "Latest")?;
    assert_eq!(after.info(1)?.counts["all"], 1);
    assert!(after.detail(1).is_err());
    assert_eq!(
        fs::read(storage::managed(&after.root, &after.db, 2)?)?,
        SECOND
    );
    let first = recover(&vault, &full.id, tmp.path(), "First")?;
    assert_eq!(first.detail(1)?.stars, 0);
    assert!(first.detail(2).is_err());
    Ok(())
}

#[test]
fn failed_and_interrupted_transfers_preserve_prior_point_and_destination() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, original) = seed(&tmp.path().canonicalize()?)?;
    let vault = vault_for(tmp.path(), &lib)?;
    let full = save(&vault, &lib, false)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let interrupt = |done, total| {
        if done == 0 && total > 0 {
            cancel.store(true, Relaxed)
        }
    };
    assert!(vault
        .create_point(&lib.root, "Studio", true, false, &cancel, &interrupt)
        .is_err());
    assert!(cancel.swap(false, Relaxed));
    assert!(vault
        .restore(
            &full.id,
            &tmp.path().canonicalize()?,
            "Stopped",
            &cancel,
            &interrupt
        )
        .is_err());
    assert!(cancel.swap(false, Relaxed));
    assert!(!tmp.path().join("Stopped").exists());
    assert!(recover(&vault, &full.id, tmp.path(), "Catalog").is_err());
    assert!(recover(&vault, &full.id, tmp.path(), "../Escape").is_err());
    assert!(recover(&vault, &full.id, &lib.root, "Nested").is_err());
    let contents = fs::read(&original)?;
    fs::rename(&original, tmp.path().join("Offline"))?;
    assert!(save(&vault, &lib, false).is_err());
    fs::write(&original, b"tampered")?;
    assert!(save(&vault, &lib, false).is_err());
    fs::write(&original, &contents)?;
    lib.db
        .execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO favorites VALUES(999);")?;
    assert!(save(&vault, &lib, false).is_err());
    assert_eq!(vault.list()?.len(), 1);
    vault.verify(&full.id, true, &cancel, &|_, _| {})?;
    let retry = recover(&vault, &full.id, tmp.path(), "Stopped")?;
    assert_eq!(
        fs::read(storage::managed(&retry.root, &retry.db, 1)?)?,
        contents
    );
    Ok(())
}

#[test]
fn reject_malformed_missing_replaced_and_linked_backup_files() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, original) = seed(&tmp.path().canonicalize()?)?;
    let vault = vault_for(tmp.path(), &lib)?;
    let point = save(&vault, &lib, false)?;
    let dir = vault.root.join(&point.id);
    let verify = |full| vault.verify(&point.id, full, &Arc::default(), &|_, _| {});
    verify(false)?;
    assert_eq!(vault.list()?[0].status, "partial");
    for path in [
        "../outside",
        "metadata/../asset",
        "metadata/CON",
        "/originals/a",
        "database/catalog.sqlite-wal",
        r"originals\..\x",
        "C:/test",
        "metadata//file",
    ] {
        assert!(safe_path(path).is_err(), "{path}");
    }
    let bad = || {
        assert!(verify(true).is_err());
        assert!(recover(&vault, &point.id, tmp.path(), "Unsafe").is_err());
        assert!(!tmp.path().join("Unsafe").exists());
    };
    let copy = dir.join("data").join(original.strip_prefix(&lib.root)?);
    fs::remove_file(&copy)?;
    assert!(verify(false).is_err());
    assert_eq!(vault.list()?[0].status, "damaged");
    bad();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&original, &copy)?;
        bad();
        fs::remove_file(&copy)?;
    }
    let mut data = fs::read(&original)?;
    data[0] ^= 1;
    fs::write(&copy, &data)?;
    bad();
    // Quick verification cannot detect this same-length change and must
    // not downgrade the result of a previous complete integrity check.
    assert!(verify(false).is_err());
    assert_eq!(vault.list()?[0].status, "damaged");
    fs::copy(&original, &copy)?;
    for file in [
        "snapshot.json",
        "inventory.jsonl",
        "data/database/catalog.sqlite",
    ] {
        let path = dir.join(file);
        let bytes = fs::read(&path)?;
        fs::write(&path, b"{}")?;
        bad();
        fs::write(path, bytes)?;
    }
    verify(true)?;
    assert_eq!(vault.list()?[0].status, "verified");
    Ok(())
}

#[test]
fn incompatible_and_incomplete_points_cannot_displace_last_good_backup() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, _) = seed(&tmp.path().canonicalize()?)?;
    let vault = vault_for(tmp.path(), &lib)?;
    let good = save(&vault, &lib, false)?;
    let broken = save(&vault, &lib, false)?;
    let path = vault.root.join(&broken.id);
    // A sealed but impossible size must stop before the first file transfer.
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(path.join("snapshot.json"))?)?;
    let reseal = |value: &serde_json::Value| -> Result<()> {
        let bytes = serde_json::to_vec(value)?;
        fs::write(path.join("snapshot.json"), &bytes)?;
        fs::write(path.join("seal"), super::sha(&bytes))?;
        Ok(())
    };
    manifest["point"]["bytes"] = serde_json::json!(u64::MAX);
    reseal(&manifest)?;
    let failure = vault
        .restore(
            &broken.id,
            &tmp.path().canonicalize()?,
            "Too large",
            &Arc::default(),
            &|_, _| panic!("Skipped disk preflight"),
        )
        .unwrap_err();
    assert!(failure.to_string().contains("free space"));
    assert!(!tmp.path().join("Too large").exists());
    // A valid checksum alone cannot authorize an unknown catalog format.
    manifest["point"]["bytes"] = serde_json::json!(broken.bytes);
    manifest["schema"] = serde_json::json!(999);
    reseal(&manifest)?;
    fs::create_dir(vault.root.join(".creating-interrupted"))?;
    let points = vault.list()?;
    assert!(points
        .iter()
        .any(|p| p.id == broken.id && p.status == "damaged"));
    assert!(points.iter().any(|p| p.status == "incomplete"));
    assert!(recover(&vault, &broken.id, tmp.path(), "Rejected").is_err());
    assert!(vault.retain(&broken.id, 1, &Arc::default()).is_err());
    vault.verify(&good.id, true, &Arc::default(), &|_, _| {})?;
    Ok(())
}

#[test]
fn permission_denied_and_missing_drive_do_not_change_history() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (lib, _) = seed(&tmp.path().canonicalize()?)?;
    let vault = vault_for(tmp.path(), &lib)?;
    let point = save(&vault, &lib, false)?;
    let repo = vault.root.clone();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let saved = repo.metadata()?.permissions();
        fs::set_permissions(&repo, fs::Permissions::from_mode(0o500))?;
        // Some runners bypass Unix mode checks. Assert denial when actually enforced.
        match fs::File::create_new(repo.join("probe")) {
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                assert!(save(&vault, &lib, true).is_err())
            }
            Ok(_) => fs::remove_file(repo.join("probe"))?,
            Err(e) => return Err(e.into()),
        }
        fs::set_permissions(&repo, saved)?;
    }
    drop(vault);
    let offline = tmp.path().join("Offline");
    fs::rename(&repo, &offline)?;
    assert!(Vault::open(&repo).is_err());
    fs::rename(offline, &repo)?;
    let vault = Vault::open(&repo)?;
    assert_eq!(vault.list()?.len(), 1);
    vault.verify(&point.id, true, &Arc::default(), &|_, _| {})
}

// Generate a reproducible, mixed-size collection once. These are encoded
// images, imported and hashed through the real pipeline. Only the remaining
// catalog rows are metadata-only synthetic fixtures.
fn photographs(dir: &Path) -> Result<u64> {
    use image::{codecs::jpeg::JpegEncoder, ExtendedColorType};
    let mut total = 0;
    let mut state = 12345u32;
    fs::create_dir(dir)?;
    for i in 0..132 {
        let (w, h) = if i < 128 { (1024, 768) } else { (3840, 2160) };
        let mut pixels = vec![0; (w * h * 3) as usize];
        for value in &mut pixels {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *value = (state >> 24) as u8;
        }
        let path = dir.join(format!("Image {i}.jpg"));
        let mut out = std::io::BufWriter::new(fs::File::create_new(&path)?);
        JpegEncoder::new_with_quality(&mut out, 88).encode(
            &pixels,
            w,
            h,
            ExtendedColorType::Rgb8,
        )?;
        std::io::Write::flush(&mut out)?;
        total += path.metadata()?.len();
    }
    Ok(total)
}

fn marker(n: usize, action: &str, edge: &str) {
    println!("BACKUP_PROFILE {edge} {} {n} {action}", std::process::id());
}

fn during_browse(vault: &Vault, lib: &mut Library, n: usize, incremental: bool) -> Result<Point> {
    let root = lib.root.clone();
    let action = if incremental { "incremental" } else { "full" };
    marker(n, action, "start");
    let started = Instant::now();
    let (point, mut samples) = thread::scope(|scope| -> Result<_> {
        let (finished, wait) = mpsc::channel::<()>();
        let browse = scope.spawn(move || -> Result<Vec<u128>> {
            let mut times = Vec::new();
            let query = Query {
                scope: "all".into(),
                order: "added".into(),
                ..Default::default()
            };
            loop {
                let start = (times.len() * 4093) % (n - 80);
                let now = Instant::now();
                let page = lib.page(query.clone(), start, 80)?;
                times.push(now.elapsed().as_micros());
                assert_eq!(page.items.len(), 80);
                assert_eq!(page.total, n);
                if !matches!(
                    wait.recv_timeout(Duration::from_millis(16)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                ) {
                    return Ok(times);
                }
            }
        });
        let point = vault.create_point(
            &root,
            "Studio",
            incremental,
            false,
            &Arc::default(),
            &|_, _| {},
        );
        drop(finished);
        Ok((point?, browse.join().unwrap()?))
    })?;
    let elapsed = started.elapsed();
    marker(n, action, "end");
    samples.sort_unstable();
    println!("backup {action} assets={n} elapsed_ms={} logical_bytes={} added_bytes={} browse_pages={} page_p50_us={} page_p95_us={} page_max_us={}",
        elapsed.as_millis(),point.bytes,point.added,samples.len(),samples[samples.len()/2],samples[samples.len()*95/100],samples.last().unwrap());
    Ok(point)
}

#[test]
#[ignore = "release backup, catalog browsing and verified restoration profile"]
fn backup_at_scale() -> Result<()> {
    let inputs = tempfile::tempdir()?;
    let images = inputs.path().join("Images");
    let payload = photographs(&images)?;
    for n in [100000, 500000] {
        let tmp = tempfile::tempdir()?;
        let mut lib = library::create(&tmp.path().canonicalize()?, "Studio")?;
        registry::write_identity(&lib.root, &registry::new_id()?)?;
        let report = import::run(
            &lib.root,
            Sources::Paths(vec![images.clone()]),
            2,
            &Default::default(),
            |_| {},
        )?;
        assert_eq!(report.imported, 132);
        lib.db.execute_batch(&format!(
            "BEGIN;
            WITH RECURSIVE series(x) AS (SELECT 133 UNION ALL SELECT x+1 FROM series WHERE x<{n})
            INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified)
            SELECT x,'Record '||x,'originals/'||x,'JPG',200,300,256,1000001-x,123,123 FROM series;
            INSERT INTO positions SELECT 'added',id-1,id FROM assets WHERE id>132;
            INSERT INTO positions SELECT 'untagged',id-1,id FROM assets WHERE id>132;
            INSERT INTO search(rowid,name,asset) SELECT id,name,id FROM assets WHERE id>132;
            INSERT INTO name_parts(rowid,name) SELECT id,name FROM assets WHERE id>132;
            UPDATE counts SET total={n} WHERE scope IN ('untagged','all','format:JPG');
            UPDATE sequence SET last_id={n};
            COMMIT;"
        ))?;
        let vault = vault_for(tmp.path(), &lib)?;
        println!("backup fixture assets={n} real_jpegs=132 managed_bytes={payload}");
        during_browse(&vault, &mut lib, n, false)?;
        lib.update(1, Some(true), Some(4))?;
        import_one(&lib, "Extra.jpg", SECOND)?;
        let latest = during_browse(&vault, &mut lib, n + 1, true)?;
        drop(lib);
        marker(n + 1, "restore", "start");
        let start = Instant::now();
        let restored = recover(&vault, &latest.id, tmp.path(), "Recovered")?;
        let elapsed = start.elapsed();
        marker(n + 1, "restore", "end");
        assert_eq!(restored.info(1)?.counts["all"], (n + 1) as i64);
        assert_eq!(restored.detail(1)?.stars, 4);
        assert_eq!(
            fs::read(storage::managed(
                &restored.root,
                &restored.db,
                (n + 1) as i64
            )?)?,
            SECOND
        );
        let managed = payload + SECOND.len() as u64;
        println!("backup restore assets={} real_jpegs=133 managed_bytes={managed} elapsed_ms={} managed_MiB_per_s={:.2}",
            n+1,elapsed.as_millis(),managed as f64/(1<<20) as f64/elapsed.as_secs_f64());
    }
    Ok(())
}
