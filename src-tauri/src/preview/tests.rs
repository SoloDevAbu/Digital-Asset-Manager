use super::*;

fn fixture(path: PathBuf, mime: &'static str) -> Source {
    Source {
        token: "abc".into(),
        stamp: "test".into(),
        bytes: path.metadata().unwrap().len(),
        mime,
        path,
        codec: String::new(),
        stop: Arc::default(),
        url: None,
        address: None,
    }
}
#[test]
fn read_capability_limits_and_revocation() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("sample.pdf");
    fs::write(&path, b"%PDF-1.5 content")?;
    let state = State::default();
    let source = Arc::new(fixture(path.clone(), "application/pdf"));
    state
        .viewer
        .leases
        .lock()
        .unwrap()
        .push_back(source.clone());
    let request = |path: &str| Request::builder().uri(path).body(vec![]).unwrap();
    assert_eq!(respond(&state, request("/abc.1.4")).body(), b"PDF");
    assert_eq!(respond(&state, request("/bad.1.4")).status(), 404);
    let part = respond(
        &state,
        Request::builder()
            .uri("/abc")
            .header("Range", "bytes=0-3")
            .body(vec![])?,
    );
    assert_eq!(part.status(), 206);
    assert_eq!(part.body(), b"%PDF");
    assert_eq!(fs::read(&path)?, b"%PDF-1.5 content");
    fs::remove_file(path)?;
    assert_eq!(respond(&state, request("/abc")).status(), 404);
    state.viewer.clear();
    assert!(source.live().is_err() && state.viewer.find("abc").is_err());
    Ok(())
}
#[test]
fn orientation_and_pixels_are_preserved() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("upright.jpg");
    let jpeg = include_bytes!("../../../tests/samples/Orbit.jpg");
    // EXIF orientation 6 (90 degrees clockwise), little-endian TIFF.
    let block=b"\xff\xe1\x00\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    let bytes = [&jpeg[..2], block, &jpeg[2..]].concat();
    fs::write(&path, &bytes)?;
    let src = fixture(path.clone(), "image/jpeg");
    let (_, result) = raster::render(&src, 128)?;
    let image = image::load_from_memory(&result)?;
    assert_eq!((image.width(), image.height()), (72, 128));
    assert_eq!(fs::read(&path)?, bytes);
    Ok(())
}
#[test]
fn downsampling_alpha_corruption_and_stop() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("alpha.png");
    let pixels = image::RgbaImage::from_pixel(512, 256, image::Rgba([231, 12, 60, 80]));
    pixels.save(&path)?;
    let src = fixture(path.clone(), "image/png");
    let (_, data) = raster::render(&src, 128)?;
    let result = image::load_from_memory(&data)?.to_rgba8();
    assert_eq!(result.dimensions(), (128, 64));
    assert_eq!(result.get_pixel(100, 50).0, [231, 12, 60, 80]);
    src.close();
    assert!(raster::render(&src, 128).is_err());
    fs::write(&path, b"\x89PNGbroken")?;
    let mut src = fixture(path, "image/png");
    assert!(raster::render(&src, 128).is_err());
    src.bytes = 129 << 20;
    assert!(raster::render(&src, 128).is_err());
    Ok(())
}
#[test]
fn svg_active_content_is_never_delivered() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("a.svg");
    for element in [
        "<script/>",
        "<foreignObject/>",
        "<image href='https://invalid/'/>",
        "<use href='file:///tmp/x'/>",
    ] {
        fs::write(
            &file,
            format!(
                "<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'>{element}</svg>"
            ),
        )?;
        assert!(raster::render(&fixture(file.clone(), "image/svg+xml"), 768).is_err());
    }
    Ok(())
}

#[test]
fn decodes_generated_image_containers() -> Result<()> {
    for ext in ["ico", "bmp", "tiff", "png", "jpg"] {
        let name = if ext == "jpg" { "Orbit" } else { "Swatch" };
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../tests/samples/{name}.{ext}"));
        let mime = image::ImageFormat::from_extension(ext)
            .unwrap()
            .to_mime_type();
        let (_, data) = raster::render(&fixture(path, mime), 768)?;
        let pixels = image::load_from_memory(&data)?;
        assert!(pixels.width() > 0 && pixels.height() > 0);
    }
    Ok(())
}
