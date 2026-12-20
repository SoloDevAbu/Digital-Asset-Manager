//! ISO BMFF. Skip media payloads, including when the movie header is at EOF.
use super::*;
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
fn wide(b: &[u8], i: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(i..i + 8)?.try_into().ok()?))
}
fn boxes(mut b: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let n = u32_at(b, 0)? as usize;
        let tag = b.get(4..8)?;
        let payload = b.get(8..n)?;
        b = &b[n..];
        Some((tag, payload))
    })
    .take(1024)
}
fn child<'a>(b: &'a [u8], tag: &[u8]) -> Option<&'a [u8]> {
    boxes(b).find(|(k, _)| *k == tag).map(|(_, v)| v)
}
fn duration(header: &[u8]) -> Option<f64> {
    let (scale, n) = if *header.first()? == 1 {
        (u32_at(header, 20)?, wide(header, 24)?)
    } else {
        let n = u32_at(header, 16)?;
        if n == u32::MAX {
            return None;
        }
        (u32_at(header, 12)?, n as u64)
    };
    (scale != 0 && n != u64::MAX && n > 0).then(|| n as f64 / scale as f64)
}
fn track(b: &[u8], out: &mut Report) -> Option<()> {
    let media = child(b, b"mdia")?;
    let kind = child(media, b"hdlr")?.get(8..12)?;
    let samples = child(child(media, b"minf")?, b"stbl")?;
    let (codec, entry) = boxes(child(samples, b"stsd")?.get(8..)?).next()?;
    let code = std::str::from_utf8(codec).ok()?;
    if kind == b"vide" {
        out.put("Video codec", code);
        let size = u32_at(entry, 24)?;
        if size >> 16 != 0 && size & 65535 != 0 {
            out.put(
                "Video resolution",
                format!("{} × {} px", size >> 16, size & 65535),
            );
        }
        if let (Some(n), Some(d)) = (
            child(samples, b"stsz").and_then(|v| u32_at(v, 8)),
            child(media, b"mdhd").and_then(duration),
        ) {
            if n > 0 {
                out.put("Average frame rate", format!("{:.2} fps", n as f64 / d));
            }
        }
        let tk = child(b, b"tkhd")?;
        let i = if tk.first() == Some(&1) { 52 } else { 40 };
        let rot = match (u32_at(tk, i)? as i32, u32_at(tk, i + 4)? as i32) {
            (65536, 0) => 0,
            (0, 65536) => 90,
            (-65536, 0) => 180,
            (0, -65536) => 270,
            _ => return None,
        };
        out.put("Rotation", format!("{rot}°"));
    } else if kind == b"soun" {
        out.put("Audio codec", code);
        let channels = u32_at(entry, 16)? >> 16;
        let rate = u32_at(entry, 24)? >> 16;
        if channels > 0 {
            out.put("Container channels", channels);
        }
        if rate > 0 {
            out.put("Sample rate", format!("{rate} Hz"));
        }
    }
    Some(())
}
pub(super) fn parse(
    file: &mut File,
    len: u64,
    out: &mut Report,
    active: &dyn Fn() -> bool,
) -> Option<()> {
    let mut offset = 0;
    for _ in 0..128 {
        if !active() {
            break;
        }
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut header = [0; 16];
        file.read_exact(&mut header[..8]).ok()?;
        let (size, start) = match u32_at(&header, 0)? {
            1 => {
                file.read_exact(&mut header[8..]).ok()?;
                (wide(&header, 8)?, 16)
            }
            0 => (len - offset, 8),
            n => (n as u64, 8),
        };
        if size < start || size > len - offset {
            return None;
        }
        offset += size;
        if &header[4..8] != b"moov" {
            continue;
        }
        if size > 4 << 20 {
            return None;
        }
        let mut data = vec![0; (size - start) as usize];
        file.read_exact(&mut data).ok()?;
        let h = child(&data, b"mvhd")?;
        out.put("Container", "ISO BMFF / QuickTime");
        if let Some(d) = duration(h) {
            out.duration(d, len);
        }
        let stamp = if h.first() == Some(&1) {
            wide(h, 4)?
        } else {
            u32_at(h, 4)? as u64
        };
        if stamp > 0 && stamp < 253402300800 + 2082844800 {
            out.put("Created (Unix seconds)", stamp as i64 - 2082844800);
        }
        for (_, t) in boxes(&data).filter(|(tag, _)| *tag == b"trak").take(16) {
            if active() {
                track(t, out);
            }
        }
        break;
    }
    Some(())
}
