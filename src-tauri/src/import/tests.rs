use super::*;
use crate::{catalog::Query, library::Library, manage, media, thumbnails};
use rusqlite::params;
use std::{fs, thread, time::Instant};
const PHOTO: &[u8] = include_bytes!("../../../tests/fixtures/0.jpg");
fn setup() -> Result<(tempfile::TempDir, Library, PathBuf)> {
    let dir = tempfile::tempdir()?;
    let lib = library::create(dir.path(), "Studio")?;
    let src = dir.path().join("Source");
    fs::create_dir(&src)?;
    Ok((dir, lib, src))
}
fn generate(src: &Path, n: usize) -> Result<()> {
    for i in 0..n {
        let folder = src.join(format!("group-{}", i / 200)).join("images");
        fs::create_dir_all(&folder)?;
        let mut out = File::create(folder.join(format!("frame-{i:05}.jpg")))?;
        out.write_all(PHOTO)?;
        out.write_all(&i.to_le_bytes())?;
    }
    Ok(())
}
fn import(lib: &Library, src: &Path) -> Result<Report> {
    run(
        &lib.root,
        Sources::Paths(vec![src.into()]),
        2,
        &Control::default(),
        |_| {},
    )
}
fn query(scope: &str, text: &str) -> Query {
    Query {
        scope: scope.into(),
        order: "added".into(),
        text: text.into(),
        format: String::new(),
        ..Default::default()
    }
}
#[test]
fn recursive_duplicates_and_error_retry() -> Result<()> {
    let (_d, mut lib, src) = setup()?;
    let deep = src.join("作品").join("a".repeat(108)).join("b".repeat(108));
    fs::create_dir_all(&deep)?;
    let photo = src.join("Café.JPG");
    fs::write(&photo, PHOTO)?;
    fs::write(
        deep.join("Café.JPG"),
        include_bytes!("../../../tests/fixtures/1.jpg"),
    )?;
    fs::write(src.join("Café renamed.jpg"), PHOTO)?;
    fs::write(src.join(".hidden.jpg"), PHOTO)?;
    fs::write(src.join("broken.png"), "corrupt")?;
    fs::write(src.join("unknown.bin"), "unsupported")?;
    #[cfg(unix)]
    std::os::unix::fs::symlink(&src, src.join("loop"))?;
    let mut r = import(&lib, &src)?;
    assert_eq!((r.imported, r.duplicates, r.failed), (2, 1, 2));
    assert_eq!(import(&lib, &photo)?.duplicates, 1);
    assert_eq!(import(&lib, &lib.root)?.failed, 1);
    assert_eq!(import(&lib, &lib.root.join("originals"))?.failed, 1);
    assert_eq!(lib.page(query("all", "cafe"), 0, 80)?.total, 2);
    assert_eq!(lib.info(1)?.counts["untagged"], 2);
    assert_eq!(lib.info(1)?.counts["recent"], 2);
    let anchor = lib.page(query("all", ""), 0, 1)?.items[0].id;
    assert_eq!(lib.page(query("recent", ""), 0, 80)?.total, 2);
    fs::write(src.join("broken.png"), image_png()?)?;
    let retry = run(
        &lib.root,
        Sources::Retry(r.retry.take().unwrap()),
        1,
        &Control::default(),
        |_| {},
    )?;
    assert_eq!((retry.imported, retry.failed), (1, 1));
    assert_eq!(
        lib.page_at(query("all", ""), 0, 1, Some(2))?.items[0].id,
        anchor
    );
    assert_ne!(lib.page(query("all", ""), 0, 1)?.items[0].id, anchor);
    assert_eq!(fs::read(photo)?, PHOTO);
    Ok(())
}
fn image_png() -> Result<Vec<u8>> {
    media::encode(&image::DynamicImage::new_rgba8(10, 5))
}
#[test]
fn trash_restore_and_purge_only_owned_content() -> Result<()> {
    let (_d, mut lib, src) = setup()?;
    let file = src.join("Sunrise.jpg");
    fs::write(&file, PHOTO)?;
    assert_eq!(import(&lib, &file)?.imported, 1);
    let id = lib.page(query("all", "sun"), 0, 1)?.items[0].id;
    let original = storage::managed(&lib.root, &lib.db, id)?;
    assert!(manage::purge(&lib.root, &mut lib.db, &[id], false).is_err());
    lib.update(id, Some(true), Some(4))?;
    manage::change(&mut lib.db, &[id], "trash")?;
    assert_eq!(lib.info(1)?.counts["favorites"], 0);
    assert_eq!(lib.page(query("all", "sun"), 0, 1)?.total, 0);
    assert_eq!(lib.page(query("trash", "sun"), 0, 1)?.total, 1);
    assert_eq!(import(&lib, &file)?.duplicates, 1);
    manage::change(&mut lib.db, &[id], "restore")?;
    assert_eq!(lib.page(query("all", "sun"), 0, 1)?.total, 1);
    assert_eq!(lib.info(1)?.counts["favorites"], 1);
    manage::change(&mut lib.db, &[id], "trash")?;
    let path = lib.detail(id)?.path;
    lib.db
        .execute("UPDATE assets SET path='../Source/Sunrise.jpg'", [])?;
    assert!(manage::purge(&lib.root, &mut lib.db, &[id], false).is_err());
    lib.db.execute("UPDATE assets SET path=?", [path])?;
    fs::write(&original, b"changed")?;
    assert!(manage::purge(&lib.root, &mut lib.db, &[id], false).is_err());
    fs::write(&original, PHOTO)?;
    manage::purge(&lib.root, &mut lib.db, &[], true)?;
    assert!(!original.exists());
    assert_eq!(fs::read(file)?, PHOTO);
    assert_eq!(lib.info(1)?.counts["trash"], 0);
    assert_eq!(
        lib.db
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))?,
        0
    );
    Ok(())
}
#[test]
fn recovery_space_and_unavailable_files() -> Result<()> {
    let (_d, lib, src) = setup()?;
    assert!(prepare::room(4096, 1000).is_err());
    assert_eq!(import(&lib, &src.join("missing"))?.failed, 1);
    let stage = storage::staging(&lib.root)?;
    let temp = stage.join("dam-1234567890123456.part");
    fs::write(&temp, b"copy")?;
    let keep = stage.join("manual.txt");
    fs::write(&keep, b"user")?;
    let unrelated = stage.join("dam-12345678-1234567.part");
    fs::write(&unrelated, b"manual")?;
    for n in 0..130 {
        lib.db
            .execute("INSERT INTO pending VALUES(?,'jpg')", [format!("{n:064x}")])?;
    }
    let mut h = sha2::Sha256::default();
    use sha2::Digest;
    h.update(PHOTO);
    let hash = storage::hex(h);
    let dest = storage::target(&lib.root, &hash, "jpg", true)?;
    fs::write(&dest, PHOTO)?;
    lib.db
        .execute("INSERT INTO pending VALUES(?,?)", params![hash, "jpg"])?;
    let root = lib.root.clone();
    assert!(library::open(&root).is_err());
    drop(lib);
    let reopened = library::open(&root)?;
    assert_eq!(
        reopened
            .db
            .query_row("SELECT count(*) FROM pending", [], |row| row
                .get::<_, i64>(0))?,
        0
    );
    assert_eq!(fs::read(unrelated)?, b"manual");
    assert!(!temp.exists() && !dest.exists() && keep.exists());
    Ok(())
}

