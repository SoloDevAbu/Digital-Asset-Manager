use super::*;
use image::{Rgba, RgbaImage};
pub fn defaults() -> Recipe {
    serde_json::from_str(include_str!("../../../src/edit/defaults.json")).unwrap()
}
fn sample(w: u32, h: u32) -> Source {
    Source {
        img: RgbaImage::from_fn(w, h, |x, y| {
            Rgba([
                x as u8,
                y as u8,
                (x * y) as u8,
                if x == 0 { 0 } else { 255 },
            ])
        }),
        size: (w, h),
        exif: None,
    }
}
#[test]
fn transform_bounds_and_pixels() -> Result<()> {
    let mut r = defaults();
    r.format = "png".into();
    r.crop = Some([2, 1, 5, 3]);
    r.angle = 90.;
    let src = sample(10, 6);
    let (img, sz) = engine::render(Cow::Borrowed(&src.img), src.size, &r, None, false, &|| {
        Ok(())
    })?;
    assert_eq!(sz, (3, 5));
    assert_eq!(img.get_pixel(0, 0), src.img.get_pixel(2, 3));
    r.flip_x = true;
    r.flip_y = true;
    assert_eq!(
        engine::render(Cow::Borrowed(&src.img), src.size, &r, None, false, &|| Ok(
            ()
        ))?
        .0
        .get_pixel(0, 0),
        src.img.get_pixel(6, 1)
    );
    r.crop = None;
    r.angle = 0.;
    r.width = 6;
    r.height = 6;
    r.percent = 50.;
    for (mode, size) in [
        ("fit", (6, 4)),
        ("fill", (6, 6)),
        ("long", (6, 4)),
        ("short", (10, 6)),
        ("percent", (5, 3)),
        ("exact", (6, 6)),
    ] {
        r.mode = mode.into();
        assert_eq!(r.geometry(src.size)?.2, size);
    }
    r.width = 300;
    r.height = 300;
    r.limit = true;
    assert_eq!(r.geometry(src.size)?.2, (6, 6));
    r.angle = 45.;
    assert_eq!(r.geometry(src.size)?.2, (9, 9));
    r.crop = Some([u32::MAX, 0, 1, 1]);
    assert!(r.geometry(src.size).is_err());
    assert!(engine::bounds((65535, 65535)).is_err());
    assert!(codec::decode(b"not a photo", None, false).is_err());
    Ok(())
}
#[test]
fn watermark_alpha_and_cancel() -> Result<()> {
    let mut r = defaults();
    r.mark = "image".into();
    r.scale = 20.;
    r.margin = 1;
    r.opacity = 100.;
    r.format = "png".into();
    let src = sample(10, 10);
    let mark = RgbaImage::from_pixel(2, 2, Rgba([255, 0, 0, 255]));
    let (img, _) = engine::render(
        Cow::Borrowed(&src.img),
        src.size,
        &r,
        Some(&mark),
        false,
        &|| Ok(()),
    )?;
    assert_eq!(img[(7, 7)], mark[(0, 0)]);
    assert_eq!(img[(9, 9)], src.img[(9, 9)]);
    assert_eq!(img[(0, 0)][3], 0);
    assert!(engine::render(
        Cow::Borrowed(&src.img),
        src.size,
        &r,
        Some(&mark),
        false,
        &|| anyhow::bail!("cancelled")
    )
    .is_err());
    r.mark = "off".into();
    r.format = "jpg".into();
    assert_eq!(
        engine::render(Cow::Borrowed(&src.img), src.size, &r, None, false, &|| Ok(
            ()
        ))?
        .0[(0, 0)],
        Rgba([255; 4])
    );
    Ok(())
}
#[test]
fn actual_encoded_exif_and_transparency() -> Result<()> {
    use exif::{Field, In, Tag, Value};
    let mut raw = std::io::Cursor::new(vec![]);
    let fields = [
        Field {
            tag: Tag::Artist,
            ifd_num: In::PRIMARY,
            value: Value::Ascii(vec![b"Studio".to_vec()]),
        },
        Field {
            tag: Tag::GPSLatitudeRef,
            ifd_num: In::PRIMARY,
            value: Value::Ascii(vec![b"N".to_vec()]),
        },
        Field {
            tag: Tag::Orientation,
            ifd_num: In::PRIMARY,
            value: Value::Short(vec![6]),
        },
    ];
    let mut wr = exif::experimental::Writer::new();
    for f in &fields {
        wr.push_field(f)
    }
    wr.write(&mut raw, true)?;
    let src = sample(32, 16);
    let mut r = defaults();
    for format in ["jpg", "png", "webp"] {
        r.format = format.into();
        for mode in ["keep", "gps", "strip"] {
            r.privacy = mode.into();
            let data = codec::encode(&src.img, Some(raw.get_ref()), &r, &|| Ok(()))?;
            let decoded = codec::decode(&data, None, false)?;
            assert_eq!(decoded.size, src.size);
            if format != "jpg" {
                assert_eq!(decoded.img[(1, 2)], src.img[(1, 2)]);
                assert_eq!(decoded.img[(0, 2)][3], 0)
            }
            if mode == "strip" {
                assert!(decoded.exif.is_none());
                continue;
            }
            let ex = exif::Reader::new().read_raw(decoded.exif.context("missing metadata")?)?;
            assert!(ex.get_field(Tag::Artist, In::PRIMARY).is_some());
            assert!(ex.get_field(Tag::Orientation, In::PRIMARY).is_none());
            assert_eq!(
                ex.get_field(Tag::GPSLatitudeRef, In::PRIMARY).is_some(),
                mode == "keep"
            );
        }
    }
    Ok(())
}
#[test]
fn transactional_upgrade() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let lib = library::create(tmp.path(), "Lab")?;
    let root = lib.root.clone();
    lib.db.execute_batch("DROP TABLE board_items; DROP TABLE boards; DROP TABLE image_lineage;DROP TABLE image_recipes;PRAGMA user_version=9;CREATE TABLE image_lineage(bad)")?;
    drop(lib);
    assert!(library::open(&root).is_err());
    let db = library::writer(&root)?;
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))?,
        9
    );
    db.execute_batch("DROP TABLE image_lineage")?;
    drop(db);
    let lib = library::open(&root)?;
    assert_eq!(
        lib.db
            .query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))?,
        12
    );
    Ok(())
}
#[test]
fn orientation_and_size_target() -> Result<()> {
    use exif::{Field, In, Tag, Value};
    use image::{codecs::jpeg::JpegEncoder, ImageEncoder};
    let mut raw = std::io::Cursor::new(vec![]);
    let field = Field {
        tag: Tag::Orientation,
        ifd_num: In::PRIMARY,
        value: Value::Short(vec![6]),
    };
    let mut wr = exif::experimental::Writer::new();
    wr.push_field(&field);
    wr.write(&mut raw, true)?;
    let mut bytes = vec![];
    let mut enc = JpegEncoder::new(&mut bytes);
    enc.set_exif_metadata(raw.into_inner())?;
    enc.write_image(&[100; 600], 20, 10, image::ExtendedColorType::Rgb8)?;
    assert_eq!(codec::decode(&bytes, None, false)?.size, (10, 20));
    let mut r = defaults();
    let pixels = sample(320, 320);
    let high = codec::encode(&pixels.img, None, &r, &|| Ok(()))?;
    r.target = 10;
    let smaller = codec::encode(&pixels.img, None, &r, &|| Ok(()))?;
    assert!(smaller.len() <= 10240 && smaller.len() < high.len());
    r.target = 1;
    assert!(codec::encode(&pixels.img, None, &r, &|| Ok(()))?.len() > 1024);
    Ok(())
}
#[test]
#[ignore = "release profile for 4K/8K processing and sequential batches"]
fn edit_benchmark() -> Result<()> {
    use std::time::Instant;
    for width in [3840, 7680] {
        let src = sample(width, width * 9 / 16);
        let mut r = defaults();
        r.exposure = 0.4;
        r.flip_x = true;
        r.mode = "long".into();
        r.width = width / 2;
        let start = Instant::now();
        let (pixels, size) =
            engine::render(Cow::Owned(src.img), src.size, &r, None, false, &|| Ok(()))?;
        eprintln!("{} -> {:?} {:?}", width, size, start.elapsed());
        for format in ["jpg", "png", "webp"] {
            r.format = format.into();
            r.quality = 72;
            let t = Instant::now();
            let data = codec::encode(&pixels, None, &r, &|| Ok(()))?;
            eprintln!(
                "{} {} {} bytes {:?} {:.2} MP/s",
                width,
                format,
                data.len(),
                t.elapsed(),
                size.0 as f64 * size.1 as f64 / 1e6 / t.elapsed().as_secs_f64()
            );
            assert_eq!(codec::decode(&data, None, false)?.size, size);
        }
    }
    let mut r = defaults();
    r.mode = "fit".into();
    r.width = 320;
    r.height = 320;
    r.saturation = 25.;
    let files = (0..16)
        .map(|i| std::fs::read(format!("../tests/fixtures/{i}.jpg")))
        .collect::<std::io::Result<Vec<_>>>()?;
    for n in [100, 1000] {
        let start = Instant::now();
        let mut bytes = 0;
        for i in 0..n {
            let src = codec::decode(&files[i % 16], None, false)?;
            r.brightness = (i % 49) as f32 - 24.;
            let (img, _) =
                engine::render(Cow::Owned(src.img), src.size, &r, None, false, &|| Ok(()))?;
            bytes += codec::encode(&img, None, &r, &|| Ok(()))?.len();
        }
        eprintln!(
            "batch {n} {bytes} bytes {:?} {:.2} images/s",
            start.elapsed(),
            n as f64 / start.elapsed().as_secs_f64()
        );
    }
    Ok(())
}

