use super::*;
use crate::media;
use image::{metadata::Orientation, AnimationDecoder, DynamicImage, ImageDecoder, RgbaImage};
use std::io::BufReader;

type Payload = (&'static str, Vec<u8>);
fn still(img: DynamicImage) -> Result<Payload> {
    Ok((
        if img.color().has_alpha() {
            "image/png"
        } else {
            "image/jpeg"
        },
        media::encode(&img)?,
    ))
}
fn animated(src: &Source, frames: image::Frames<'_>, edge: u32) -> Result<Payload> {
    // A sequence of length, duration (little endian u32), PNG. Never retain a
    // partial animation when it exceeds the budget. Fall back to frame one.
    let mut packet = vec![];
    let mut weight = 0;
    let mut first = 0;
    for (i, frame) in frames.take(241).enumerate() {
        src.live()?;
        let frame = frame?;
        let (ms, div) = frame.delay().numer_denom_ms();
        let img = DynamicImage::ImageRgba8(frame.into_buffer());
        let img = if img.width().max(img.height()) > edge {
            img.thumbnail(edge, edge)
        } else {
            img
        };
        weight += img.as_bytes().len();
        if (i >= 240 || weight > 32 << 20) && first > 0 {
            return Ok(("image/png", packet[8..first].to_vec()));
        }
        let bytes = media::encode(&img)?;
        packet.extend((bytes.len() as u32).to_le_bytes());
        packet.extend((ms / div.max(1)).clamp(20, 60000).to_le_bytes());
        packet.extend(bytes);
        if first == 0 {
            first = packet.len()
        }
        if packet.len() > 12 << 20 {
            return Ok(("image/png", packet[8..first].to_vec()));
        }
    }
    ensure!(first > 0, "Empty animation");
    if packet.len() == first {
        return Ok(("image/png", packet.split_off(8)));
    }
    Ok(("application/x-dam-frames", packet))
}
fn jpeg(src: &Source, edge: u32) -> Result<DynamicImage> {
    use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
    // Baseline JPEG can take seconds for a poster-size source. Abandon the
    // remaining scan at the next input refill if the viewer moved on.
    struct LiveInput<'a>(&'a Source, File);
    impl Read for LiveInput<'_> {
        fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
            if self.0.stop.load(Relaxed) {
                return Err(std::io::Error::other("Preview closed"));
            }
            self.1.read(bytes)
        }
    }
    let mut dec = Decoder::new(BufReader::with_capacity(
        128 << 10,
        LiveInput(src, File::open(&src.path)?),
    ));
    dec.set_max_decoding_buffer_size(96 << 20);
    dec.read_info()?;
    let info = dec.info().context("Invalid JPEG")?;
    let (w, h) = (info.width as u32, info.height as u32);
    ensure!(
        u64::from(w) * u64::from(h) <= 160_000_000
            && (info.coding_process == CodingProcess::DctSequential || w * h <= 16_000_000),
        "JPEG exceeds budget"
    );
    let scale = |d: u32| (d * edge / w.max(h)).max(1) as u16;
    let (x, y) = dec.scale(scale(w), scale(h))?;
    let (x, y) = (u32::from(x), u32::from(y));
    ensure!(x * y <= 24_000_000, "Scaled pixels exceed budget");
    let data = dec.decode()?;
    Ok(match info.pixel_format {
        PixelFormat::RGB24 => {
            DynamicImage::ImageRgb8(image::RgbImage::from_raw(x, y, data).context("RGB")?)
        }
        PixelFormat::L8 => {
            DynamicImage::ImageLuma8(image::GrayImage::from_raw(x, y, data).context("Gray")?)
        }
        _ => anyhow::bail!("Unsupported JPEG channels"),
    })
}
fn png_rows(src: &Source, edge: u32) -> Result<DynamicImage> {
    let mut decoder = png::Decoder::new(BufReader::new(File::open(&src.path)?));
    decoder.set_limits(png::Limits { bytes: 16 << 20 });
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info()?;
    let (w, h) = reader.info().size();
    ensure!(
        !reader.info().interlaced
            && u64::from(w) * u64::from(h) <= 200_000_000
            && w.max(h) <= 32768,
        "PNG exceeds budget"
    );
    let channels = reader.output_color_type().0.samples();
    let ow = (w * edge / w.max(h)).max(1);
    let oh = (h * edge / w.max(h)).max(1);
    let mut img = RgbaImage::new(ow, oh);
    let mut dst = 0;
    for y in 0..h {
        src.live()?;
        let row = reader.next_row()?.context("Short PNG")?;
        if y != dst * h / oh {
            continue;
        }
        let row = row.data();
        for x in 0..ow {
            let off = (x * w / ow) as usize * channels;
            let pixel = match &row[off..off + channels] {
                [g] => [*g, *g, *g, 255],
                [g, a] => [*g, *g, *g, *a],
                [r, g, b] => [*r, *g, *b, 255],
                [r, g, b, a] => [*r, *g, *b, *a],
                _ => anyhow::bail!("Unknown pixel format"),
            };
            img.put_pixel(x, dst, image::Rgba(pixel));
        }
        dst += 1;
    }
    ensure!(dst == oh, "Missing rows");
    Ok(DynamicImage::ImageRgba8(img))
}
pub(super) fn render(src: &Source, edge: u32) -> Result<Payload> {
    ensure!(src.bytes <= 128 << 20, "File exceeds budget");
    let path = &src.path;
    if src.mime == "image/svg+xml" {
        return Ok(("image/png", media::render(path, edge)?));
    }
    if matches!(src.mime, "image/avif" | "image/heic") {
        ensure!(src.bytes <= 12 << 20, "File exceeds budget");
        let data = fs::read(path)?;
        let mut found = false;
        for p in data.windows(16).filter(|w| w.starts_with(b"ispe")) {
            let axis = |i| u32::from_be_bytes(p[i..i + 4].try_into().unwrap());
            ensure!(
                axis(8).max(axis(12)) <= 8192
                    && u64::from(axis(8)) * u64::from(axis(12)) <= 16_000_000,
                "Unsupported dimensions"
            );
            found = true;
        }
        ensure!(found, "Unknown dimensions");
        return Ok((src.mime, data));
    }
    let mut dec = media::decoder(path)?;
    let (w, h) = dec.dimensions();
    let pixels = u64::from(w) * u64::from(h);
    let side = w.max(h);
    ensure!(pixels > 0 && side <= 32768, "Invalid image bounds");
    let orientation = dec.orientation().unwrap_or(Orientation::NoTransforms);
    let small = pixels <= 25_000_000 && dec.total_bytes() <= 96 << 20;
    if small && pixels <= 4_000_000 && src.bytes <= 16 << 20 {
        let input = || File::open(path).map(BufReader::new);
        if src.mime == "image/gif" {
            return animated(
                src,
                image::codecs::gif::GifDecoder::new(input()?)?.into_frames(),
                edge,
            );
        }
        if src.mime == "image/webp" {
            let webp = image::codecs::webp::WebPDecoder::new(input()?)?;
            if webp.has_animation() {
                return animated(src, webp.into_frames(), edge);
            }
        }
    }
    if side <= edge && src.bytes <= 12 << 20 && matches!(src.mime, "image/jpeg" | "image/png") {
        // WebView applies EXIF and embedded color profiles on this path.
        return Ok((src.mime, fs::read(path)?));
    }
    src.live()?;
    let mut img = match src.mime {
        "image/jpeg" if !small || side >= 2 * edge => {
            drop(dec);
            jpeg(src, edge)?
        }
        "image/png" if !small || side >= 2 * edge => {
            drop(dec);
            png_rows(src, edge)?
        }
        _ => {
            ensure!(small, "Decode exceeds budget");
            DynamicImage::from_decoder(dec)?
        }
    };
    src.live()?;
    if img.width().max(img.height()) > edge {
        img = img.thumbnail(edge, edge)
    }
    img.apply_orientation(orientation);
    still(img)
}