#[test]
fn pause_resume_cancel_and_indexed_ranges() -> Result<()> {
    let (_d, mut lib, src) = setup()?;
    generate(&src, 550)?;
    let c = Control::default();
    c.set("pause");
    thread::scope(|s| {
        let root = &lib.root;
        let h = s.spawn(|| run(root, Sources::Paths(vec![src.clone()]), 2, &c, |_| {}));
        thread::sleep(Duration::from_millis(15));
        assert_eq!(c.discovered.load(SeqCst), 0);
        c.set("resume");
        while c.discovered.load(SeqCst) < 5 && !h.is_finished() {
            thread::yield_now();
        }
        c.set("cancel");
        assert_eq!(h.join().unwrap().unwrap().stage, "Cancelled");
    });
    import(&lib, &src)?;
    assert_eq!(lib.page(query("all", ""), 500, 80)?.items.len(), 50);
    manage::change(&mut lib.db, &[5, 512, 534], "trash")?;
    assert_eq!(lib.page(query("untagged", ""), 500, 80)?.items.len(), 47);
    assert_eq!(lib.page(query("all", "frame"), 0, 80)?.total, 547);
    assert_eq!(fs::read_dir(storage::staging(&lib.root)?)?.count(), 0);
    Ok(())
}
#[test]
fn raster_and_svg_limits() -> Result<()> {
    let (_d, _lib, src) = setup()?;
    let p = src.join("a.svg");
    fs::write(
        &p,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><circle cx="10" cy="5" r="4" fill="red"/></svg>"#,
    )?;
    let out = image::load_from_memory(&media::render(&p, 128)?)?;
    assert_eq!((out.width(), out.height()), (128, 64));
    assert_eq!(out.to_rgba8().get_pixel(0, 0).0[3], 0);
    fs::write(
        &p,
        r#"<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///other"/></svg>"#,
    )?;
    assert!(media::render(&p, 128).is_err());
    Ok(())
}

