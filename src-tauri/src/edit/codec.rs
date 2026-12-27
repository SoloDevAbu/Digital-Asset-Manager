use super::engine::{bounds, Recipe, Size};
use anyhow::{bail, ensure, Context, Result};
use image::{
    codecs::{jpeg, png, webp},
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, RgbaImage,
};
use std::io::Cursor;

pub struct Source {
    pub img: RgbaImage,
    pub size: Size,
    pub exif: Option<Vec<u8>>,
}
pub fn decode(bytes: &[u8], edge: Option<u32>, stamp: bool) -> Result<Source> {
    ensure!(bytes.len() <= 128 << 20, "Encoded image exceeds 128 MiB");
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(128 << 20);
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    let reader = Cursor::new(bytes);
    let mut dec: Box<dyn ImageDecoder> = match image::guess_format(bytes)? {
        ImageFormat::Png => {
            let d = png::PngDecoder::with_limits(reader, limits.clone())?;
            ensure!(
                !d.is_apng()?,
                "Animated PNG is unsupported. Extract a still first."
            );
            Box::new(d)
        }
        ImageFormat::WebP => {
            let d = webp::WebPDecoder::new(reader)?;
            ensure!(
                !d.has_animation(),
                "Animated WebP is unsupported. Extract a still first."
            );
            Box::new(d)
        }
        ImageFormat::Jpeg => {
            ensure!(
                !bytes.windows(4).any(|x| x == b"MPF\0"),
                "Multi-picture JPEG is unsupported"
            );
            Box::new(jpeg::JpegDecoder::new(reader)?)
        }
        _ => {
            bail!("Edit a static JPEG, PNG or WebP. Animated and multipage files are unsupported.")
        }
    };
    dec.set_limits(limits)?;
    let (w, h) = bounds(dec.dimensions())?;
    ensure!(
        dec.total_bytes() <= 128 << 20 && (!stamp || w as u64 * h as u64 <= 8_000_000),
        "Image exceeds decoding budget"
    );
    let orientation = dec.orientation()?;
    let exif = dec.exif_metadata()?;
    ensure!(
        exif.as_ref().is_none_or(|e| e.len() <= 1 << 20),
        "EXIF exceeds safety limit"
    );
    let icc = dec.icc_profile()?;
    let mut img = DynamicImage::from_decoder(dec)?;
    img.apply_orientation(orientation);
    let size = (img.width(), img.height());
    if let Some(n) = edge {
        if size.0.max(size.1) > n {
            img = img.thumbnail(n, n)
        }
    }
    let mut img = img.into_rgba8();
    if let Some(icc) = icc {
        use moxcms::{ColorProfile, Layout};
        ensure!(icc.len() <= 1 << 20, "Oversized ICC profile");
        let profile = ColorProfile::new_from_slice(&icc).context("Invalid color profile")?;
        ensure!(
            profile.color_space == moxcms::DataColorSpace::Rgb,
            "Only RGB ICC profiles can be converted"
        );
        let transform = profile.create_transform_8bit(
            Layout::Rgba,
            &ColorProfile::new_srgb(),
            Layout::Rgba,
            Default::default(),
        )?;
        let mut row = vec![0; img.width() as usize * 4];
        for line in img.chunks_exact_mut(row.len()) {
            transform.transform(line, &mut row)?;
            line.copy_from_slice(&row)
        }
    }
    Ok(Source { img, size, exif })
}
fn metadata(raw: Option<&[u8]>, mode: &str) -> Result<Vec<u8>> {
    use exif::{Context::Gps, In, Tag};
    if mode == "strip" || raw.is_none() {
        return Ok(vec![]);
    }
    let tags = exif::Reader::new()
        .read_raw(raw.unwrap().to_vec())
        .context("Invalid EXIF. Select Strip metadata.")?;
    let mut writer = exif::experimental::Writer::new();
    let mut any = false;
    for f in tags.fields() {
        if f.ifd_num == In::PRIMARY
            && (matches!(
                f.tag,
                Tag::Artist
                    | Tag::Copyright
                    | Tag::ImageDescription
                    | Tag::Make
                    | Tag::Model
                    | Tag::DateTimeOriginal
                    | Tag::LensModel
                    | Tag::ExposureTime
                    | Tag::FNumber
                    | Tag::FocalLength
                    | Tag::PhotographicSensitivity
            ) || mode == "keep" && f.tag.context() == Gps)
        {
            writer.push_field(f);
            any = true;
        }
    }
    let mut buf = Cursor::new(vec![]);
    if any {
        writer.write(&mut buf, true)?
    }
    let data = buf.into_inner();
    ensure!(
        data.len() < 65000,
        "Metadata too large. Select Strip metadata."
    );
    Ok(data)
}
pub fn encode(
    img: &RgbaImage,
    raw: Option<&[u8]>,
    r: &Recipe,
    check: &dyn Fn() -> Result<()>,
) -> Result<Vec<u8>> {
    let meta = metadata(raw, &r.privacy)?;
    let (w, h) = img.dimensions();
    let target = r.target as usize * 1024;
    let mut buf = vec![];
    match r.format.as_str() {
        "jpg" => {
            let mut q = r.quality;
            let rgb: Vec<u8> = img.pixels().flat_map(|p| [p[0], p[1], p[2]]).collect();
            let mut best = None;
            let (mut lo, mut hi) = (1, q);
            for attempt in 0..8 {
                check()?;
                buf.clear();
                let mut enc = jpeg::JpegEncoder::new_with_quality(&mut buf, q);
                if !meta.is_empty() {
                    enc.set_exif_metadata(meta.clone())?
                }
                enc.write_image(&rgb, w, h, image::ExtendedColorType::Rgb8)?;
                if target == 0 || attempt == 0 && buf.len() <= target {
                    break;
                }
                if buf.len() <= target {
                    best = Some(std::mem::take(&mut buf));
                    lo = q + 1
                } else {
                    hi = q - 1
                }
                if lo > hi {
                    break;
                }
                q = if attempt == 0 { 1 } else { (lo + hi) / 2 };
            }
            if let Some(bytes) = best {
                buf = bytes
            }
        }
        "png" => {
            let level = match r.quality {
                0..=33 => png::CompressionType::Fast,
                34..=75 => png::CompressionType::Default,
                _ => png::CompressionType::Best,
            };
            let mut enc =
                png::PngEncoder::new_with_quality(&mut buf, level, png::FilterType::Adaptive);
            if !meta.is_empty() {
                enc.set_exif_metadata(meta)?
            }
            enc.write_image(img, w, h, image::ExtendedColorType::Rgba8)?;
        }
        "webp" => {
            let mut enc = webp::WebPEncoder::new_lossless(&mut buf);
            if !meta.is_empty() {
                enc.set_exif_metadata(meta)?
            }
            enc.write_image(img, w, h, image::ExtendedColorType::Rgba8)?;
        }
        _ => bail!("Invalid format"),
    }
    ensure!(
        buf.len() <= 128 << 20,
        "Output exceeds 128 MiB. Reduce dimensions."
    );
    check()?;
    Ok(buf)
}
