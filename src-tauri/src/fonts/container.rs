//! Read only the metadata tables. Leave outline reconstruction, sanitizing and
//! shaping to the platform WebView. WOFF2 transformed tables are never parsed.
use anyhow::{bail, ensure, Context, Result};
use std::{collections::BTreeMap, io::Read};
pub const INPUT: usize = 16 << 20;
const OUTPUT: usize = 32 << 20;
type Tables = BTreeMap<[u8; 4], Vec<u8>>;
const TAGS:&[u8]=b"cmapheadhheahmtxmaxpnameOS/2postcvt fpgmglyflocaprepCFF VORGEBDTEBLCgasphdmxkernLTSHPCLTVDMXvheavmtxBASEGDEFGPOSGSUBEBSCJSTFMATHCBDTCBLCCOLRCPALSVG sbixacntavarbdatblocbslncvarfdscfeatfmtxfvargvarhstyjustlcarmortmorxopbdproptrakZapfSilfGlatGlocFeatSill";
pub(super) fn num(data: &[u8], p: usize, n: usize) -> Result<usize> {
    Ok(data
        .get(p..p + n)
        .context("Truncated font")?
        .iter()
        .fold(0, |a, b| (a << 8) | *b as usize))
}
fn base128(data: &[u8], pos: &mut usize) -> Result<usize> {
    let mut v = 0;
    for i in 0..5 {
        let b = num(data, *pos, 1)?;
        *pos += 1;
        ensure!(i != 0 || b != 128, "Invalid WOFF2 length");
        v = (v << 7) | (b & 127);
        ensure!(v <= OUTPUT, "Oversized WOFF2 table");
        if b & 128 == 0 {
            return Ok(v);
        }
    }
    bail!("Bad WOFF2 length")
}
fn inflate(mut reader: impl Read, size: usize, check: &impl Fn() -> Result<()>) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(size);
    let mut buf = [0; 32768];
    loop {
        check()?;
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        ensure!(out.len() + n <= size, "Oversized table stream");
        out.extend_from_slice(&buf[..n]);
    }
    ensure!(out.len() == size, "Short table stream");
    Ok(out)
}
pub fn read(data: &[u8], check: &impl Fn() -> Result<()>) -> Result<Tables> {
    ensure!((12..=INPUT).contains(&data.len()), "Invalid font size");
    let w2 = data.starts_with(b"wOF2");
    let w1 = data.starts_with(b"wOFF");
    let web = w1 || w2;
    let off = if web { 4 } else { 0 };
    ensure!(
        matches!(&data[off..off + 4], b"OTTO" | b"true" | b"\0\x01\0\0"),
        "Unsupported font"
    );
    if web {
        ensure!(
            num(data, 8, 4)? == data.len() && num(data, 16, 4)? <= OUTPUT,
            "Bad webfont size"
        )
    }
    let count = num(data, off * 2 + 4, 2)?;
    ensure!((1..=128).contains(&count), "Invalid table count");
    let mut pos = if w2 {
        48
    } else if w1 {
        44
    } else {
        12
    };
    let mut ranges = vec![];
    let mut total = 0;
    let mut stream = 0;
    let mut tables = Tables::new();
    for _ in 0..count {
        let flags = if w2 {
            let f = num(data, pos, 1)?;
            pos += 1;
            f
        } else {
            63
        };
        let key = (flags & 63) * 4;
        let tag: [u8; 4] = if key == 252 {
            let t = data.get(pos..pos + 4).context("Short tag")?;
            pos += 4;
            t.try_into()?
        } else {
            TAGS[key..key + 4].try_into()?
        };
        ensure!(tables.insert(tag, vec![]).is_none(), "Repeated font table");
        let (start, len, raw) = if w2 {
            let orig = base128(data, &mut pos)?;
            let ver = flags >> 6;
            let len = if matches!(&tag, b"glyf" | b"loca") {
                ensure!(ver == 0 || ver == 3, "Bad transform");
                if ver == 0 {
                    base128(data, &mut pos)?
                } else {
                    orig
                }
            } else if &tag == b"hmtx" && ver == 1 {
                base128(data, &mut pos)?
            } else {
                ensure!(ver == 0, "Unknown transform");
                orig
            };
            let start = stream;
            stream += len;
            (start, len, orig)
        } else {
            let start = num(data, pos + if w1 { 0 } else { 4 }, 4)?;
            let len = num(data, pos + if w1 { 4 } else { 8 }, 4)?;
            let raw = if w1 { num(data, pos + 8, 4)? } else { len };
            pos += if w1 { 16 } else { 12 };
            ensure!(len <= raw, "Invalid table length");
            (start, len, raw)
        };
        total += raw;
        ensure!(
            total <= OUTPUT && stream <= OUTPUT,
            "Font exceeds expansion limit"
        );
        ranges.push((tag, start, len, raw));
    }
    let decoded;
    let src = if w2 {
        let n = num(data, 20, 4)?;
        let block = data.get(pos..pos + n).context("Missing Brotli stream")?;
        decoded = inflate(
            brotli_decompressor::Decompressor::new(block, 8192),
            stream,
            check,
        )?;
        &decoded[..]
    } else {
        data
    };
    ranges.sort_by_key(|r| (r.1, r.2));
    let mut end = if w2 { 0 } else { pos };
    for (tag, start, len, raw) in ranges {
        ensure!(start >= end, "Overlapping font tables");
        end = start + len;
        let bytes = src.get(start..end).context("Invalid font table")?;
        if matches!(
            &tag,
            b"head"
                | b"hhea"
                | b"maxp"
                | b"name"
                | b"OS/2"
                | b"post"
                | b"cmap"
                | b"GSUB"
                | b"GPOS"
                | b"fvar"
        ) {
            ensure!(raw <= 4 << 20, "Oversized metadata table");
            tables.insert(
                tag,
                if w1 && len < raw {
                    inflate(flate2::read::ZlibDecoder::new(bytes), raw, check)?
                } else {
                    bytes.to_vec()
                },
            );
        }
    }
    Ok(tables)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn forged_sizes_and_expansion() {
        let mut font = include_bytes!("../../../tests/fonts/RobotoItalic.woff2").to_vec();
        font[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(read(&font, &|| Ok(())).is_err());
        assert!(inflate(&b"overflow"[..], 3, &|| Ok(())).is_err());
        let mut raw = include_bytes!("../../../tests/fonts/Roboto.ttf").to_vec();
        raw[20..24].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(read(&raw, &|| Ok(())).is_err());
    }
}