#[test]
#[ignore = "release hardware measurements, see docs/imports.md"]
fn benchmark() -> Result<()> {
    let photo = image::load_from_memory(PHOTO)?.thumbnail(256, 256);
    for png in [false, true] {
        let start = Instant::now();
        let mut total = 0;
        for _ in 0..100 {
            let bytes = if png {
                let mut output = std::io::Cursor::new(Vec::new());
                photo.write_to(&mut output, image::ImageFormat::Png)?;
                output.into_inner()
            } else {
                media::encode(&photo)?
            };
            total += bytes.len();
        }
        println!(
            "100 encodes PNG={png} {:?} mean bytes {}",
            start.elapsed(),
            total / 100
        );
    }
    for n in [100, 1000, 10000] {
        let (_d, mut lib, src) = setup()?;
        generate(&src, n)?;
        let t = Instant::now();
        let r = import(&lib, &src)?;
        assert_eq!(r.imported, n);
        println!(
            "{n} import {:?} bytes {}",
            t.elapsed(),
            lib.info(1)?.original_bytes
        );
        let t = Instant::now();
        assert_eq!(import(&lib, &src)?.duplicates, n);
        println!("{n} duplicates {:?}", t.elapsed());
        if n == 10000 {
            let t = Instant::now();
            for id in 1..=200 {
                let p = storage::managed(&lib.root, &lib.db, id)?;
                let (bytes, version, changed) =
                    thumbnails::load_file(&lib.root, -id, 256, None, &p)?;
                lib.store_thumb(-id, 256, &version, &bytes, changed, 16 << 20)?;
            }
            println!("200 cold previews {:?}", t.elapsed());
            let t = Instant::now();
            for id in 1..=200 {
                let p = storage::managed(&lib.root, &lib.db, id)?;
                assert!(
                    !thumbnails::load_file(
                        &lib.root,
                        -id,
                        256,
                        thumbnails::previous(&lib.db, -id, 256)?,
                        &p
                    )?
                    .2
                );
            }
            println!("200 disk hits {:?}", t.elapsed());
            let t = Instant::now();
            while !lib.trim_step(0, 64)? {}
            println!("evict 200 {:?}", t.elapsed());
            let p = src.join("large.png");
            image::DynamicImage::new_rgb8(6000, 4000).save(&p)?;
            let t = Instant::now();
            let _ = media::render(&p, 256)?;
            println!("24 MP resize {:?}", t.elapsed());
            let c = Control::default();
            let mut elapsed = Instant::now();
            thread::scope(|s| {
                let root = &lib.root;
                let h = s.spawn(|| run(root, Sources::Paths(vec![src.clone()]), 2, &c, |_| {}));
                while c.discovered.load(SeqCst) < 50 && !h.is_finished() {
                    thread::yield_now();
                }
                elapsed = Instant::now();
                c.set("cancel");
                h.join().unwrap().unwrap()
            });
            println!("cancel {:?}", elapsed.elapsed());
        }
        if n == 100 {
            for _ in 0..3 {
                let t = Instant::now();
                let ids: Vec<_> = lib
                    .page(query("all", ""), 0, 100)?
                    .items
                    .iter()
                    .map(|a| a.id)
                    .collect();
                manage::change(&mut lib.db, &ids, "trash")?;
                manage::purge(&lib.root, &mut lib.db, &[], true)?;
                assert_eq!(import(&lib, &src)?.imported, n);
                println!("recycle 100 {:?}", t.elapsed());
            }
        }
    }
    Ok(())
}

