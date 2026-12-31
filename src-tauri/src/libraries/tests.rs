use super::*;
use crate::operations;
use std::time::Instant;

fn add(s: &State, settings: &Path, session: u64, name: &str) -> Result<Info> {
    Ok(switch(
        s,
        settings,
        session,
        "create",
        Some(name),
        settings.parent(),
    )?
    .unwrap()
    .active
    .unwrap())
}

#[test]
fn failed_switch_preserves_edits_session_and_lock() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let s = State::default();
    let a = add(&s, &settings, 0, "Client")?;
    let destination = library::create(dir.path(), "Elsewhere")?;
    let try_open = || {
        switch(
            &s,
            &settings,
            a.session,
            "open",
            None,
            Some(&destination.root),
        )
    };
    assert!(try_open().is_err());
    let path = destination.root.clone();
    drop(destination);
    let try_open = || switch(&s, &settings, a.session, "open", None, Some(&path));
    for pending in [&s.drafting, &s.board_dirty, &s.organizing] {
        pending.store(true, SeqCst);
        assert!(try_open().is_err());
        assert_eq!(s.session.load(SeqCst), a.session);
        pending.store(false, SeqCst);
    }
    let (_, lease) = operations::reserve(&s, a.session, Arc::default())?;
    assert!(try_open().is_err());
    drop(lease);
    let manifest = path.join("library.json");
    let valid = fs::read(&manifest)?;
    fs::write(&manifest, b"{}")?;
    assert!(try_open().is_err());
    assert!(library::open(Path::new(&a.path)).is_err());
    fs::write(&manifest, valid)?;
    s.with(a.session, |lib| {
        lib.db.execute(
            "INSERT INTO boards(name,modified,opened) VALUES('Private',1,1)",
            [],
        )?;
        Ok(())
    })?;
    let b = try_open()?.unwrap().active.unwrap();
    assert_ne!(a.device_key, b.device_key);
    assert!(operations::reserve(&s, a.session, Arc::default()).is_err());
    assert!(s
        .with::<()>(a.session, |_| panic!("obsolete index committed"))
        .is_err());
    assert!(manager(
        &s,
        &settings,
        a.session,
        "remove",
        a.library_id.as_deref().unwrap(),
        None
    )
    .is_err());
    assert_eq!(
        s.with(b.session, |l| Ok(l.db.query_row(
            "SELECT count(*) FROM boards",
            [],
            |r| r.get::<_, i64>(0)
        )?))?,
        0
    );
    let back = switch(
        &s,
        &settings,
        b.session,
        "switch",
        a.library_id.as_deref(),
        None,
    )?
    .unwrap()
    .active
    .unwrap();
    assert_eq!(back.device_key, a.device_key);
    assert_eq!(
        s.with(back.session, |l| Ok(l.db.query_row(
            "SELECT name FROM boards",
            [],
            |r| r.get::<_, String>(0)
        )?))?,
        "Private"
    );
    Ok(())
}

#[test]
fn legacy_restore_default_reconnect_and_identity_mismatch() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    fs::create_dir(&settings)?;
    let original = library::create(dir.path(), "Photos")?.root;
    fs::write(
        settings.join("last-library.json"),
        serde_json::to_vec(&original)?,
    )?;
    let s = State::default();
    let a = switch(&s, &settings, 0, "restore", None, None)?
        .unwrap()
        .active
        .unwrap();
    let id = a.library_id.as_deref().unwrap();
    assert!(manager(&s, &settings, a.session, "remove", id, None).is_err());
    manager(&s, &settings, a.session, "default", id, None)?;
    let patch = serde_json::from_str(r#"{"name":"Personal","pinned":true}"#)?;
    manager(&s, &settings, a.session, "update", id, Some(patch))?;
    let b = add(&s, &settings, a.session, "Work")?;
    let moved = dir.path().join("External");
    fs::rename(&original, &moved)?;
    let listing = manager(&s, &settings, b.session, "check", id, None)?;
    assert_eq!(listing.registry.entry(id)?.status, "missing");
    assert!(switch(&s, &settings, b.session, "switch", Some(id), None).is_err());
    let unrelated = library::create(dir.path(), "Photos")?.root;
    assert!(switch(
        &s,
        &settings,
        b.session,
        "relink",
        Some(id),
        Some(&unrelated)
    )
    .is_err());
    assert_eq!(registry::identity(&unrelated)?, None);
    let linked = switch(&s, &settings, b.session, "relink", Some(id), Some(&moved))?
        .unwrap()
        .active
        .unwrap();
    assert_ne!(linked.device_key, a.device_key);
    assert_eq!(linked.name, "Personal");
    assert_eq!(linked.library_id, a.library_id);
    switch(&s, &settings, linked.session, "close", None, None)?;
    let startup = switch(&s, &settings, 0, "restore", None, None)?
        .unwrap()
        .active
        .unwrap();
    assert_eq!(startup.library_id, a.library_id);
    switch(&s, &settings, startup.session, "close", None, None)?;
    manager(&s, &settings, 0, "remove", id, None)?;
    assert!(switch(&s, &settings, 0, "restore", None, None)?.is_none());
    assert!(moved.join("database/catalog.sqlite").is_file());
    Ok(())
}

