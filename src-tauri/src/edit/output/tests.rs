use super::*;
use crate::edit::tests::defaults;
#[test]
fn publish_verify_no_clobber_and_cancel() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path().canonicalize()?;
    let lib = library::create(tmp.path(), "Local")?;
    let c = Control::default();
    let bytes = b"verified";
    let hash = storage::hex(Sha256::new_with_prefix(bytes));
    let write =
        |d: &Path, name: &str, hash: &str| publish(&lib.root, d, name, false, bytes, hash, &c);
    assert!(write(&dir, "file.png", &hash)?);
    assert!(!write(&dir, "file.png", &hash)?);
    assert!(write(&dir, "../escape.jpg", &hash).is_err());
    assert!(write(&lib.root, "file.jpg", &hash).is_err());
    assert!(write(&dir, "bad.jpg", "wrong").is_err());
    assert!(export::room(8, 7).is_err());
    c.set("cancel");
    assert!(write(&dir, "stop.jpg", &hash).is_err());
    assert_eq!(std::fs::read_dir(&dir)?.count(), 2);
    Ok(())
}
#[test]
fn derivative_reopens_without_changing_source() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let lib = library::create(tmp.path(), "Local")?;
    let root = lib.root.clone();
    let src = tmp.path().join("original.jpg");
    let bytes = include_bytes!("../../../../tests/fixtures/0.jpg");
    std::fs::write(&src, bytes)?;
    let report = import::run(
        &root,
        Sources::Paths(vec![src.clone()]),
        1,
        &Control::default(),
        |_| {},
    )?;
    assert_eq!(report.imported, 1);
    let (id, hash): (i64, String) =
        lib.db
            .query_row("SELECT asset,digest FROM managed", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
    let mut r = defaults();
    r.mode = "long".into();
    r.width = 130;
    r.format = "png".into();
    let original = codec::decode(bytes, None, false)?;
    let (img, _) = engine::render(
        Cow::Owned(original.img),
        original.size,
        &r,
        None,
        false,
        &|| Ok(()),
    )?;
    let out = codec::encode(&img, None, &r, &|| Ok(()))?;
    let key = storage::hex(Sha256::new_with_prefix(&out));
    let child = save(&root, id, &r, "copy.png", &out, &key)?;
    assert_ne!(id, child);
    assert!(save(&root, id, &r, "copy.png", &out, &key).is_err());
    drop(lib);
    let lib = library::open(&root)?;
    let versions = recipes(&lib.db, id)?;
    assert_eq!(versions.len(), 1);
    assert_eq!(
        serde_json::from_str::<Recipe>(versions[0]["recipe"].as_str().unwrap())?.width,
        130
    );
    assert_eq!(std::fs::read(src)?, bytes);
    storage::verify(&storage::managed(&root, &lib.db, id)?, &hash)?;
    storage::verify(&storage::managed(&root, &lib.db, child)?, &key)?;
    Ok(())
}
