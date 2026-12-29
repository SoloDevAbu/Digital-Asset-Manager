//! Sparse persistent fingerprints, transient multi-index for explicit review.
//! Only group anchors enter the index. Every member must match its anchor.
use anyhow::{ensure, Result};
use image::{GrayImage, Luma, RgbaImage};
use image_hasher::{HashAlg, HasherConfig};
use rusqlite::Connection;
use std::collections::HashSet;
pub const VERSION: i64 = 1;
thread_local! {
    static HASHER:image_hasher::Hasher = HasherConfig::new().hash_size(16,8).hash_alg(HashAlg::Gradient).to_hasher();
}
pub fn hash(sample: &RgbaImage) -> Option<(Vec<u8>, u32)> {
    let mut totals = [0u32; 3];
    let mut visible = false;
    let gray = GrayImage::from_fn(sample.width(), sample.height(), |x, y| {
        let p = sample.get_pixel(x, y).0;
        let alpha = p[3] as u32;
        visible |= alpha != 0;
        let mut l = 0;
        for (i, w) in [54, 183, 19].into_iter().enumerate() {
            let c = (alpha * p[i] as u32 + 128 * (255 - alpha) + 127) / 255;
            totals[i] += c;
            l += c * w;
        }
        Luma([(l >> 8) as u8])
    });
    if !visible {
        return None;
    }
    let rgb = totals
        .into_iter()
        .fold(0, |v, t| (v << 8) + t / (sample.width() * sample.height()));
    Some((
        HASHER.with(|h| h.hash_image(&gray).as_bytes().to_vec()),
        rgb,
    ))
}
#[derive(Clone, Copy)]
struct Key {
    bits: u128,
    rgb: u32,
    id: i64,
}
impl Key {
    fn distance(self, other: Self) -> u32 {
        if [0, 8, 16]
            .into_iter()
            .any(|i| ((self.rgb >> i) & 255u32).abs_diff((other.rgb >> i) & 255u32) > 44)
        {
            return 129;
        }
        (self.bits ^ other.bits).count_ones()
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Pair {
    pub anchor: i64,
    pub member: i64,
    pub distance: u32,
}
// Candidate chains are random accesses. Keep the links and the key in
// the same cache line, even when the vector grows.
#[repr(align(64))]
struct Anchor {
    key: Key,
    next: [u32; 8],
}
// Each band owns a disjoint slice of the 128 bits. A failed exact
// probe proves one mismatch, a failed radius-one probe proves two.
// Use wider keys for the default threshold to reduce long posting lists.
struct Band {
    offset: usize,
    shift: usize,
    mask: usize,
    probes: usize,
}
struct Bands {
    layout: Vec<Band>,
    heads: Vec<u32>,
    anchors: Vec<Anchor>,
}
impl Bands {
    fn new(limit: u32) -> Self {
        let widths: &[usize] = match limit {
            8..=12 => &[19, 19, 19, 19, 19, 19, 14],
            13 => &[19, 19, 18, 18, 18, 18, 18],
            _ => &[16; 8],
        };
        let expanded = (limit as usize + 1).saturating_sub(widths.len());
        let (mut offset, mut shift) = (0, 0);
        let mut layout = Vec::new();
        for (i, &width) in widths.iter().enumerate() {
            let len = 1 << width;
            layout.push(Band {
                offset,
                shift,
                mask: len - 1,
                probes: if i < expanded { width } else { 0 },
            });
            shift += width;
            offset += len;
        }
        debug_assert_eq!(shift, 128);
        Self {
            layout,
            heads: vec![0; offset],
            anchors: vec![],
        }
    }
    fn add(&mut self, key: Key) {
        let index = self.anchors.len() as u32 + 1;
        let mut next = [0; 8];
        for (i, b) in self.layout.iter().enumerate() {
            let bucket = b.offset + ((key.bits >> b.shift) as usize & b.mask);
            next[i] = std::mem::replace(&mut self.heads[bucket], index);
        }
        self.anchors.push(Anchor { key, next });
    }
    fn lookup(&self, key: Key, limit: u32, ignore: &HashSet<(i64, i64)>) -> Option<Pair> {
        let mut best = None;
        let mut bound = limit + 1;
        // Calculate band offsets once per query, then gather independent
        // heads before walking any chains. Probe order also breaks ties.
        let mut buckets = [0; 8];
        for (bucket, b) in buckets.iter_mut().zip(&self.layout) {
            *bucket = (key.bits >> b.shift) as usize & b.mask;
        }
        for change in 0..=self.layout[0].probes {
            if change > 0 && bound <= self.layout.len() as u32 {
                break;
            }
            let mut heads = [0; 8];
            let flip = (1 << change) >> 1;
            for (i, b) in self.layout.iter().enumerate() {
                if change <= b.probes {
                    heads[i] = self.heads[b.offset + (buckets[i] ^ flip)];
                }
            }
            for (i, mut idx) in heads.into_iter().enumerate() {
                while idx > 0 {
                    let a = &self.anchors[idx as usize - 1];
                    idx = a.next[i];
                    let distance = a.key.distance(key);
                    let anchor = a.key.id;
                    if distance < bound
                        && !ignore.contains(&(anchor.min(key.id), anchor.max(key.id)))
                    {
                        best = Some(Pair {
                            anchor,
                            member: key.id,
                            distance,
                        });
                        if distance == 0 {
                            return best;
                        }
                        bound = distance;
                    }
                }
            }
        }
        best
    }
}
pub fn groups(
    db: &Connection,
    limit: u32,
    mut check: impl FnMut(usize) -> Result<()>,
) -> Result<(usize, Vec<Pair>)> {
    ensure!(limit <= 15, "Choose a distance of 0–15 bits");
    let ignore = db
        .prepare("SELECT anchor,member FROM dismissed")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    let mut q=db.prepare("SELECT f.asset,f.bits,f.rgb FROM fingerprints f JOIN assets a ON a.id=f.asset WHERE f.version=? AND f.bits IS NOT NULL AND a.trashed=0 ORDER BY a.width*a.height DESC,a.bytes DESC,a.id")?;
    let mut rows = q.query([VERSION])?;
    let mut bands = Bands::new(limit);
    let mut pairs = vec![];
    let mut n = 0;
    while let Some(r) = rows.next()? {
        if n % 512 == 0 {
            check(n)?
        }
        n += 1;
        let key = Key {
            id: r.get(0)?,
            bits: u128::from_le_bytes(r.get(1)?),
            rgb: r.get(2)?,
        };
        if let Some(pair) = bands.lookup(key, limit, &ignore) {
            pairs.push(pair)
        } else {
            bands.add(key)
        }
    }
    pairs.sort_unstable_by_key(|p| (p.anchor, p.distance, p.member));
    Ok((n, pairs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{imageops::FilterType, DynamicImage};
    #[test]
    fn labeled() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut originals = vec![];
        let mut positives = vec![];
        let mut negatives = vec![];
        for i in 0..16 {
            let path = format!("../tests/fixtures/{i}.jpg");
            let img = image::open(&path)?;
            let key = |p: &std::path::Path| -> Result<Key> {
                let (bits, rgb) = hash(&crate::media::sample(p)?).unwrap();
                Ok(Key {
                    id: i,
                    bits: u128::from_le_bytes(bits.try_into().unwrap()),
                    rgb,
                })
            };
            let a = key(std::path::Path::new(&path))?;
            for &b in &originals {
                negatives.push(a.distance(b))
            }
            originals.push(a);
            for (file, copy) in [
                ("resized.png", img.resize(240, 240, FilterType::Triangle)),
                ("contrast.png", img.adjust_contrast(8.)),
                ("brighter.png", img.brighten(12)),
                ("converted.png", img.clone()),
                ("recompressed.jpg", DynamicImage::ImageRgb8(img.to_rgb8())),
            ] {
                let p = dir.path().join(file);
                copy.save(&p)?;
                positives.push(a.distance(key(&p)?));
            }
        }
        for limit in [5, 7, 10, 12, 15] {
            let tp = positives.iter().filter(|&&d| d <= limit).count();
            let fp = negatives.iter().filter(|&&d| d <= limit).count();
            println!(
                "limit={limit} TP={tp}/{} FP={fp}/{}",
                positives.len(),
                negatives.len()
            );
            if limit == 12 {
                assert!(tp >= 64 && fp <= 3)
            }
        }
        Ok(())
    }
    #[test]
    fn bands_cover_boundary() {
        let a = Key {
            id: 1,
            rgb: 0,
            bits: 0,
        };
        let mut index = Bands::new(15);
        index.add(a);
        let b = Key {
            id: 2,
            bits: 0x00010101010101010101010101010101,
            ..a
        };
        for radius in [7, 8, 10, 12, 13, 14, 15] {
            let mut test = Bands::new(radius);
            test.add(a);
            let mut bits = 0u128;
            for j in 0..radius {
                let band = &test.layout[j as usize % test.layout.len()];
                bits |= 1 << (band.shift + j as usize / test.layout.len());
            }
            assert_eq!(
                test.lookup(Key { bits, ..b }, radius, &HashSet::new())
                    .unwrap()
                    .distance,
                radius
            );
        }
        assert_eq!(index.lookup(b, 15, &HashSet::new()).unwrap().distance, 15);
        assert!(index.lookup(b, 14, &HashSet::new()).is_none());
        assert!(index.lookup(b, 15, &HashSet::from([(1, 2)])).is_none());
    }
}

pub(crate) fn near(a: [u8; 16], rgb: u32, b: [u8; 16], other: u32) -> bool {
    let key = |bits, rgb| Key {
        bits: u128::from_le_bytes(bits),
        rgb,
        id: 0,
    };
    key(a, rgb).distance(key(b, other)) <= 7
}