#[test]
fn relocation_updates_registration_only_after_publication() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let s = State::default();
    let a = add(&s, &settings, 0, "Source")?;
    let cancel = Arc::new(AtomicBool::new(true));
    let transfer = |action, name| {
        storage(
            &s,
            &settings,
            a.session,
            action,
            Some((dir.path(), name)),
            &cancel,
            |_, _| {},
        )
    };
    assert!(transfer("relocate", "Cancelled").is_err());
    assert!(!dir.path().join("Cancelled").exists());
    assert_eq!(s.session.load(SeqCst), a.session);
    cancel.store(false, SeqCst);
    let copy = transfer("copy", "Independent")?;
    assert_eq!(copy.registry.entries.len(), 2);
    assert_eq!(copy.registry.last, a.library_id);
    let independent = copy
        .registry
        .entries
        .iter()
        .find(|e| e.name == "Independent")
        .unwrap();
    assert_ne!(Some(&independent.key), a.device_key.as_ref());
    assert_ne!(Some(&independent.id), a.library_id.as_ref());
    let next = transfer("relocate", "Moved")?.active.unwrap();
    assert_eq!(a.library_id, next.library_id);
    assert_ne!(a.device_key, next.device_key);
    assert_ne!(a.session, next.session);
    assert!(transfer("clean", "").is_err());
    assert!(Path::new(&a.path).join("library.json").is_file());
    assert_eq!(
        Registry::load(&settings)?
            .entry(a.library_id.as_deref().unwrap())?
            .path,
        dir.path().join("Moved").canonicalize()?
    );
    Ok(())
}

#[test]
fn disconnected_active_rejects_new_operations_but_allows_close() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let s = State::default();
    let a = add(&s, &settings, 0, "Unplugged")?;
    let manifest = Path::new(&a.path).join("library.json");
    fs::rename(&manifest, dir.path().join("offline"))?;
    assert!(operations::reserve(&s, a.session, Arc::default()).is_err());
    let list = manager(&s, &settings, a.session, "list", "", None)?;
    assert_ne!(list.registry.entries[0].status, "available");
    assert!(storage(
        &s,
        &settings,
        a.session,
        "clean",
        None,
        &Arc::default(),
        |_, _| {}
    )
    .is_err());
    switch(&s, &settings, a.session, "close", None, None)?;
    add(&s, &settings, 0, "Other")?;
    Ok(())
}

#[test]
#[ignore = "release catalog switch and verified transfer profile"]
fn portability_at_scale() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let s = Arc::new(State::default());
    let mut ids = vec![];
    let mut session = 0;
    for n in [100000, 500000] {
        let info = add(&s, &settings, session, &format!("Profile {n}"))?;
        session = info.session;
        ids.push(info.library_id.unwrap());
        s.with(session, |l| {
            l.db.execute_batch(&format!(
                "BEGIN;
            WITH RECURSIVE series(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM series WHERE x<{n})
            INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified)
              SELECT x,'Record '||x,'originals/'||x,'JPG',200,300,256,1000001-x,123,123 FROM series;
            INSERT INTO positions SELECT 'added',id-1,id FROM assets;
            INSERT INTO positions SELECT 'untagged',id-1,id FROM assets;
            INSERT INTO search(rowid,name,asset) SELECT id,name,id FROM assets;
            UPDATE counts SET total={n} WHERE scope IN ('untagged','all');
            COMMIT;"
            ))?;
            Ok(())
        })?;
    }
    let mut samples = [vec![], vec![]];
    for i in 0..40 {
        let index = i % 2;
        let state = s.clone();
        // An obsolete background submission arrives at the switch boundary.
        let (done, wait) = std::sync::mpsc::sync_channel(0);
        let delayed = std::thread::spawn(move || {
            wait.recv().unwrap();
            assert!(state
                .with::<()>(session, |_| panic!("wrong catalog"))
                .is_err());
        });
        let start = Instant::now();
        let info = switch(&s, &settings, session, "switch", Some(&ids[index]), None)?
            .unwrap()
            .active
            .unwrap();
        samples[index].push(start.elapsed().as_micros());
        done.send(())?;
        delayed.join().unwrap();
        session = info.session;
        assert_eq!(info.counts["all"], [100000, 500000][index]);
    }
    for (n, times) in [100000, 500000].into_iter().zip(&mut samples) {
        times.sort_unstable();
        println!(
            "registered switch assets={n} p50_us={} p95_us={} max_us={}",
            times[9], times[18], times[19]
        );
    }
    // Add a 128 MiB streamed payload with a real managed digest. The other
    // 500K are metadata-only rows, not simulated checksum verifications.
    s.with(session, |l| {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        let block = vec![17; 1 << 20];
        let mut digest = Sha256::new();
        let mut out = tempfile::NamedTempFile::new_in(&l.root)?;
        for _ in 0..128 {
            out.write_all(&block)?;
            digest.update(&block);
        }
        let hash = crate::storage::hex(digest);
        let rel = crate::storage::relative(&hash, "bin")?;
        out.persist_noclobber(crate::storage::target(&l.root, &hash, "bin", true)?)?;
        l.db.execute("UPDATE assets SET path=?,bytes=134217728 WHERE id=1", [rel])?;
        l.db.execute(
            "INSERT INTO managed VALUES(1,?,'bin','application/octet-stream','ready')",
            [hash],
        )?;
        Ok(())
    })?;
    let signal = Arc::default();
    for action in ["measure", "copy", "relocate"] {
        let start = Instant::now();
        let view = storage(
            &s,
            &settings,
            session,
            action,
            Some((dir.path(), action)),
            &signal,
            |_, _| {},
        )?;
        let bytes = view
            .registry
            .entry(&ids[1])?
            .storage
            .as_ref()
            .map(|m| m.total());
        println!(
            "library {action} assets=500000 measured_bytes={bytes:?} elapsed_ms={}",
            start.elapsed().as_millis()
        );
    }
    Ok(())
}
