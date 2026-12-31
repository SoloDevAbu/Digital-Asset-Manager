use super::*;
use crate::library;
use std::time::Instant;

#[test]
fn registry_recovery_and_exclusive_updates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let _guard = lock(&settings)?;
    assert!(lock(&settings).is_err());
    let lib = library::create(dir.path(), "Local")?;
    let mut registry = Registry::load(&settings)?;
    let entry = registry.register(&lib.info(1)?, None, false)?;
    registry.default = Some(entry.id.clone());
    registry.update(
        &entry.id,
        serde_json::from_str(
            r##"{"name":"Client A","icon":"camera","pinned":true,"color":"#514380"}"##,
        )?,
    )?;
    assert!(registry
        .update(
            &entry.id,
            serde_json::from_str(r#"{"name":"Other","icon":"script"}"#)?
        )
        .is_err());
    registry.save(&settings)?;
    drop(lib);
    fs::rename(&entry.path, dir.path().join("disconnected"))?;

    // A partial temporary file is ignored. A damaged primary can be repaired
    // from the mirror without opening the now unavailable device.
    fs::write(settings.join(".tmp123"), "{")?;
    for broken in ["{", r#"{"version":1,"registry":{"last":"invalid"}}"#] {
        fs::write(settings.join(PRIMARY), broken)?;
        let mut recovered = Registry::load(&settings)?;
        let e = recovered.entry(&entry.id)?;
        assert_eq!(e.status, "cached");
        assert_eq!(e.key, entry.key);
        assert_eq!(
            (e.name.as_str(), e.pinned, e.icon.as_str(), e.color.as_str()),
            ("Client A", true, "camera", "#514380")
        );
        recovered.check(&entry.id)?;
        assert_eq!(recovered.entry(&entry.id)?.status, "missing");
        recovered.save(&settings)?;
    }
    // An incompatible newer registry must never be overwritten from an older mirror.
    fs::write(settings.join(PRIMARY), r#"{"version":2}"#)?;
    assert!(Registry::load(&settings).is_err());
    fs::write(settings.join(PRIMARY), "{}")?;
    fs::write(settings.join(MIRROR), "{}")?;
    assert!(Registry::load(&settings).is_err());
    Ok(())
}

#[test]
fn move_copy_forget_and_path_reuse() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let lib = library::create(dir.path(), "Local")?;
    let mut r = Registry::default();
    let original = r.register(&lib.info(1)?, None, false)?;
    let id = original.id.as_str();
    r.default = Some(id.to_owned());
    let reopened = r.register(&lib.info(1)?, Some(id), false)?;
    assert_eq!(reopened.key, original.key);
    r.check(id)?;
    assert_eq!(r.entry(id)?.status, "cached");

    let copy = library::create(dir.path(), "Copied")?;
    write_identity(&copy.root, id)?;
    let duplicate = r.register(&copy.info(2)?, None, false)?;
    assert_ne!(duplicate.id, id);
    assert_ne!(duplicate.key, original.key);
    assert_eq!(identity(&copy.root)?, Some(duplicate.id.clone()));
    assert!(r.register(&copy.info(2)?, Some(id), true).is_err());
    assert_eq!(r.last.as_deref(), Some(duplicate.id.as_str()));
    drop(lib);
    let moved = dir.path().join("Moved");
    fs::rename(&original.path, &moved)?;
    let lib = library::open(&moved)?;
    assert!(attached(&original).is_err());
    assert!(r.register(&lib.info(3)?, None, false).is_err());
    let relinked = r.register(&lib.info(3)?, Some(id), true)?;
    assert_eq!(relinked.id, id);
    assert_ne!(relinked.key, original.key);
    assert_eq!(relinked.path, moved.canonicalize()?);
    drop(lib);

    // An OS copy with the very same manifest at the very same path must
    // not silently inherit permission to access external watched folders.
    fs::rename(&moved, &original.path)?;
    let replacement = library::create(dir.path(), "Moved")?;
    assert!(r.register(&replacement.info(4)?, Some(id), false).is_err());
    write_identity(&replacement.root, id)?;
    assert!(attached(&relinked).is_err());
    let safe = r.register(&replacement.info(4)?, Some(id), false)?;
    assert_ne!(safe.key, relinked.key);
    attached(&safe)?;

    r.remove(id)?;
    assert!(r.default.is_none() && r.last.is_none());
    assert!(replacement.root.join(DATABASE).is_file());
    assert_eq!(identity(&replacement.root)?.as_deref(), Some(id));
    assert_eq!(r.entries.len(), 1);
    Ok(())
}