#[test]
fn bounded_intermediate_and_privacy_defaults() -> Result<()> {
    let mut r = defaults();
    assert_eq!(r.privacy, "strip");
    r.mode = "exact".into();
    r.width = 1;
    r.height = 32000;
    assert!(engine::render(
        Cow::Owned(sample(32000, 1).img),
        (32000, 1),
        &r,
        None,
        false,
        &|| Ok(())
    )
    .is_err());
    Ok(())
}
#[test]
fn catalog_round_trip_and_pause() -> Result<()> {
    use crate::{
        import::{self, Control, Sources},
        organization::Request,
    };
    let tmp = tempfile::tempdir()?;
    let mut lib = library::create(tmp.path(), "Edits")?;
    let path = tmp.path().join("Test.jpg");
    std::fs::write(&path, include_bytes!("../../../tests/fixtures/1.jpg"))?;
    let ctrl = Control::default();
    ctrl.set("pause");
    std::thread::scope(|scope| -> Result<()> {
        let worker = scope.spawn(|| ctrl.check());
        ctrl.set("resume");
        worker.join().unwrap()
    })?;
    import::run(&lib.root, Sources::Paths(vec![path]), 1, &ctrl, |_| {})?;
    let id = lib
        .db
        .query_row("SELECT asset FROM managed", [], |r| r.get::<_, i64>(0))?;
    let choices = catalog_data(
        &mut lib,
        Request {
            action: "choices".into(),
            kind: "image".into(),
            ..Default::default()
        },
    )?;
    assert_eq!(choices[0][0], id);
    let req = Request {
        id,
        action: "save".into(),
        name: "Example".into(),
        data: serde_json::to_value(defaults())?,
        ..Default::default()
    };
    catalog_data(&mut lib, req)?;
    let root = lib.root.clone();
    drop(lib);
    let mut lib = library::open(&root)?;
    let data = catalog_data(
        &mut lib,
        Request {
            id,
            ..Default::default()
        },
    )?;
    assert_eq!(data["recipes"][0]["name"], "Example");
    Ok(())
}

#[test]
fn reuse_decode_without_mutating_preview() -> Result<()> {
    for crop in [None, Some([0, 0, 128, 90]), Some([10, 6, 80, 64])] {
        let src = sample(128, 90);
        let mut r = defaults();
        r.format = "png".into();
        r.exposure = 0.35;
        r.flip_y = true;
        r.crop = crop;
        let render = |img| engine::render(img, src.size, &r, None, false, &|| Ok(()));
        let original = src.img.clone();
        let (cached, _) = render(Cow::Borrowed(&src.img))?;
        assert_eq!(original, src.img);
        let ptr = original.as_ptr();
        let (owned, _) = render(Cow::Owned(original))?;
        if cached.dimensions() == src.size {
            assert_eq!(owned.as_ptr(), ptr);
        }
        assert_eq!(cached, owned);
        for format in ["jpg", "png", "webp"] {
            r.format = format.into();
            assert_eq!(
                codec::encode(&cached, None, &r, &|| Ok(()))?,
                codec::encode(&owned, None, &r, &|| Ok(()))?
            );
        }
    }
    Ok(())
}
