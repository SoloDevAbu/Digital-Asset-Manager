//! V1 order: orientation and sRGB, crop, resize, flip, rotation, tone,
//! sharpening and blur, watermark, flatten if JPEG, then encode.
use anyhow::{bail, ensure, Context, Result};
use image::{imageops as ops, Pixel, Rgba, RgbaImage as Pixels};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Recipe {
    pub version: u8,
    pub crop: Option<[u32; 4]>,
    pub mode: String,
    pub width: u32,
    pub height: u32,
    pub percent: f32,
    pub limit: bool,
    pub angle: f32,
    pub flip_x: bool,
    pub flip_y: bool,
    pub background: String,
    pub clear: bool,
    pub brightness: f32,
    pub exposure: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub gray: bool,
    pub sharp: f32,
    pub blur: f32,
    pub format: String,
    pub quality: u8,
    pub target: u32,
    pub privacy: String,
    pub mark: String,
    pub text: String,
    pub font: i64,
    pub size: u32,
    pub color: String,
    pub tracking: f32,
    pub logo: i64,
    pub scale: f32,
    pub opacity: f32,
    pub turn: f32,
    pub x: f32,
    pub y: f32,
    pub margin: u32,
    pub repeat: bool,
    pub gap: u32,
}
pub type Size = (u32, u32);
pub fn bounds((w, h): Size) -> Result<Size> {
    ensure!(
        w > 0 && h > 0 && w <= 32768 && h <= 32768 && w as u64 * h as u64 <= 36_000_000,
        "Use dimensions up to 32,768 per edge and 36 MP"
    );
    Ok((w, h))
}
pub fn rgb(s: &str) -> Result<Rgba<u8>> {
    ensure!(
        s.len() == 7 && s.starts_with('#') && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit),
        "Invalid color"
    );
    let [_, r, g, b] = u32::from_str_radix(&s[1..], 16)?.to_be_bytes();
    Ok(Rgba([r, g, b, 255]))
}
fn scaled((w, h): Size, f: f64) -> Size {
    (
        ((w as f64 * f).round() as u32).max(1),
        ((h as f64 * f).round() as u32).max(1),
    )
}
pub fn factor((w, h): Size, edge: u32) -> f64 {
    (edge as f64 / w.max(h) as f64).min(1.)
}
fn rotated((w, h): Size, a: f32) -> Size {
    if a % 90. == 0. {
        return if a % 180. == 0. { (w, h) } else { (h, w) };
    }
    let (s, c) = (a as f64).to_radians().sin_cos();
    (
        (w as f64 * c.abs() + h as f64 * s.abs()).ceil() as u32,
        (w as f64 * s.abs() + h as f64 * c.abs()).ceil() as u32,
    )
}
impl Recipe {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.version == 1
                && matches!(self.format.as_str(), "jpg" | "png" | "webp")
                && matches!(self.privacy.as_str(), "strip" | "gps" | "keep")
                && matches!(self.mark.as_str(), "off" | "text" | "image"),
            "Unknown recipe option"
        );
        for (v, min, max) in [
            (self.angle, -360., 360.),
            (self.turn, -360., 360.),
            (self.exposure, -5., 5.),
            (self.brightness, -100., 100.),
            (self.contrast, -100., 100.),
            (self.saturation, -100., 100.),
            (self.sharp, 0., 200.),
            (self.blur, 0., 20.),
            (self.tracking, -10., 100.),
            (self.scale, 1., 100.),
            (self.opacity, 0., 100.),
            (self.percent, 0.1, 1000.),
            (self.x, 0., 100.),
            (self.y, 0., 100.),
        ] {
            ensure!(
                (min..=max).contains(&v),
                "Adjustment outside supported range"
            )
        }
        ensure!(
            (1..=100).contains(&self.quality)
                && self.target <= 131072
                && self.text.len() <= 1024
                && (1..=1024).contains(&self.size)
                && self.margin <= 32768
                && self.gap <= 32768,
            "Invalid output or watermark settings"
        );
        rgb(&self.background)?;
        rgb(&self.color)?;
        Ok(())
    }
    pub fn geometry(&self, source: Size) -> Result<([u32; 4], Size, Size)> {
        self.validate()?;
        let [mut x, mut y, mut w, mut h] = self.crop.unwrap_or([0, 0, source.0, source.1]);
        ensure!(
            w > 0
                && h > 0
                && w <= source.0
                && h <= source.1
                && x <= source.0 - w
                && y <= source.1 - h,
            "Crop outside oriented original"
        );
        let (a, b) = (self.width, self.height);
        let mut dest = match self.mode.as_str() {
            "original" => (w, h),
            "exact" => (a, b),
            "percent" => scaled((w, h), self.percent as f64 / 100.),
            "long" | "short" => {
                ensure!(a > 0, "Enter an edge length");
                scaled(
                    (w, h),
                    a as f64
                        / if self.mode == "long" {
                            w.max(h)
                        } else {
                            w.min(h)
                        } as f64,
                )
            }
            "fit" | "fill" => {
                ensure!(a > 0 && b > 0, "Enter a positive width and height");
                let (sx, sy) = (a as f64 / w as f64, b as f64 / h as f64);
                if self.mode == "fit" {
                    scaled((w, h), sx.min(sy))
                } else {
                    let (cw, ch) = scaled((a, b), 1. / sx.max(sy));
                    x += (w - cw) / 2;
                    y += (h - ch) / 2;
                    w = cw;
                    h = ch;
                    (a, b)
                }
            }
            _ => bail!("Unknown resize method"),
        };
        if self.limit && (dest.0 > w || dest.1 > h) {
            dest = scaled(
                dest,
                (w as f64 / dest.0 as f64).min(h as f64 / dest.1 as f64),
            )
        }
        bounds(dest)?;
        Ok(([x, y, w, h], dest, bounds(rotated(dest, self.angle))?))
    }
}
fn premultiply(buf: &mut Pixels, reverse: bool) {
    for p in buf.pixels_mut() {
        let a = p[3] as u32;
        if a == 255 {
            continue;
        }
        for v in &mut p.0[..3] {
            let c = *v as u32;
            *v = if reverse {
                ((c * 255 + a / 2) / a.max(1)).min(255)
            } else {
                (c * a + 127) / 255
            } as u8
        }
    }
}
fn resize(mut img: Pixels, size: Size) -> Result<Pixels> {
    if img.dimensions() == size {
        return Ok(img);
    }
    premultiply(&mut img, false);
    // image first resamples vertically into a 16-byte float pixel buffer.
    // Extreme changes of aspect could exceed both input and output areas.
    ensure!(
        img.width() as u64 * size.1 as u64 <= 36_000_000,
        "Intermediate resize exceeds 36 MP"
    );
    let mut out = ops::resize(&img, size.0, size.1, ops::FilterType::Lanczos3);
    premultiply(&mut out, true);
    Ok(out)
}
type Check<'a> = &'a dyn Fn() -> Result<()>;
fn rotate(mut img: Pixels, angle: f32, bg: Rgba<u8>, check: Check) -> Result<Pixels> {
    match angle.rem_euclid(360.) as i32 {
        0 if angle % 90. == 0. => return Ok(img),
        90 if angle % 90. == 0. => return Ok(ops::rotate90(&img)),
        180 if angle % 90. == 0. => {
            ops::rotate180_in_place(&mut img);
            return Ok(img);
        }
        270 if angle % 90. == 0. => return Ok(ops::rotate270(&img)),
        _ => (),
    }
    let (w, h) = bounds(rotated(img.dimensions(), angle))?;
    let (s, c) = angle.to_radians().sin_cos();
    let mut out = Pixels::from_pixel(w, h, bg);
    premultiply(&mut img, false);
    for (y, row) in out.rows_mut().enumerate() {
        if y % 64 == 0 {
            check()?
        }
        for (x, p) in row.enumerate() {
            let (dx, dy) = (
                x as f32 - (w - 1) as f32 / 2.,
                y as f32 - (h - 1) as f32 / 2.,
            );
            let u = c * dx + s * dy + (img.width() - 1) as f32 / 2.;
            let v = c * dy - s * dx + (img.height() - 1) as f32 / 2.;
            if let Some(mut q) = ops::interpolate_bilinear(&img, u, v) {
                let a = q[3] as u32;
                for b in &mut q.0[..3] {
                    *b = ((*b as u32 * 255 + a / 2) / a.max(1)).min(255) as u8
                }
                *p = q;
            }
        }
    }
    Ok(out)
}
pub fn render(
    pixels: Cow<'_, Pixels>,
    original: Size,
    r: &Recipe,
    stamp: Option<&Pixels>,
    preview: bool,
    check: Check,
) -> Result<(Pixels, Size)> {
    let ([x, y, w, h], size, final_size) = r.geometry(original)?;
    let scale = if preview {
        factor(final_size, 1280)
    } else {
        1.
    };
    let (iw, ih) = pixels.dimensions();
    let cv = |a: u32, b: u32, n: u32| (a as u64 * b as u64 / n as u64) as u32;
    let (l, t) = (cv(x, iw, original.0), cv(y, ih, original.1));
    // Full-resolution renders own the decode. Only previews borrow a cached
    // buffer. Release any uncropped original before allocating the resampler.
    let mut img = if (w, h) == original {
        pixels.into_owned()
    } else {
        let region = ops::crop_imm(
            pixels.as_ref(),
            l,
            t,
            (cv(x + w, iw, original.0) - l).max(1),
            (cv(y + h, ih, original.1) - t).max(1),
        )
        .to_image();
        drop(pixels);
        region
    };
    check()?;
    img = resize(img, scaled(size, scale))?;
    if r.flip_x {
        ops::flip_horizontal_in_place(&mut img)
    }
    if r.flip_y {
        ops::flip_vertical_in_place(&mut img)
    }
    check()?;
    img = rotate(
        img,
        r.angle,
        if r.clear {
            Rgba([0; 4])
        } else {
            rgb(&r.background)?
        },
        check,
    )?;
    if r.gray || r.brightness != 0. || r.exposure != 0. || r.contrast != 0. || r.saturation != 0. {
        let sat = if r.gray { 0. } else { 1. + r.saturation / 100. };
        let mut lut = [0f32; 256];
        for (i, v) in lut.iter_mut().enumerate() {
            let n = i as f32 / 255.;
            let lin = if n <= 0.04045 {
                n / 12.92
            } else {
                ((n + 0.055) / 1.055).powf(2.4)
            } * r.exposure.exp2();
            let tone = if lin <= 0.0031308 {
                lin * 12.92
            } else {
                1.055 * lin.powf(1. / 2.4) - 0.055
            };
            *v = ((tone - 0.5) * (1. + r.contrast / 100.) + 0.5 + r.brightness / 100.) * 255.;
        }
        for (n, p) in img.pixels_mut().enumerate() {
            if n % 65536 == 0 {
                check()?
            }
            let [a, b, c, _] = p.0.map(|v| lut[v as usize]);
            let light = a * 0.2126 + b * 0.7152 + c * 0.0722;
            for v in &mut p.0[..3] {
                *v = (light + (lut[*v as usize] - light) * sat).round() as u8
            }
        }
    }
    check()?;
    if r.sharp > 0. {
        let soft = ops::fast_blur(&img, 1.);
        for (p, b) in img.pixels_mut().zip(soft.pixels()) {
            for i in 0..3 {
                p[i] = (p[i] as f32 + (p[i] as f32 - b[i] as f32) * r.sharp / 100.).round() as u8
            }
        }
    }
    if r.blur > 0. {
        premultiply(&mut img, false);
        img = ops::fast_blur(&img, (r.blur * scale as f32).max(0.1));
        premultiply(&mut img, true)
    }
    check()?;
    if r.mark != "off" {
        let logo = stamp.context("Choose a watermark")?;
        let ratio = if r.mark == "text" {
            r.size as f64 * scale / 256.
        } else {
            final_size.0 as f64 * scale * r.scale as f64 / 100. / logo.width() as f64
        };
        let sz = scaled(logo.dimensions(), ratio);
        let area = |s: Size| s.0 as u64 * s.1 as u64;
        ensure!(
            area(bounds(sz)?) <= 8_000_000 && area(bounds(rotated(sz, r.turn))?) <= 8_000_000,
            "Reduce watermark size"
        );
        let mut mark = rotate(resize(logo.clone(), sz)?, r.turn, Rgba([0; 4]), check)?;
        for p in mark.pixels_mut() {
            p[3] = (p[3] as f32 * r.opacity / 100.).round() as u8
        }
        let margin = (r.margin as f64 * scale).round() as i64;
        let pos = |n: u32, m: u32, v: f32| {
            let room = n as i64 - m as i64;
            let pad = margin.min((room / 2).max(0));
            pad + ((room - 2 * pad) as f32 * v / 100.).round() as i64
        };
        let axis = |n, m, v| {
            let start = pos(n, m, v);
            let step = m as i64 + (r.gap as f64 * scale).round() as i64;
            if r.repeat {
                ((start.rem_euclid(step) - step)..n as i64)
                    .step_by(step as usize)
                    .collect::<Vec<_>>()
            } else {
                vec![start]
            }
        };
        let xs = axis(img.width(), mark.width(), r.x);
        let ys = axis(img.height(), mark.height(), r.y);
        ensure!(xs.len() * ys.len() <= 50000, "Increase watermark spacing");
        for y in ys {
            check()?;
            for &x in &xs {
                ops::overlay(&mut img, &mark, x, y)
            }
        }
    }
    if r.format == "jpg" {
        let bg = rgb(&r.background)?;
        for p in img.pixels_mut() {
            if p[3] != 255 {
                let mut q = bg;
                q.blend(p);
                *p = q
            }
        }
    }
    check()?;
    Ok((img, final_size))
}
