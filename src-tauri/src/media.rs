use anyhow::{bail, ensure, Context, Result};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use resvg::{tiny_skia, usvg};
use std::{
    fs,
    io::{BufRead, BufReader, Cursor, Seek},
    path::Path,
};

pub struct Media {
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub preview: bool,
}
fn svg(path: &Path) -> Result<usvg::Tree> {
    ensure!(
        path.metadata()?.len() <= 1_048_576,
        "SVG exceeds preview budget"
    );
    let data = fs::read_to_string(path)?;
    let lower = data.to_ascii_lowercase();
    ensure!(
        ![
            "<!doctype",
            "<!entity",
            "<filter",
            "<pattern",
            "<use",
            "<image",
            "<foreignobject",
            "<script"
        ]
        .iter()
        .any(|s| lower.contains(s))
            && data.matches('<').take(12001).count() <= 12000,
        "Complex SVG"
    );
    let resolvers = usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            resolve_data: Box::new(|_, _, _, _| None),
            resolve_string: Box::new(|_, _, _| None),
        },
        ..Default::default()
    };
    Ok(usvg::Tree::from_str(
        &data,
        &usvg::Options::default(),
        &resolvers,
    )?)
}

pub(crate) fn decoder(path: &Path) -> Result<impl ImageDecoder> {
    decoder_from(BufReader::new(fs::File::open(path)?))
}

fn decoder_from<'a>(input: impl BufRead + Seek + 'a) -> Result<impl ImageDecoder + 'a> {
    let mut reader = ImageReader::new(input).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    limits.max_alloc = Some(128 << 20);
    reader.limits(limits);
    Ok(reader.into_decoder()?)
}

