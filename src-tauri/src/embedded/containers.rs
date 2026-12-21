//! Bounded header-only probes for non-ISO containers. Only descend into
//! known metadata blocks, never clusters, frame payloads, or attachments.
use super::*;
fn number(b: &[u8]) -> Option<u64> {
    if b.is_empty() || b.len() > 8 {
        return None;
    }
    Some(b.iter().fold(0, |n, &v| n << 8 | v as u64))
}
fn float(b: &[u8]) -> Option<f64> {
    let v = match b.len() {
        4 => f32::from_bits(number(b)? as u32) as f64,
        8 => f64::from_bits(number(b)?),
        _ => return None,
    };
    (v.is_finite() && v > 0.).then_some(v)
}
fn element<'a>(data: &mut &'a [u8], id: bool) -> Option<u64> {
    let n = data.first()?.leading_zeros() as usize + 1;
    let v = number(data.get(..n)?)?;
    *data = &data[n..];
    Some(if id { v } else { v & ((1 << (n * 7)) - 1) })
}
fn elements(mut b: &[u8]) -> impl Iterator<Item = (u64, &[u8])> {
    std::iter::from_fn(move || {
        let id = element(&mut b, true)?;
        let len = element(&mut b, false)? as usize;
        let available = if id == 0x18538067 {
            len.min(b.len())
        } else {
            len
        };
        let v = b.get(..available)?;
        b = &b[available..];
        Some((id, v))
    })
    .take(256)
}
fn get(b: &[u8], id: u64) -> Option<&[u8]> {
    elements(b).find(|(k, _)| *k == id).map(|(_, v)| v)
}
fn uint(b: &[u8], id: u64) -> Option<u64> {
    number(get(b, id)?)
}
pub(super) fn matroska(b: &[u8], len: u64, out: &mut Report) -> Option<()> {
    let doc = get(b, 0x1a45dfa3)?;
    let container = std::str::from_utf8(get(doc, 0x4282)?).ok()?;
    if !matches!(container, "matroska" | "webm") {
        return None;
    }
    out.put("Container", container);
    let seg = get(b, 0x18538067)?;
    if let Some(info) = get(seg, 0x1549a966) {
        if let Some(d) = get(info, 0x4489).and_then(float) {
            out.duration(
                d * uint(info, 0x2ad7b1).unwrap_or(1_000_000) as f64 / 1e9,
                len,
            );
        }
    }
    for (_, track) in elements(get(seg, 0x1654ae6b)?)
        .filter(|(k, _)| *k == 0xae)
        .take(16)
    {
        let codec = get(track, 0x86)
            .and_then(|c| std::str::from_utf8(c).ok())
            .unwrap_or("");
        if let Some(video) = get(track, 0xe0) {
            out.put("Video codec", codec);
            if let (Some(w), Some(h)) = (uint(video, 0xb0), uint(video, 0xba)) {
                out.put("Video resolution", format!("{w} × {h} px"));
            }
            if let Some(ns) = uint(track, 0x23e383).filter(|n| *n > 0) {
                out.put("Nominal frame rate", format!("{:.2} fps", 1e9 / ns as f64));
            }
        }
        if let Some(audio) = get(track, 0xe1) {
            out.put("Audio codec", codec);
            if let Some(rate) = get(audio, 0xb5).and_then(float) {
                out.put("Sample rate", format!("{rate} Hz"));
            }
            if let Some(ch) = uint(audio, 0x9f) {
                out.put("Audio channels", ch);
            }
        }
    }
    Some(())
}
fn little(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
pub(super) fn avi(b: &[u8], len: u64, out: &mut Report) -> Option<()> {
    if !b.starts_with(b"RIFF")
        || b.get(8..16)? != b"AVI LIST"
        || b.get(20..28)? != b"hdrlavih"
        || little(b, 28)? < 40
    {
        return None;
    }
    let h = b.get(32..72)?;
    out.put("Container", "AVI");
    let (w, height) = (little(h, 32)?, little(h, 36)?);
    if w > 0 && height > 0 {
        out.put("Video resolution", format!("{w} × {height} px"));
    }
    let us = little(h, 0)?;
    if us > 0 {
        out.put("Nominal frame rate", format!("{:.2} fps", 1e6 / us as f64));
        out.duration(little(h, 16)? as f64 * us as f64 / 1e6, len);
    }
    let mut pos = 32 + little(b, 28)? as usize;
    for _ in 0..16 {
        if b.get(pos..pos + 4)? != b"LIST" {
            break;
        }
        let n = little(b, pos + 4)? as usize;
        let stream = b.get(pos + 8..pos + 8 + n)?;
        if stream.starts_with(b"strlstrh") && stream.get(12..16)? == b"vids" {
            out.put(
                "Video codec",
                std::str::from_utf8(stream.get(16..20)?).ok()?,
            );
        }
        pos += 8 + n + (n % 2);
    }
    Some(())
}
