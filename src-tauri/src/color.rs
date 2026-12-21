//! Derived sRGB palette. Positions are in thousandths of OKLab, coverage in basis points.
use anyhow::{ensure, Result};
use palette::{FromColor, Hsl, Hsv, Oklab, Srgb};
use quantette::{PaletteSize, Pipeline};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub const VERSION: i64 = 1;
pub fn lab(rgb: u32) -> [i32; 3] {
    let c = Oklab::from_color(srgb(rgb));
    [c.l, c.a, c.b].map(|s| (s * 1000.).round() as i32)
}
fn srgb(rgb: u32) -> Srgb<f32> {
    Srgb::new((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8).into_format()
}
fn packed(c: Srgb<u8>) -> u32 {
    u32::from_be_bytes([0, c.red, c.green, c.blue])
}
pub fn cell(a: i32, b: i32) -> i32 {
    // Disjoint ranges let the covering index reject obsolete algorithms.
    (VERSION as i32 - 1) * 4096 + a.div_euclid(50) * 64 + b.div_euclid(50)
}
fn squared(a: [i32; 3], b: [i32; 3]) -> i32 {
    (a[0] - b[0]).pow(2) + (a[1] - b[1]).pow(2) + (a[2] - b[2]).pow(2)
}
pub struct Analysis {
    pub colors: Vec<(u32, i32)>,
    pub brightness: i32,
    pub saturation: i32,
    pub gray: bool,
    pub warmth: i32,
}
pub fn analyze(img: &image::RgbaImage) -> Result<Analysis> {
    let (w, h) = img.dimensions();
    ensure!(w > 0 && h > 0 && w.max(h) <= 512, "Invalid analysis tier");
    // A regular grid of real pixels avoids compositing transparent RGB into their neighbours.
    let mut pixels = Vec::with_capacity(4096);
    let (mut light, mut sat, mut weight, mut vivid) = (0., 0., 0u32, 0u32);
    for y in 0..h.min(64) {
        for x in 0..w.min(64) {
            let [r, g, b, a] = img
                .get_pixel(
                    (2 * x + 1) * w / (2 * w.min(64)),
                    (2 * y + 1) * h / (2 * h.min(64)),
                )
                .0;
            if a == 0 {
                continue;
            }
            let rgb = Srgb::new(r, g, b);
            let hsv = Hsv::from_color(rgb.into_format::<f32>());
            light += hsv.value * a as f32;
            sat += hsv.saturation * a as f32;
            if r.max(g).max(b) - r.min(g).min(b) > 10 {
                vivid += a as u32;
            }
            weight += a as u32;
            pixels.push((rgb, a as u32));
        }
    }
    ensure!(weight > 0, "No visible pixels");
    // Deterministic stratified sampling of the opacity mass for Wu's unweighted input.
    let mut input = Vec::with_capacity(pixels.len());
    let mut sum = 0u64;
    for &(rgb, alpha) in &pixels {
        sum += alpha as u64;
        while (2 * input.len() + 1) as u64 * (weight as u64) < 2 * sum * pixels.len() as u64 {
            input.push(rgb);
        }
    }
    let seeds = Pipeline::new()
        .palette_size(PaletteSize::from_u8_clamped(8))
        .input_slice(&input)?
        .output_srgb8_palette();
    let mut reps = Vec::new();
    for &c in seeds.iter() {
        let rgb = packed(c);
        let p = lab(rgb);
        if reps.iter().all(|&(_, q, _)| squared(p, q) >= 25 * 25) {
            reps.push((rgb, p, 0u32));
        }
    }
    ensure!(!reps.is_empty(), "Empty palette");
    for (rgb, a) in pixels {
        let p = lab(packed(rgb));
        reps.iter_mut()
            .min_by_key(|(_, q, _)| squared(p, *q))
            .unwrap()
            .2 += a;
    }
    reps.retain(|r| r.2 > 0);
    reps.sort_by_key(|r| (std::cmp::Reverse(r.2), r.0));
    let mut cumulative = 0i64;
    let mut previous = 0;
    let colors = reps
        .iter()
        .map(|&(c, _, n)| {
            cumulative += n as i64;
            let end = ((cumulative * 10000 + weight as i64 / 2) / weight as i64) as i32;
            let part = end - previous;
            previous = end;
            (c, part)
        })
        .collect();
    let [_, a, b] = reps[0].1;
    let warmth = if a * a + b * b < 900 {
        0
    } else {
        (b * 2 + a).signum()
    };
    Ok(Analysis {
        colors,
        brightness: (light * 100. / weight as f32).round() as i32,
        saturation: (sat * 100. / weight as f32).round() as i32,
        gray: vivid * 100 <= weight,
        warmth,
    })
}
pub fn store(db: &Connection, id: i64, stamp: &str, analysis: Option<&Analysis>) -> Result<()> {
    let mut write =
        db.prepare_cached("INSERT OR REPLACE INTO color_analysis VALUES(?,?,?,?,?,?,?)")?;
    write.execute(params![
        id,
        if analysis.is_some() {
            VERSION
        } else {
            -VERSION
        },
        stamp,
        analysis.map(|a| a.brightness),
        analysis.map(|a| a.saturation),
        analysis.map(|a| a.gray),
        analysis.map(|a| a.warmth)
    ])?;
    if let Some(info) = analysis {
        let mut insert = db.prepare_cached("INSERT INTO swatches VALUES(?,?,?,?,?,?,?,?)")?;
        for (i, &(rgb, coverage)) in info.colors.iter().enumerate() {
            let [l, a, b] = lab(rgb);
            insert.execute(params![id, i, rgb, coverage, l, a, b, cell(a, b)])?;
        }
    }
    db.prepare_cached("DELETE FROM color_queue WHERE asset=?")?
        .execute([id])?;
    Ok(())
}
pub fn read(db: &Connection, id: i64) -> Result<Value> {
    let mut rows =
        db.prepare_cached("SELECT rgb,share FROM swatches WHERE asset=? ORDER BY slot")?;
    let colors=rows.query_map([id],|r| {
 let rgb:u32=r.get(0)?;
 let hsl=Hsl::from_color(srgb(rgb));
 Ok(json!({"hex":format!("#{rgb:06X}"),"share":r.get::<_,i32>(1)?,"lab":lab(rgb),"hsl":[hsl.hue.into_positive_degrees().round()%360.,(hsl.saturation*100.).round(),(hsl.lightness*100.).round()]}))
 })?.collect::<rusqlite::Result<Vec<_>>>()?;
    if colors.is_empty() {
        return Ok(Value::Null);
    }
    Ok(db.query_row("SELECT brightness,saturation,gray FROM color_analysis WHERE asset=? AND version=?",params![id,VERSION],|r|Ok(json!({"colors":colors,"brightness":r.get::<_,i32>(0)?,"saturation":r.get::<_,i32>(1)?,"gray":r.get::<_,bool>(2)?})))?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn extraction() -> Result<()> {
        let solid = image::RgbaImage::from_pixel(80, 12, image::Rgba([255, 0, 0, 255]));
        let red = analyze(&solid)?;
        assert_eq!(red.colors, [(0xff0000, 10000)]);
        assert_eq!(
            (red.brightness, red.saturation, red.gray),
            (100, 100, false)
        );
        assert_eq!(lab(0xff0000), [628, 225, 126]);
        let mut strip =
            image::RgbaImage::from_raw(3, 1, vec![0, 0, 255, 255, 255, 0, 0, 128, 0, 255, 0, 0])
                .unwrap();
        let sw = analyze(&strip)?.colors;
        assert_eq!(sw[0], (255, 6658));
        assert_eq!(sw[1], (0xff0000, 3342));
        strip.fill(0);
        assert!(analyze(&strip).is_err());
        let gray = image::RgbaImage::from_fn(256, 64, |x, _| {
            image::Rgba([x as u8, x as u8, x as u8, 255])
        });
        let c = analyze(&gray)?;
        assert!(c.gray);
        assert_eq!(c.saturation, 0);
        assert_eq!(c.colors, analyze(&gray)?.colors);
        assert!((2..=8).contains(&c.colors.len()));
        assert_eq!(c.colors.iter().map(|s| s.1).sum::<i32>(), 10000);
        Ok(())
    }
}