#[cfg(unix)]
#[test]
fn unreadable_file_is_reported_without_stopping_batch() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let (_d, lib, src) = setup()?;
    let p = src.join("blocked.jpg");
    fs::write(&p, PHOTO)?;
    fs::write(src.join("ok.jpg"), PHOTO)?;
    fs::set_permissions(&p, fs::Permissions::from_mode(0))?;
    let denied = File::open(&p).is_err();
    let r = import(&lib, &src)?;
    assert_eq!(r.imported, 1);
    if denied {
        assert_eq!(r.failed, 1);
    }
    Ok(())
}

#[test]
fn decoders_and_fallbacks_handle_mixed_sources() -> Result<()> {
    let (_d, lib, src) = setup()?;
    for ext in ["png", "jpg", "webp", "tiff", "bmp", "gif", "ico"] {
        let p = src.join(format!("image.{ext}"));
        if ext == "ico" {
            image::DynamicImage::new_rgba8(16, 16).save(&p)?;
        } else {
            image::DynamicImage::new_rgb8(16, 16).save(&p)?;
        }
        let bytes = fs::read(&p)?;
        assert!(media::inspect(&p, ext, &bytes, bytes.len() as u64)?.preview);
        let out = media::render(&p, 128)?;
        assert!(image::load_from_memory(&out).is_ok());
    }
    for (name, header) in [
        ("test.pdf", "%PDF-1.4"),
        ("test.mp3", "ID3data"),
        ("test.woff", "wOFFdata"),
        ("test.mp4", "0000ftypisom"),
    ] {
        fs::write(src.join(name), header)?;
    }
    let r = import(&lib, &src)?;
    assert_eq!(r.failed, 0, "{:?}", r.errors);
    assert_eq!(r.imported, 11);
    Ok(())
}

