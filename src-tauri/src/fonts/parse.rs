use super::container;
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    time::Instant,
};
use ttf_parser::{Face, RawFaceTables};
use unicode_script::UnicodeScript;
#[derive(Serialize)]
pub struct Axis {
    pub tag: String,
    min: f32,
    max: f32,
    initial: f32,
    name: String,
}
#[derive(Serialize)]
pub struct FaceInfo {
    pub family: String,
    pub style: String,
    pub weight: Option<u16>,
    pub mono: Option<bool>,
    pub designer: String,
    pub manufacturer: String,
    pub full: String,
    pub postscript: String,
    version: String,
    copyright: String,
    license: String,
    license_url: String,
    pub features: BTreeSet<String>,
    pub axes: Vec<Axis>,
    pub scripts: BTreeSet<&'static str>,
    pub ranges: Vec<(u32, u32)>,
    pub characters: usize,
    glyphs: u16,
}
pub fn load(path: &std::path::Path) -> Result<Vec<u8>> {
    let f = std::fs::File::open(path)?;
    ensure!(
        f.metadata()?.len() <= container::INPUT as u64,
        "Font exceeds 16 MiB"
    );
    let mut bytes = Vec::new();
    f.take(container::INPUT as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= container::INPUT, "Font exceeds 16 MiB");
    Ok(bytes)
}
fn tag(t: ttf_parser::Tag) -> Option<String> {
    let raw = t.to_bytes();
    raw.iter()
        .all(u8::is_ascii_alphanumeric)
        .then(|| String::from_utf8_lossy(&raw).into_owned())
}
pub fn parse(data: &[u8], cancel: &impl Fn() -> Result<()>) -> Result<FaceInfo> {
    let start = Instant::now();
    let check = || {
        cancel()?;
        ensure!(start.elapsed().as_secs() < 5, "Font parsing timed out");
        Ok(())
    };
    check()?;
    let t = container::read(data, &check)?;
    let table = |tag: &[u8; 4]| t.get(tag).map(Vec::as_slice);
    let f = Face::from_raw_tables(RawFaceTables {
        head: table(b"head").context("Missing head")?,
        hhea: table(b"hhea").context("Missing hhea")?,
        maxp: table(b"maxp").context("Missing maxp")?,
        cmap: table(b"cmap"),
        name: table(b"name"),
        post: table(b"post"),
        os2: table(b"OS/2"),
        gsub: table(b"GSUB"),
        gpos: table(b"GPOS"),
        fvar: table(b"fvar"),
        ..Default::default()
    })?;
    let mut names = BTreeMap::new();
    for n in f.names().into_iter().take(2048) {
        if n.name.len()
            > (if matches!(n.name_id, 0 | 13 | 14) {
                8192
            } else {
                512
            })
            || names.len() > 256
            || !n.is_unicode()
        {
            continue;
        }
        if names.contains_key(&n.name_id) && n.language_id != 0x409 {
            continue;
        }
        if let Some(mut s) = n.to_string() {
            s.retain(|c| !c.is_control() || c == '\n');
            names.insert(n.name_id, s.trim().to_string());
        }
    }
    let name = |ids: &[u16]| {
        ids.iter()
            .find_map(|id| names.get(id))
            .cloned()
            .unwrap_or_default()
    };
    let family = name(&[16, 1]);
    ensure!(family.len() <= 512, "Oversized family");
    let mut axes = vec![];
    for a in f.variation_axes() {
        ensure!(
            axes.len() < 64 && a.min_value <= a.def_value && a.def_value <= a.max_value,
            "Invalid variable axis"
        );
        axes.push(Axis {
            tag: tag(a.tag).context("Invalid axis tag")?,
            name: name(&[a.name_id]),
            min: a.min_value,
            max: a.max_value,
            initial: a.def_value,
        });
    }
    let mut features = BTreeSet::new();
    for layout in [f.tables().gsub, f.tables().gpos].into_iter().flatten() {
        for feature in layout.features.into_iter().take(1024) {
            if let Some(key) = tag(feature.tag) {
                features.insert(key);
            }
        }
    }
    let mut scripts = BTreeSet::new();
    let mut ranges: Vec<(u32, u32)> = vec![];
    let mut characters = 0;
    for cp in mappings(table(b"cmap").context("Missing cmap")?, &f, &check)? {
        let Some(c) = char::from_u32(cp) else {
            continue;
        };
        characters += 1;
        scripts.insert(c.script().full_name());
        if let Some(last) = ranges.last_mut().filter(|r| r.1 + 1 == cp) {
            last.1 = cp
        } else {
            ensure!(ranges.len() < 8192, "Too many disjoint ranges");
            ranges.push((cp, cp));
        }
    }
    ensure!(characters > 0, "No usable Unicode mappings");
    Ok(FaceInfo {
        family,
        style: name(&[17, 2]),
        weight: f.tables().os2.map(|_| f.weight().to_number()),
        mono: if f.is_monospaced()
            || table(b"OS/2")
                .is_some_and(|t| matches!(t.get(32), Some(0 | 2)) && t.get(35) == Some(&9))
        {
            Some(true)
        } else {
            f.tables().post.map(|_| false)
        },
        full: name(&[4]),
        postscript: name(&[6]),
        version: name(&[5]),
        designer: name(&[9]),
        manufacturer: name(&[8]),
        copyright: name(&[0]),
        license: name(&[13]),
        license_url: name(&[14]),
        glyphs: f.number_of_glyphs(),
        features,
        axes,
        scripts,
        ranges,
        characters,
    })
}

