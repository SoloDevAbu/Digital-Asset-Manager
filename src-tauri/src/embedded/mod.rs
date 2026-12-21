//! Latest selection wins. Only one parser owns the scratch space. Duplicate
//! requests recheck the cache after acquiring the gate. Never take a path via IPC.
mod containers;
mod movie;
mod picture;
mod sound;
use crate::{job, storage, Reply, Shared};
use anyhow::{ensure, Result};
use std::{
    collections::{BTreeMap, VecDeque},
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::{
        atomic::{AtomicU64, Ordering::SeqCst},
        Mutex,
    },
    time::{Instant, SystemTime},
};

type Key = (u64, i64, u64, SystemTime);
#[derive(Default)]
pub struct Manager {
    ticket: AtomicU64,
    gate: Mutex<()>,
    cache: Mutex<VecDeque<(Key, Report)>>,
}
impl Manager {
    pub fn clear(&self) {
        self.ticket.store(0, SeqCst);
        self.cache.lock().unwrap().clear();
    }
}
#[derive(serde::Serialize, Default, Clone)]
struct Report {
    values: BTreeMap<String, String>,
    location: bool,
    #[serde(skip)]
    gps: BTreeMap<String, String>,
}
impl Report {
    fn put(&mut self, label: &str, v: impl ToString) {
        let text = v
            .to_string()
            .chars()
            .filter(|c| !c.is_control())
            .take(512)
            .collect::<String>();
        if !text.trim().is_empty() {
            self.values.insert(label.into(), text.trim().into());
        }
    }
    fn duration(&mut self, seconds: f64, len: u64) {
        if seconds.is_finite() && seconds > 0. {
            self.put("Duration", format!("{seconds:.3} s"));
            self.put(
                "Overall bitrate",
                format!("{:.1} kb/s", len as f64 * 0.008 / seconds),
            );
        }
    }
    fn disclose(mut self, show: bool) -> Self {
        self.location = !self.gps.is_empty();
        if show {
            self.values.append(&mut self.gps);
        }
        self
    }
}
#[tauri::command]
pub fn cancel_technical(state: tauri::State<'_, Shared>, session: u64, ticket: u64) {
    if session == state.session.load(SeqCst) {
        let _ = state
            .inspector
            .ticket
            .compare_exchange(ticket, 0, SeqCst, SeqCst);
    }
}
#[tauri::command]
pub async fn copy_text(state: tauri::State<'_, Shared>, session: u64, text: String) -> Reply<()> {
    job(&state, move |s| {
        ensure!(
            session == s.session.load(SeqCst) && text.len() <= 2 << 20,
            "Cannot copy this selection"
        );
        let mut clip = s.clipboard.lock().unwrap();
        if clip.is_none() {
            *clip = Some(arboard::Clipboard::new()?);
        }
        clip.as_mut().unwrap().set_text(text)?;
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn technical(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
    ticket: u64,
    refresh: bool,
    location: bool,
) -> Reply<serde_json::Value> {
    if session != state.session.load(SeqCst) || ticket == 0 {
        return Err("Library changed".into());
    }
    state.inspector.ticket.store(ticket, SeqCst);
    job(&state, move |s| {
        let m = &s.inspector;
        let live = || ticket == m.ticket.load(SeqCst) && session == s.session.load(SeqCst);
        let _gate = m.gate.lock().unwrap();
        ensure!(live(), "Cancelled");
        let path = s.with(session, |lib| storage::managed(&lib.root, &lib.db, id))?;
        let file = File::open(&path)?;
        let stat = file.metadata()?;
        let key = (session, id, stat.len(), stat.modified()?);
        if !refresh {
            let cache = m.cache.lock().unwrap();
            if let Some((_, v)) = cache.iter().find(|(k, _)| k == &key) {
                return Ok(serde_json::to_value(v.clone().disclose(location))?);
            }
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let report =
            std::panic::catch_unwind(|| extract(file, ext, key.2, &live)).unwrap_or_default();
        let mut cache = m.cache.lock().unwrap();
        ensure!(live(), "Cancelled");
        cache.retain(|(k, _)| k.1 != id);
        cache.push_front((key, report.clone()));
        cache.truncate(48);
        Ok(serde_json::to_value(report.disclose(location))?)
    })
    .await
}

fn extract(mut file: File, ext: &str, len: u64, live: &dyn Fn() -> bool) -> Report {
    let mut out = Report::default();
    let start = Instant::now();
    let active = || live() && start.elapsed().as_millis() < 1500;
    match ext {
        "mp4" | "mov" | "m4a" => {
            movie::parse(&mut file, len, &mut out, &active);
            if ext == "m4a" && active() && file.rewind().is_ok() {
                let _ = sound::parse(file, len, &mut out);
            }
        }
        "wav" | "flac" | "mp3" | "ogg" => {
            let _ = sound::parse(file, len, &mut out);
        }
        "mkv" | "webm" | "avi" => {
            let mut b = Vec::new();
            if file.take(512 << 10).read_to_end(&mut b).is_ok() && active() {
                if ext == "avi" {
                    containers::avi(&b, len, &mut out);
                } else {
                    containers::matroska(&b, len, &mut out);
                }
            }
        }
        "jpeg" | "jpg" | "webp" | "png" | "bmp" | "gif" | "tif" | "tiff" | "ico" => {
            let mut bytes = Vec::new();
            if file
                .by_ref()
                .take(512 << 10)
                .read_to_end(&mut bytes)
                .is_ok()
                && active()
            {
                picture::parse(&bytes, &mut out);
            }
        }
        _ => {}
    }
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_headers() -> Result<()> {
        for (name, key) in [
            ("Orbit.jpg", "Pixel format"),
            ("Swatch.png", "Alpha channel"),
            ("Loop.mp4", "Video resolution"),
            ("Loop.mov", "Video codec"),
            ("Loop.webm", "Video codec"),
            ("Loop.mkv", "Video codec"),
            ("Loop.avi", "Video resolution"),
            ("Sound.wav", "Duration"),
            ("Sound.flac", "Audio channels"),
            ("Sound.mp3", "Sample rate"),
            ("Sound.m4a", "Duration"),
            ("Sound.ogg", "Sample rate"),
        ] {
            let f = File::open(format!(
                "{}/../tests/samples/{name}",
                env!("CARGO_MANIFEST_DIR")
            ))?;
            let len = f.metadata()?.len();
            let report = extract(f, name.split('.').next_back().unwrap(), len, &|| true);
            assert!(report.values.contains_key(key), "{name} missing {key}");
        }
        Ok(())
    }
    #[test]
    fn malformed_and_cancelled() -> Result<()> {
        let mut f = tempfile::tempfile()?;
        std::io::Write::write_all(&mut f, b"\xff\xff\xff\xffmoov")?;
        assert!(extract(f, "mp4", 8, &|| true).values.is_empty());
        let mut out = Report::default();
        picture::parse(b"II*\0\xff\xff\xff\xff", &mut out);
        assert!(out.values.is_empty());
        Ok(())
    }
}
