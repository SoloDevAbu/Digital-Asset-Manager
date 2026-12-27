mod codec;
mod engine;
pub mod output;
use crate::{job, library, storage, Reply, Shared, State};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use codec::Source;
use engine::Recipe;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering::SeqCst},
        Mutex,
    },
};

#[derive(Default)]
pub struct Editor {
    // One decode/render lane shared by preview and batch work.
    cache: Mutex<Option<(u64, i64, Source)>>,
    latest: AtomicU64,
}
impl Editor {
    pub fn clear(&self) {
        // Called after releasing the active-library lock. Outstanding jobs
        // observe the changed session before they can publish a frame.
        self.cache.lock().unwrap().take();
    }
}
fn file(root: &Path, db: &Connection, id: i64) -> Result<(PathBuf, String)> {
    let digest=db.query_row("SELECT digest FROM managed JOIN assets ON asset=id WHERE id=? AND trashed=0 AND ext IN ('jpg','jpeg','png','webp')",[id],|r|r.get(0)).context("Choose a managed static JPEG, PNG or WebP. GIF, TIFF, animations and multipage files are unsupported.")?;
    Ok((storage::managed(root, db, id)?, digest))
}
fn read((p, key): (PathBuf, String)) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    std::fs::File::open(p)?
        .take((128 << 20) + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= 128 << 20 && storage::hex(Sha256::new_with_prefix(&bytes)) == key,
        "Oversized or changed original"
    );
    Ok(bytes)
}
fn stamp(
    r: &Recipe,
    png: &str,
    logo: impl FnOnce(i64) -> Result<Vec<u8>>,
) -> Result<Option<image::RgbaImage>> {
    r.validate()?;
    let bytes = match r.mark.as_str() {
        "image" => logo(r.logo)?,
        "text" => {
            ensure!(png.len() <= 8 << 20, "Text watermark too large");
            STANDARD.decode(png)?
        }
        _ => return Ok(None),
    };
    Ok(Some(codec::decode(&bytes, None, true)?.img))
}
fn recipes(db: &Connection, id: i64) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT id,name,source,recipe FROM image_recipes WHERE source=?1 OR source IS NULL UNION ALL SELECT -child,'Last derived edit',source,recipe FROM image_lineage WHERE source=?1 ORDER BY id DESC LIMIT 200")?;
    let rows=stmt.query_map([id],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"asset":r.get::<_,Option<i64>>(2)?,"recipe":r.get::<_,String>(3)?})))?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}
