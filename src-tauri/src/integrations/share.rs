use super::*;
use crate::{
    organization::{export, Request},
    storage,
};
use image::ImageDecoder;
use std::borrow::Cow;
use tempfile::TempDir;

pub(crate) fn clipboard(state: &State, dir: &Path) -> Result<Vec<PathBuf>> {
    let mut lock = state.clipboard.lock().unwrap();
    if lock.is_none() {
        *lock = Some(arboard::Clipboard::new()?);
    }
    let clip = lock.as_mut().unwrap();
    if let Ok(files) = clip.get().file_list() {
        if !files.is_empty() {
            ensure!(
                files.len() <= 1000
                    && files
                        .iter()
                        .all(|p| p.is_absolute() && p.is_file() && !storage::linked(p)),
                "Paste up to 1,000 local files"
            );
            return Ok(files);
        }
    }
    let data = clip
        .get_image()
        .context("Copy a local file or an image first")?;
    encode(data, dir)
}
pub(super) fn encode(data: arboard::ImageData, dir: &Path) -> Result<Vec<PathBuf>> {
    ensure!(
        data.width <= 8192
            && data.height <= 8192
            && data.width * data.height <= 16_777_216
            && data.bytes.len() == data.width * data.height * 4,
        "Clipboard image exceeds 16 megapixels"
    );
    let path = dir.join("Clipboard.png");
    image::save_buffer(
        &path,
        &data.bytes,
        data.width as u32,
        data.height as u32,
        image::ColorType::Rgba8,
    )?;
    Ok(vec![path])
}
pub(super) fn prepare(
    s: &State,
    session: u64,
    mut r: Request,
) -> Result<Option<(TempDir, Vec<PathBuf>)>> {
    let ctrl = Arc::new(Control::default());
    let (_, _lease) = operations::reserve(s, session, ctrl.clone())?;
    let files=s.with(session,|l|{
 let ids=r.resolve(l)?.0;
 ensure!(!ids.is_empty()&&ids.len()<=100,"Share up to 100 assets");
 let mut stmt=l.db.prepare("SELECT name,digest,bytes FROM assets JOIN managed ON asset=id WHERE id=? AND trashed=0")?;
 ids.into_iter().map(|id|{
 let row:(String,String,u64)=stmt.query_row([id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
 Ok((storage::managed(&l.root,&l.db,id)?,row))
 }).collect::<Result<Vec<_>>>()
 })?;
    if r.action == "image" {
        ensure!(files.len() == 1, "Choose one image");
        let mut decoder = crate::media::decoder(&files[0].0)?;
        ensure!(
            decoder.total_bytes() <= 64 << 20,
            "Image too large for clipboard"
        );
        let orientation = decoder.orientation()?;
        let mut img = image::DynamicImage::from_decoder(decoder)?;
        img.apply_orientation(orientation);
        let mut lock = s.clipboard.lock().unwrap();
        if lock.is_none() {
            *lock = Some(arboard::Clipboard::new()?);
        }
        lock.as_mut().unwrap().set_image(arboard::ImageData {
            width: img.width() as usize,
            height: img.height() as usize,
            bytes: Cow::Owned(img.into_rgba8().into_raw()),
        })?;
        return Ok(None);
    }
    ensure!(r.action == "drag", "Unknown action");
    let dir = tempfile::Builder::new().prefix(".dam-drag-").tempdir()?;
    let total = files
        .iter()
        .fold(0u64, |n, (_, (_, _, bytes))| n.saturating_add(*bytes));
    ensure!(total <= 1 << 30, "Use Export for selections over 1 GiB");
    export::room(total, fs2::available_space(dir.path())?)?;
    let mut staged = vec![];
    for (src, (name, key, _)) in files {
        let ext = src
            .extension()
            .context("Missing extension")?
            .to_string_lossy();
        let stem = Path::new(&name)
            .file_stem()
            .context("Invalid name")?
            .to_string_lossy();
        let target = export::available(dir.path(), &format!("{stem}.{ext}"), true)?
            .context("Name unavailable")?;
        export::copy(&src, &target, &key, &ctrl)?;
        staged.push(target);
    }
    Ok(Some((dir, staged)))
}
#[tauri::command]
pub async fn share_assets(
    window: tauri::Window,
    state: tauri::State<'_, Shared>,
    session: u64,
    request: Request,
) -> Reply<()> {
    if let Some((dir, paths)) = job(&state, move |s| prepare(s, session, request)).await? {
        let win = window.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                let result = (|| -> Result<()> {
                    let s = win.state::<Shared>();
                    s.with(session, |_| {
                        *s.integrations.drag.lock().unwrap() = Some(dir);
                        Ok(())
                    })?;
                    #[cfg(target_os = "linux")]
                    let win = win.gtk_window()?;
                    drag::start_drag(
                        &win,
                        drag::DragItem::Files(paths),
                        drag::Image::Raw(include_bytes!("../../icons/32x32.png").to_vec()),
                        |_, _| {},
                        drag::Options::default(),
                    )
                    .map_err(|_| anyhow::anyhow!("Drag unavailable"))?;
                    Ok(())
                })();
                let _ = tx.send(result.map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())??;
    }
    Ok(())
}