// Use the bytes read for hashing. Large rasters may need data past the first
// chunk, e.g. a TIFF directory near EOF. Keep the same decoder limits there.
pub fn inspect(path: &Path, ext: &str, first: &[u8], size: u64) -> Result<Media> {
    let b = &first[..first.len().min(4096)];
    ensure!(b.len() > 3, "Empty or incomplete file");
    let has = |s: &[u8]| b.windows(s.len()).any(|w| w == s);
    let starts = |s: &[u8]| b.starts_with(s);
    let iso = b.get(4..8) == Some(b"ftyp");
    let zip = starts(b"PK\x03\x04") || starts(b"PK\x05\x06");
    let mut result = Media {
        mime: "",
        width: 0,
        height: 0,
        preview: false,
    };
    if matches!(
        ext,
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "tiff" | "tif" | "ico"
    ) {
        let format = ImageFormat::from_extension(ext).context("Unknown extension")?;
        ensure!(
            image::guess_format(b)? == format,
            "Image does not match extension"
        );
        result.mime = format.to_mime_type();
        if size > 128 << 20 {
            return Ok(result);
        }
        let dimensions = |reader: &mut dyn ImageDecoder| -> Result<(u32, u32, bool)> {
            let (mut w, mut h) = reader.dimensions();
            ensure!(w > 0 && h > 0, "Invalid dimensions");
            if reader.orientation().is_ok_and(|o| o.to_exif() >= 5) {
                std::mem::swap(&mut w, &mut h);
            }
            Ok((
                w,
                h,
                reader.total_bytes() <= 96 << 20 && u64::from(w) * u64::from(h) <= 25_000_000,
            ))
        };
        (result.width, result.height, result.preview) = if size == first.len() as u64 {
            dimensions(&mut decoder_from(Cursor::new(first))?)?
        } else {
            dimensions(&mut decoder(path)?)?
        };
        return Ok(result);
    }
    result.mime = match ext {
        "svg" if has(b"<svg") => {
            if let Ok(tree) = svg(path) {
                let size = tree.size().to_int_size();
                result.width = size.width();
                result.height = size.height();
                result.preview = true;
            }
            "image/svg+xml"
        }
        "avif" if iso && (has(b"avif") || has(b"avis")) => "image/avif",
        "heic" | "heif" if iso => "image/heic",
        "mp4" if iso => "video/mp4",
        "mov" if iso || has(b"moov") || has(b"mdat") => "video/quicktime",
        "webm" if starts(b"\x1aE\xdf\xa3") => "video/webm",
        "mkv" if starts(b"\x1aE\xdf\xa3") => "video/x-matroska",
        "avi" if starts(b"RIFF") && has(b"AVI ") => "video/x-msvideo",
        "mp3" if starts(b"ID3") || b[0] == 255 && b[1] & 224 == 224 => "audio/mpeg",
        "wav" if starts(b"RIFF") && has(b"WAVE") => "audio/wav",
        "flac" if starts(b"fLaC") => "audio/flac",
        "aac" if starts(b"ADIF") || starts(b"ID3") || b[0] == 255 && b[1] & 240 == 240 => {
            "audio/aac"
        }
        "ogg" if starts(b"OggS") => "audio/ogg",
        "m4a" if iso => "audio/mp4",
        "ttf" if starts(b"\0\x01\0\0") || starts(b"true") => "font/ttf",
        "otf" if starts(b"OTTO") || starts(b"\0\x01\0\0") => "font/otf",
        "woff" if starts(b"wOFF") => "font/woff",
        "woff2" if starts(b"wOF2") => "font/woff2",
        "pdf" if has(b"%PDF-") => "application/pdf",
        "psd" | "psb" if starts(b"8BPS") => "image/vnd.adobe.photoshop",
        "ai" if starts(b"%PDF-") || starts(b"%!PS") => "application/illustrator",
        "eps" if starts(b"%!PS") || starts(b"\xc5\xd0\xd3\xc6") => "application/postscript",
        "zip" | "sketch" | "kra" | "idml" | "docx" | "pptx" if zip => "application/zip",
        "blend" if starts(b"BLENDER") => "application/x-blender",
        "fig" if starts(b"fig-kiwi") || zip => "application/x-figma",
        _ => bail!("Unsupported format or invalid file signature"),
    };
    Ok(result)
}
pub fn render(path: &Path, edge: u32) -> Result<Vec<u8>> {
    render_sample(path, edge, None)
}
pub fn sample(path: &Path) -> Result<image::RgbaImage> {
    let mut out = None;
    render_sample(path, 0, Some(&mut out))?;
    out.context("No pixel sample")
}
fn sample_pixels(img: &DynamicImage, profile: Option<Vec<u8>>) -> image::RgbaImage {
    let mut rgba = img
        .resize_exact(
            img.width().min(64),
            img.height().min(64),
            image::imageops::FilterType::Nearest,
        )
        .into_rgba8();
    if let Some(data) = profile.filter(|x| x.len() <= 1 << 20) {
        use moxcms::{ColorProfile, Layout};
        if let Ok(transform) = ColorProfile::new_from_slice(&data).and_then(|p| {
            p.create_transform_8bit(
                Layout::Rgba,
                &ColorProfile::new_srgb(),
                Layout::Rgba,
                Default::default(),
            )
        }) {
            let mut output = rgba.clone();
            if transform.transform(&rgba, &mut output).is_ok() {
                rgba = output;
            }
        }
    }
    rgba
}
pub fn render_sample(
    path: &Path,
    edge: u32,
    mut sample: Option<&mut Option<image::RgbaImage>>,
) -> Result<Vec<u8>> {
    ensure!(
        path.metadata()?.len() <= 128 << 20,
        "Original exceeds preview budget"
    );
    let img = if path.extension().is_some_and(|e| e == "svg") {
        let tree = svg(path)?;
        let size = tree.size();
        let scale = (if edge == 0 { 128 } else { edge }) as f32 / size.width().max(size.height());
        let mut pixels = tiny_skia::Pixmap::new(
            (size.width() * scale).round().max(1.) as u32,
            (size.height() * scale).round().max(1.) as u32,
        )
        .context("Invalid SVG bounds")?;
        resvg::render(
            &tree,
            tiny_skia::Transform::from_scale(scale, scale),
            &mut pixels.as_mut(),
        );
        let mut rgba = image::RgbaImage::from_raw(pixels.width(), pixels.height(), pixels.take())
            .context("SVG pixels")?;
        for p in rgba.pixels_mut() {
            let a = u32::from(p[3]);
            if a > 0 && a < 255 {
                for c in &mut p.0[..3] {
                    *c = (u32::from(*c) * 255 / a).min(255) as u8;
                }
            }
        }
        let image = DynamicImage::ImageRgba8(rgba);
        if edge == 0 {
            *sample.unwrap() = Some(sample_pixels(&image, None));
            return Ok(vec![]);
        }
        image
    } else {
        let mut dec = decoder(path)?;
        let (w, h) = dec.dimensions();
        ensure!(
            u64::from(w) * u64::from(h) <= 25_000_000 && dec.total_bytes() <= 96 << 20,
            "Image exceeds preview budget"
        );
        let orient = dec
            .orientation()
            .unwrap_or(image::metadata::Orientation::NoTransforms);
        let profile = sample
            .as_ref()
            .and_then(|_| dec.icc_profile().ok().flatten());
        let decoded = DynamicImage::from_decoder(dec)?;
        if let Some(out) = sample.take() {
            *out = Some(sample_pixels(&decoded, profile));
            if edge == 0 {
                return Ok(vec![]);
            }
        }
        let mut img = if w <= edge && h <= edge {
            decoded
        } else {
            decoded.thumbnail(edge, edge)
        };
        img.apply_orientation(orient);
        img
    };
    encode(&img)
}
pub fn encode(img: &DynamicImage) -> Result<Vec<u8>> {
    let mut data = vec![];
    if img.color().has_alpha() {
        img.write_to(&mut Cursor::new(&mut data), ImageFormat::Png)?;
    } else {
        let mut encoder = JpegEncoder::new_with_quality(&mut data, 85);
        if let Some(rgb) = img.as_rgb8() {
            encoder.encode_image(rgb)?;
        } else {
            encoder.encode_image(&img.to_rgb8())?;
        }
    }
    Ok(data)
}