// Validate the work implied by compressed cmap groups before calling
// codepoints(). Iterating the entire Unicode space for each face can be
// extremely expensive even for tiny fonts with a format 12 subtable.
fn mappings(data: &[u8], face: &Face, check: &impl Fn() -> Result<()>) -> Result<Vec<u32>> {
    let word = |p| container::num(data, p, 2);
    let long = |p| container::num(data, p, 4);
    let map = face.tables().cmap.context("Missing character map")?;
    ensure!(map.subtables.len() <= 64, "Too many character maps");
    let mut seen = BTreeSet::new();
    let mut points = Vec::new();
    let mut work = 0;
    for i in 0..map.subtables.len() {
        let Some(sub) = map.subtables.get(i).filter(|s| s.is_unicode()) else {
            continue;
        };
        let base = long(i as usize * 8 + 8)?;
        if !seen.insert(base) {
            continue;
        }
        let format = word(base)?;
        let count = match format {
            4 => word(base + 6)? / 2,
            12 | 13 => long(base + 12)?,
            0 | 2 | 6 | 10 => 1,
            _ => continue,
        };
        ensure!(count <= 65536, "Too many character groups");
        let mut last = None;
        for j in 0..count {
            let (lo, hi) = match format {
                4 => (word(base + 16 + 2 * (count + j))?, word(base + 14 + 2 * j)?),
                12 | 13 => (long(base + 16 + 12 * j)?, long(base + 20 + 12 * j)?),
                10 => (long(base + 12)?, long(base + 12)? + long(base + 16)?),
                _ => (0, 65535),
            };
            ensure!(
                lo <= hi && hi <= 0x10ffff && last.is_none_or(|x| lo > x),
                "Invalid character range"
            );
            work += hi - lo + 1;
            ensure!(work <= 2_300_000, "Excessive character coverage");
            last = Some(hi);
        }
        check()?;
        let mut cancelled = false;
        let mut n = 0;
        sub.codepoints(|cp| {
            n += 1;
            if n % 1024 == 0 && check().is_err() {
                cancelled = true
            }
            if !cancelled
                && sub
                    .glyph_index(cp)
                    .is_some_and(|gid| gid.0 != 0 && gid.0 < face.number_of_glyphs())
            {
                points.push(cp);
            }
        });
        check()?;
    }
    points.sort_unstable();
    points.dedup();
    Ok(points)
}