#[test]
fn manifest_validation_and_explicit_access_probe() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let lib = library::create(dir.path(), "Projects")?;
    let path = lib.root.join(MANIFEST);
    fs::write(
        &path,
        r#"{"version":1,"format":"digital-asset-manager","extra":[1,2,3]}"#,
    )?;
    assert!(identity(&lib.root)?.is_none());
    let mut r = Registry::default();
    let entry = r.register(&lib.info(1)?, None, false)?;
    let id = &entry.id;
    assert_eq!(
        Manifest::parse(&entry.path)?.extra["extra"],
        serde_json::json!([1, 2, 3])
    );
    drop(lib);

    r.check(id)?;
    assert_eq!(r.entry(id)?.status, "available");
    let db = entry.path.join(DATABASE);
    rusqlite::Connection::open(&db)?.execute_batch("PRAGMA user_version=42")?;
    r.check(id)?;
    assert_eq!(r.entry(id)?.status, "unsupported");
    assert_eq!(r.entry(id)?.schema, 42);
    let perms = db.metadata()?.permissions();
    let mut ro = perms.clone();
    ro.set_readonly(true);
    fs::set_permissions(&db, ro)?;
    r.check(id)?;
    fs::set_permissions(&db, perms)?;
    assert_eq!(r.entry(id)?.status, "readOnly");

    for (text, status) in [
        ("{", "invalid"),
        (
            r#"{"version":1,"format":"digital-asset-manager","id":null}"#,
            "invalid",
        ),
        (
            r#"{"version":1,"format":"digital-asset-manager","id":"../"}"#,
            "invalid",
        ),
        (
            r#"{"version":42,"format":"digital-asset-manager"}"#,
            "unsupported",
        ),
    ] {
        fs::write(&path, text)?;
        assert!(identity(&entry.path).is_err());
        assert!(write_identity(&entry.path, id).is_err());
        assert_eq!(fs::read_to_string(&path)?, text);
        r.check(id)?;
        assert_eq!(r.entry(id)?.status, status);
    }
    fs::write(path, "x".repeat(4096))?;
    assert!(identity(&entry.path).is_err());
    Ok(())
}

#[test]
#[ignore = "release registry load and durable update timings"]
fn registry_sizes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let settings = dir.path().join("settings");
    let lib = library::create(dir.path(), "Example")?;
    let mut registry = Registry::default();
    let seed = registry.register(&lib.info(1)?, None, false)?;
    for n in [10, 50, 100] {
        // Cached rows only. Inactive roots intentionally do not exist.
        while registry.entries.len() < n {
            let mut e = seed.clone();
            e.name = format!("Disconnected {}", registry.entries.len());
            e.id = new_id()?;
            e.key = new_id()?;
            e.path = seed.path.with_file_name(&e.name);
            e.storage = Some(Storage::default());
            e.count = 500_000;
            e.bytes = 5_000_000_000;
            registry.entries.push(e);
        }
        let _guard = lock(&settings)?;
        registry.save(&settings)?;
        let mut loads = Vec::new();
        let mut saves = Vec::new();
        for _ in 0..40 {
            let start = Instant::now();
            let mut value = Registry::load(&settings)?;
            loads.push(start.elapsed().as_micros());
            assert_eq!(value.entries.len(), n);
            value.entries[0].pinned = !value.entries[0].pinned;
            let start = Instant::now();
            value.save(&settings)?;
            saves.push(start.elapsed().as_micros());
        }
        loads.sort_unstable();
        saves.sort_unstable();
        println!("registry entries={n} primary_bytes={} load_p50_us={} load_p95_us={} save_p50_us={} save_p95_us={}",settings.join(PRIMARY).metadata()?.len(),loads[19],loads[37],saves[19],saves[37]);
    }
    Ok(())
}
