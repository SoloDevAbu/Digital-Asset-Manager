use super::*;
use crate::{
    import::{self, Control, Sources},
    operations,
    organization::{batch, export},
    storage,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Write},
    sync::Arc,
};
use tauri::AppHandle;

fn raster(input: &str, format: &str) -> Result<(Vec<u8>, u32, u32)> {
    ensure!(
        input.len() <= 32 << 20,
        "Image exceeds the 24 MiB encoding limit"
    );
    let bytes = STANDARD.decode(input)?;
    let img = image::ImageReader::new(Cursor::new(&bytes)).with_guessed_format()?;
    let png = format == "png";
    ensure!(
        img.format()
            == Some(if png {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::Jpeg
            }),
        "Invalid encoding"
    );
    let (w, h) = img.into_dimensions()?;
    ensure!(
        w > 0 && h > 0 && w <= 8192 && h <= 8192 && w as u64 * h as u64 <= 16_777_216,
        "Use up to 16 megapixels and 8192 pixels per side"
    );
    Ok((bytes, w, h))
}
#[tauri::command]
pub async fn board_import(
    app: AppHandle,
    state: tauri::State<'_, Shared>,
    session: u64,
    png: Option<String>,
    dropped: bool,
    clipboard: Option<bool>,
    destination: Option<(String, i64)>,
) -> Reply<Value> {
    let out = job(&state, move |s| {
        let c = Arc::new(Control::with_destination(destination));
        let (root, _lease) = operations::reserve(s, session, c.clone())?;
        let temp;
        let files = if clipboard == Some(true) {
            temp = tempfile::tempdir()?;
            Sources::Paths(crate::integrations::clipboard(s, temp.path())?)
        } else if let Some(data) = png {
            let (bytes, _, _) = raster(&data, "png")?;
            temp = tempfile::tempdir()?;
            let path = temp.path().join("Clipboard.png");
            std::fs::write(&path, bytes)?;
            Sources::Paths(vec![path])
        } else {
            let mode = if dropped { "drop" } else { "files" };
            let Some(chosen) = operations::choose(mode, s)? else {
                return Ok(Value::Null);
            };
            chosen
        };
        // The operation lease excludes concurrent imports and library changes.
        let last: i64 = s.with(session, |l| {
            Ok(l.db.query_row("SELECT coalesce(max(id),0) FROM assets", [], |r| r.get(0))?)
        })?;
        let report = import::run(&root, files, 1, &c, |_| {})?;
        s.with(session, |l| {
            let mut ids = l
                .db
                .prepare("SELECT id FROM assets WHERE id>? AND trashed=0 ORDER BY id LIMIT 20000")?
                .query_map([last], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            ids.extend(report.matches.iter().map(|item| item.1));
            ids.truncate(20000);
            Ok(json!({
                "info": l.info(session)?, "items":assets(&l.db,&ids)?,
                "failed":report.failed, "duplicates":report.duplicates
            }))
        })
    })
    .await?;
    if !out.is_null() {
        crate::color_jobs::schedule(&state, app, session, false);
    }
    Ok(out)
}

// A single raster page, with no fonts, scripts, linked files or source metadata.
fn pdf(jpeg: &[u8], w: u32, h: u32) -> Result<Vec<u8>> {
    let mut out = b"%PDF-1.4\n%\xFF\xFF\xFF\xFF\n".to_vec();
    let mut offsets = vec![];
    let op = format!("q {w} 0 0 {h} 0 0 cm /Board Do Q\n");
    for (i,body) in [
 "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
 "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
 format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /XObject << /Board 5 0 R >> >> /Contents 4 0 R >>"),
 format!("<< /Length {} >>\nstream\n{op}endstream",op.len()),
 format!("<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream",jpeg.len())
 ].iter().enumerate(){
 offsets.push(out.len()); writeln!(out,"{} 0 obj\n{body}",i+1)?;
 if i==4{out.extend_from_slice(jpeg);out.extend_from_slice(b"\nendstream\n");}
 writeln!(out,"endobj")?;
 }
    let xref = out.len();
    writeln!(out, "xref\n0 6\n0000000000 65535 f ")?;
    for n in offsets {
        writeln!(out, "{n:010} 00000 n ")?;
    }
    writeln!(
        out,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )?;
    Ok(out)
}
#[tauri::command]
pub async fn board_export(
    state: tauri::State<'_, Shared>,
    session: u64,
    format: String,
    image: String,
) -> Reply<bool> {
    job(&state, move |s| {
        let c = Arc::new(Control::default());
        let (root, _lease) = operations::reserve(s, session, c.clone())?;
        ensure!(
            matches!(format.as_str(), "png" | "jpg" | "pdf"),
            "Choose PNG, JPEG or PDF"
        );
        let (bytes, w, h) = raster(&image, &format)?;
        let data = if format == "pdf" {
            pdf(&bytes, w, h)?
        } else {
            bytes
        };
        let Some(path) = rfd::FileDialog::new()
            .set_title("Export moodboard")
            .add_filter("Board", &[&format])
            .set_file_name(format!("Moodboard.{format}"))
            .save_file()
        else {
            return Ok(false);
        };
        let dir = export::destination(path.parent().context("Missing destination")?, &root)?;
        let filename = path
            .file_name()
            .and_then(|v| v.to_str())
            .context("Invalid filename")?;
        batch::portable(filename)?;
        ensure!(
            filename.to_lowercase().ends_with(&format!(".{format}")),
            "Use the selected file extension"
        );
        let dest = export::available(&dir, filename, false)?
            .context("File exists. Choose another name.")?;
        export::room(data.len() as u64, fs2::available_space(&dir)?)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(&data)?;
        tmp.as_file().sync_all()?;
        storage::verify(tmp.path(), &storage::hex(Sha256::new_with_prefix(&data)))?;
        c.check()?;
        tmp.persist_noclobber(dest)?;
        Ok(true)
    })
    .await
}
#[cfg(test)]
#[test]
fn verify_raster_pdf() -> Result<()> {
    let bytes = include_bytes!("../../../tests/fixtures/0.jpg");
    let (img, w, h) = raster(&STANDARD.encode(bytes), "jpg")?;
    assert!(raster(&STANDARD.encode(bytes), "png").is_err());
    let data = pdf(&img, w, h)?;
    if let Some(root) = std::env::var_os("DAM_BOARD_OUTPUT") {
        let root = std::path::Path::new(&root);
        for format in ["png", "jpg", "pdf"] {
            let ext = if format == "png" { "png" } else { "jpg" };
            let bytes = std::fs::read(root.join(format!("board-{format}.{ext}")))?;
            let (img, w, h) = raster(&STANDARD.encode(bytes), format)?;
            assert_eq!((w, h), (3712, 2464));
            if format == "pdf" {
                let mut dest = std::fs::File::create_new(root.join("board.pdf"))?;
                dest.write_all(&pdf(&img, w, h)?)?;
            }
        }
    }
    assert!(data.starts_with(b"%PDF-1.4") && data.ends_with(b"%%EOF\n"));
    let text = String::from_utf8_lossy(&data);
    let offset: usize = text
        .rsplit_once("startxref\n")
        .unwrap()
        .1
        .lines()
        .next()
        .unwrap()
        .parse()?;
    assert!(data[offset..].starts_with(b"xref"));
    Ok(())
}