#[test]
fn sort_groups_and_ranges_follow_real_imports() -> Result<()> {
    use crate::catalog::RangeSelection;
    let (_d, mut lib, src) = setup()?;
    for (name, w, h) in [
        ("gamma.png", 70, 40),
        ("Alpha.png", 30, 60),
        ("Beta.png", 30, 40),
    ] {
        image::DynamicImage::new_rgb8(w, h).save(src.join(name))?;
    }
    fs::write(src.join("Photo.jpg"), PHOTO)?;
    assert_eq!(import(&lib, &src)?.imported, 4);
    let mut q = query("all", "");
    for key in [
        "name", "added", "modified", "width", "height", "bytes", "format", "ratio", "favorite",
    ] {
        q.order = key.to_string();
        q.direction = "asc".into();
        let asc = lib.page(q.clone(), 0, 4)?;
        if key == "ratio" {
            assert_eq!(asc.items[0].name, "Alpha.png");
        }
        q.direction = "desc".into();
        let desc = lib.page(q.clone(), 0, 4)?;
        assert!(asc
            .items
            .iter()
            .map(|a| a.id)
            .eq(desc.items.iter().rev().map(|a| a.id)));
    }
    q.order = "name".into();
    q.direction = "asc".into();
    for key in ["bytes", "added", "modified", "format"] {
        q.group = key.into();
        let p = lib.page(q.clone(), 0, 2)?;
        assert_eq!(p.groups.iter().map(|g| g.1).sum::<usize>(), 4);
        assert!(lib.page(q.clone(), 2, 2)?.groups.is_empty());
    }
    let p = lib.page(q.clone(), 0, 4)?;
    assert_eq!(
        p.groups,
        vec![("JPG".to_string(), 1), ("PNG".to_string(), 3)]
    );
    assert_eq!(p.items[1].name, "Alpha.png");
    let spec = || RangeSelection {
        query: q.clone(),
        total: 4,
        revision: p.revision,
        ranges: vec![(0, 1), (2, 4)],
    };
    let ids = lib.resolve(spec())?;
    assert_eq!(ids, vec![p.items[0].id, p.items[2].id, p.items[3].id]);
    assert!(lib
        .resolve(RangeSelection {
            ranges: vec![(0, 3), (1, 4)],
            ..spec()
        })
        .is_err());
    manage::change(&mut lib.db, &ids, "trash")?;
    assert!(lib.resolve(spec()).is_err());
    assert_eq!(lib.page(q.clone(), 0, 4)?.total, 1);
    manage::change(&mut lib.db, &ids, "restore")?;
    assert_eq!(lib.page(q.clone(), 0, 4)?.total, 4);
    assert!(lib
        .page(
            Query {
                order: "unknown".into(),
                ..q
            },
            0,
            2
        )
        .is_err());
    Ok(())
}

#[test]
fn grouped_snapshot_is_stable_during_prepend() -> Result<()> {
    use crate::catalog::RangeSelection;
    let (_d, mut lib, src) = setup()?;
    generate(&src, 10)?;
    import(&lib, &src)?;
    let q = Query {
        group: "format".into(),
        ..query("all", "")
    };
    let before = lib.page(q.clone(), 0, 10)?;
    let extra = src.join("arrival.jpg");
    fs::write(&extra, PHOTO)?;
    import(&lib, &extra)?;
    let pinned = lib.page_at(q.clone(), 0, 10, Some(10))?;
    assert_eq!(pinned.total, 10);
    assert_eq!(pinned.items[0].id, before.items[0].id);
    assert!(lib
        .resolve(RangeSelection {
            query: q.clone(),
            revision: pinned.revision,
            ranges: vec![(0, 10)],
            total: 10
        })
        .is_err());
    let fresh = lib.page(q, 0, 10)?;
    assert_eq!(fresh.total, 11);
    assert_eq!(fresh.items[0].name, "arrival.jpg");
    Ok(())
}

#[test]
fn managed_grid_tiers_share_a_bounded_preview() -> Result<()> {
    let (_d, mut lib, src) = setup()?;
    image::DynamicImage::new_rgb8(2048, 1024).save(src.join("wide.png"))?;
    assert_eq!(import(&lib, &src)?.imported, 1);
    let (path, side) = storage::managed_info(&lib.root, &lib.db, 1)?;
    assert_eq!(side, 2048);
    let root = lib.root.clone();
    let budget = 16 << 20;
    for (edge, should_generate) in [(128, true), (256, false)] {
        let mut generated = false;
        let prior = thumbnails::previous(&lib.db, -1, 512)?;
        let (data, version, changed) = thumbnails::from_preview(
            &root,
            -1,
            edge,
            None,
            &path,
            None,
            || Ok(prior),
            |stamp, bytes| {
                generated = true;
                assert_eq!(image::load_from_memory(bytes)?.width(), 512);
                lib.store_thumb(-1, 512, stamp, bytes, true, budget)
            },
        )?;
        assert_eq!(generated, should_generate);
        assert_eq!(image::load_from_memory(&data)?.width(), edge);
        lib.store_thumb(-1, edge, &version, &data, changed, budget)?;
        let hit = thumbnails::from_preview(
            &root,
            -1,
            edge,
            Some(version),
            &path,
            None,
            || panic!("small tier already cached"),
            |_, _| unreachable!(),
        )?;
        assert!(!hit.2);
    }
    lib.trim_step(0, 64)?;
    assert!(thumbnails::previous(&lib.db, -1, 512)?.is_none());
    Ok(())
}