#[tauri::command]
pub async fn edit_data(
    state: tauri::State<'_, Shared>,
    session: u64,
    request: crate::organization::Request,
) -> Reply<Value> {
    job(&state, move |s| {
        s.with(session, |lib| catalog_data(lib, request))
    })
    .await
}
fn catalog_data(
    lib: &mut library::Library,
    mut request: crate::organization::Request,
) -> Result<Value> {
    if request.action == "choices" {
        let sql = if request.kind == "font" {
            "SELECT asset,a.name FROM font_faces f CROSS JOIN assets a ON asset=id WHERE a.trashed=0 AND f.version=1 AND instr(lower(a.name),lower(?))>0 ORDER BY asset LIMIT 80"
        } else {
            "SELECT id,name FROM assets INDEXED BY by_type WHERE trashed=0 AND format IN ('PNG','JPG','JPEG','WEBP') AND instr(lower(name),lower(?))>0 AND EXISTS(SELECT 1 FROM managed WHERE asset=id) LIMIT 80"
        };
        let mut stmt = lib.db.prepare(sql)?;
        let rows = stmt
            .query_map([&request.search], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        return Ok(json!(rows));
    }
    let id = if request.id > 0 {
        request.id
    } else {
        let (ids, rev) = request.resolve(lib)?;
        let revision: i64 = lib
            .db
            .query_row("SELECT revision FROM sequence", [], |r| r.get(0))?;
        ensure!(rev.is_none_or(|v| v == revision), "Selection changed");
        let mut sample = None;
        for chunk in ids.chunks(512) {
            use rusqlite::OptionalExtension;
            sample=lib.db.query_row(
                "SELECT a.id FROM json_each(?) j CROSS JOIN assets a ON a.id=j.value
                 JOIN managed m ON m.asset=a.id WHERE a.trashed=0 AND m.ext IN ('jpg','jpeg','webp','png') LIMIT 1",
                [serde_json::to_string(chunk)?],|r|r.get::<_,i64>(0)).optional()?;
            if sample.is_some() {
                break;
            }
        }
        sample.context("Select at least one static JPEG, PNG or WebP")?
    };
    let db = &lib.db;
    file(&lib.root, db, id)?;
    if request.action == "save" {
        let r: Recipe = serde_json::from_value(request.data)?;
        r.validate()?;
        ensure!(
            !request.name.trim().is_empty() && request.name.len() <= 120,
            "Enter a recipe name"
        );
        let source = (request.kind != "preset").then_some(id);
        db.execute(
            "INSERT INTO image_recipes(source,name,recipe,saved) VALUES(?,?,?,unixepoch())",
            params![source, request.name, serde_json::to_string(&r)?],
        )?;
    }
    let mut info = db.query_row(
        "SELECT name,bytes,(SELECT source FROM image_lineage WHERE child=id),
         (SELECT revision FROM sequence),format FROM assets WHERE id=?",
        [id],
        |r| {
            Ok(json!({
                "id":id, "name":r.get::<_,String>(0)?, "bytes":r.get::<_,u64>(1)?,
                "parent":r.get::<_,Option<i64>>(2)?, "revision":r.get::<_,i64>(3)?,
                "format":r.get::<_,String>(4)?
            }))
        },
    )?;
    info["recipes"] = json!(recipes(db, id)?);
    Ok(info)
}
fn source(s: &State, session: u64, id: i64) -> Result<Vec<u8>> {
    read(s.with(session, |l| file(&l.root, &l.db, id))?)
}
#[tauri::command]
pub async fn edit_release(
    state: tauri::State<'_, Shared>,
    session: u64,
    ticket: u64,
    close: bool,
) -> Reply<()> {
    if state.session.load(SeqCst) != session {
        return Ok(());
    }
    state.editor.latest.fetch_max(ticket, SeqCst);
    if close {
        job(&state, move |s| {
            let mut cache = s.editor.cache.lock().unwrap();
            if s.editor.latest.load(SeqCst) == ticket {
                *cache = None
            }
            Ok(())
        })
        .await?
    }
    Ok(())
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn edit_preview(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
    ticket: u64,
    recipe: Recipe,
    png: String,
    mode: String,
) -> Reply<tauri::ipc::Response> {
    if state.session.load(SeqCst) != session {
        return Err("Library closed".into());
    }
    state.editor.latest.fetch_max(ticket, SeqCst);
    job(&state, move |s| {
        let check = || {
            ensure!(
                s.session.load(SeqCst) == session && s.editor.latest.load(SeqCst) == ticket,
                "Superseded"
            );
            Ok(())
        };
        let mut cache = s.editor.cache.lock().unwrap();
        check()?;
        let proof = mode == "proof";
        let full;
        let (pixels, original, exif) = if proof {
            full = codec::decode(&source(s, session, id)?, None, false)?;
            (Cow::Owned(full.img), full.size, full.exif.as_deref())
        } else {
            if !matches!(&*cache,Some((a,b,_)) if *a==session&&*b==id) {
                let image = codec::decode(&source(s, session, id)?, Some(1600), false)?;
                check()?;
                *cache = Some((session, id, image))
            }
            let src = &cache.as_ref().unwrap().2;
            (Cow::Borrowed(&src.img), src.size, src.exif.as_deref())
        };
        let mut header = vec![];
        let bytes = if mode == "before" {
            for v in [original.0, original.1, original.0, original.1, 0] {
                header.extend(v.to_le_bytes())
            }
            let mut out = vec![];
            image::ImageEncoder::write_image(
                image::codecs::png::PngEncoder::new(&mut out),
                pixels.as_raw(),
                pixels.width(),
                pixels.height(),
                image::ExtendedColorType::Rgba8,
            )?;
            out
        } else {
            let mark = stamp(&recipe, &png, |n| source(s, session, n))?;
            let (img, size) =
                engine::render(pixels, original, &recipe, mark.as_ref(), !proof, &check)?;
            let mut settings = recipe.clone();
            if !proof {
                settings.target = 0
            }
            let out = codec::encode(&img, exif, &settings, &check)?;
            let estimate = out.len() as f64 * (size.0 as f64 * size.1 as f64)
                / (img.width() as f64 * img.height() as f64);
            for v in [
                original.0,
                original.1,
                size.0,
                size.1,
                estimate.round() as u32,
            ] {
                header.extend(v.to_le_bytes())
            }
            if proof && size.0.max(size.1) > 1600 {
                drop(img);
                let mut buf = vec![];
                image::load_from_memory(&out)?
                    .thumbnail(1600, 1600)
                    .write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Png)?;
                buf
            } else {
                out
            }
        };
        check()?;
        header.extend(bytes);
        Ok(tauri::ipc::Response::new(header))
    })
    .await
}
#[cfg(test)]
mod tests;
