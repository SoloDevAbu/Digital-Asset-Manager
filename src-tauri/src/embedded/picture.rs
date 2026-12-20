use super::*;
use image::ImageDecoder;
use std::io::Cursor;

pub(super) fn parse(bytes: &[u8], out: &mut Report) {
    let Ok(mut reader) = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format() else {
        return;
    };
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(16 << 20);
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    reader.limits(limits);
    if let Ok(mut d) = reader.into_decoder() {
        let (w, h) = d.dimensions();
        out.put("Stored resolution", format!("{w} × {h} px"));
        if h > 0 {
            out.put("Stored ratio", format!("{:.3} ∶ 1", w as f64 / h as f64));
        }
        let color = d.original_color_type();
        out.put("Pixel format", format!("{color:?}"));
        out.put(
            "Bit depth",
            format!("{} bits/pixel", color.bits_per_pixel()),
        );
        out.put(
            "Alpha channel",
            if d.color_type().has_alpha() {
                "Yes"
            } else {
                "No"
            },
        );
        if let Ok(Some(xml)) = d.xmp_metadata() {
            xmp(&xml, out);
        }
        if let Ok(Some(data)) = d.exif_metadata() {
            tags(data, out)
        }
    }
    if bytes.starts_with(b"II*") || bytes.starts_with(b"MM\0*") {
        tags(bytes.to_vec(), out)
    }
    if bytes.starts_with(&[255, 216]) {
        let mut rest = &bytes[2..];
        while rest.len() >= 4 && rest[0] == 255 && rest[1] != 218 {
            let n = u16::from_be_bytes([rest[2], rest[3]]) as usize;
            if n < 2 || n + 2 > rest.len() {
                break;
            }
            let block = &rest[4..n + 2];
            if rest[1] == 237 && block.starts_with(b"Photoshop 3.0") {
                iptc(block, out);
            }
            if rest[1] == 224 && block.starts_with(b"JFIF") && block.len() >= 12 && block[7] == 1 {
                let x = u16::from_be_bytes([block[8], block[9]]);
                let y = u16::from_be_bytes([block[10], block[11]]);
                if x > 0 && y > 0 {
                    out.put("JFIF density", format!("{x} × {y} dpi"));
                }
            }
            rest = &rest[n + 2..];
        }
    }
}
fn tags(data: Vec<u8>, out: &mut Report) {
    use exif::{In, Tag as T};
    if data.len() > 512 << 10 {
        return;
    }
    let Ok(e) = exif::Reader::new().read_raw(data) else {
        return;
    };
    for (tag, label) in [
        (T::Make, "Camera maker"),
        (T::Model, "Camera model"),
        (T::LensModel, "Lens"),
        (T::FNumber, "Aperture"),
        (T::ExposureTime, "Exposure"),
        (T::PhotographicSensitivity, "ISO"),
        (T::FocalLength, "Focal length"),
        (T::DateTimeOriginal, "Captured"),
        (T::Software, "Software"),
        (T::Copyright, "Embedded copyright"),
        (T::Orientation, "Orientation"),
        (T::ColorSpace, "Color space"),
        (T::XResolution, "X density"),
        (T::YResolution, "Y density"),
        (T::Artist, "EXIF artist"),
        (T::GPSLatitude, "GPS latitude"),
        (T::GPSLongitude, "GPS longitude"),
        (T::GPSAltitude, "GPS altitude"),
    ] {
        if let Some(field) = e.get_field(tag, In::PRIMARY) {
            let v = field.display_value().with_unit(&e).to_string();
            if label.starts_with("GPS") {
                out.gps.insert(label.into(), v.chars().take(100).collect());
            } else {
                out.put(label, v);
            }
        }
    }
}
// Allowlist descriptive XMP only. Ignore external entities, links and GPS.
fn xmp(xml: &[u8], out: &mut Report) {
    use quick_xml::events::Event;
    if xml.len() > 128 << 10 {
        return;
    }
    let mut reader = quick_xml::Reader::from_reader(xml);
    let mut stack = vec![];
    for _ in 0..4096 {
        match reader.read_event() {
            Ok(Event::Start(e)) if stack.len() < 32 => stack.push(match e.local_name().as_ref() {
                "title" => Some("XMP title"),
                "creator" => Some("XMP creator"),
                "rights" => Some("XMP rights"),
                "description" => Some("XMP description"),
                "Alt" | "Seq" | "li" | "Bag" => stack.last().copied().flatten(),
                _ => None,
            }),
            Ok(Event::End(_)) => {
                stack.pop();
            }
            Ok(Event::Text(t)) => {
                if let Some(Some(label)) = stack.last() {
                    out.put(label, t.as_ref());
                }
            }
            Ok(Event::Eof | Event::DocType(_) | Event::Start(_)) | Err(_) => break,
            _ => {}
        }
    }
}
fn iptc(mut data: &[u8], out: &mut Report) {
    while data.len() >= 5 {
        if data[..2] != [28, 2] {
            data = &data[1..];
            continue;
        }
        let n = u16::from_be_bytes([data[3], data[4]]) as usize;
        let Some(v) = data.get(5..5 + n) else { break };
        let label = match data[2] {
            5 => "IPTC title",
            80 => "IPTC byline",
            116 => "IPTC copyright",
            120 => "IPTC caption",
            _ => "",
        };
        if !label.is_empty() {
            out.put(label, String::from_utf8_lossy(v));
        }
        data = &data[5 + n..];
    }
}
#[test]
fn exif_xmp_iptc_and_gps() {
    let mut out = Report::default();
    let mut b = b"II*\0\x08\0\0\0\x02\0".to_vec();
    b.extend_from_slice(b"\x0f\x01\x02\0\x04\0\0\0ABC\0");
    b.extend_from_slice(b"\x25\x88\x04\0\x01\0\0\0\x26\0\0\0\0\0\0\0");
    b.extend_from_slice(b"\x01\0\x02\0\x05\0\x03\0\0\0\x38\0\0\0\0\0\0\0");
    for n in [45u32, 1, 20, 1, 30, 1] {
        b.extend_from_slice(&n.to_le_bytes());
    }
    tags(b, &mut out);
    assert!(out.values["Camera maker"].contains("ABC"));
    xmp(
        b"<dc:title><rdf:Alt><rdf:li>Blue</rdf:li></rdf:Alt></dc:title>",
        &mut out,
    );
    iptc(b"\x1c\x02\x50\0\x03Ann", &mut out);
    assert_eq!(out.values["XMP title"], "Blue");
    assert_eq!(out.values["IPTC byline"], "Ann");
    let safe = out.clone().disclose(false);
    assert!(safe.location && !serde_json::to_string(&safe).unwrap().contains("GPS"));
    assert!(out.disclose(true).values.contains_key("GPS latitude"));
}