#[test]
fn foreground_priority_ends_with_the_last_query() {
    let control = std::sync::Arc::new(Control::default());
    let first = control.foreground();
    let second = control.foreground();
    drop(first);
    assert_eq!(control.readers.load(SeqCst), 1);
    drop(second);
    assert_eq!(control.readers.load(SeqCst), 0);
}

#[test]
fn reused_import_buffer_preserves_chunk_boundaries_and_digests() -> Result<()> {
    let (_d, lib, src) = setup()?;
    let stage = storage::staging(&lib.root)?;
    let mut buffer = vec![0; 256 * 1024];
    for len in [
        buffer.len() + 1,
        buffer.len(),
        PHOTO.len(),
        buffer.len() * 2 + 199,
    ] {
        let mut data = PHOTO.to_vec();
        data.resize(len, 118);
        let path = src.join("photo.jpg");
        fs::write(&path, &data)?;
        let copy = prepare::copy(&path, &stage, &Control::default(), &mut buffer)?;
        assert_eq!(copy.bytes, len as u64);
        assert_eq!((copy.media.width, copy.media.height), (306, 306));
        let staged = copy.file.unwrap();
        assert_eq!(fs::read(staged.path())?, data);
        storage::verify(staged.path(), &copy.hash)?;
    }
    Ok(())
}

#[test]
fn occupied_or_linked_storage_is_never_replaced() -> Result<()> {
    let (_d, lib, src) = setup()?;
    let key = "ab".repeat(32);
    let dest = storage::target(&lib.root, &key, "jpg", true)?;
    fs::write(&dest, b"keep")?;
    assert!(storage::target(&lib.root, &key, "jpg", true).is_err());
    assert_eq!(fs::read(&dest)?, b"keep");
    #[cfg(unix)]
    {
        let link = lib.root.join("originals/cd");
        std::os::unix::fs::symlink(&src, &link)?;
        assert!(storage::target(&lib.root, &"cd".repeat(32), "jpg", true).is_err());
        assert!(storage::target(&lib.root, &"cd".repeat(32), "jpg", false).is_err());
    }
    assert!(src.is_dir());
    Ok(())
}

#[test]
fn failed_indexed_batch_rolls_back_and_recovers_published_files() -> Result<()> {
    let (_d, lib, src) = setup()?;
    generate(&src, 1)?;
    lib.db.execute_batch(
        "CREATE TRIGGER fail_batch AFTER UPDATE OF revision ON sequence
         BEGIN SELECT RAISE(ABORT, 'interrupted batch'); END;",
    )?;
    let error = import(&lib, &src).err().expect("batch should fail");
    assert!(error.to_string().contains("interrupted batch"));
    let count = |table: &str| {
        lib.db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                r.get::<_, i64>(0)
            })
    };
    for table in ["assets", "managed", "positions", "search"] {
        assert_eq!(count(table)?, 0);
    }
    assert_eq!(count("pending")?, 1);
    lib.db.execute_batch("DROP TRIGGER fail_batch")?;
    let root = lib.root.clone();
    drop(lib);
    let reopened = library::open(&root)?;
    assert_eq!(import(&reopened, &src)?.imported, 1);
    assert_eq!(reopened.info(1)?.counts["all"], 1);
    Ok(())
}
