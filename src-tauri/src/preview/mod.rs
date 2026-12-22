//! Short lived read capabilities. Neither URLs nor commands accept paths.
mod raster;
mod sound;
#[cfg(target_os = "linux")]
mod stream;
use crate::{job, storage, Reply, Shared, State};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        Arc, Mutex,
    },
    time::UNIX_EPOCH,
};
use tauri::http::{Request, Response};

#[derive(Default)]
pub struct Manager {
    leases: Mutex<VecDeque<Arc<Source>>>,
    decode: Mutex<()>,
    sound: Mutex<()>,
    streams: std::sync::atomic::AtomicUsize,
}
#[derive(Serialize)]
pub struct Source {
    token: String,
    stamp: String,
    bytes: u64,
    mime: &'static str,
    codec: String,
    #[serde(skip)]
    path: PathBuf,
    #[serde(skip)]
    stop: Arc<AtomicBool>,
    url: Option<String>,
    #[serde(skip)]
    address: Option<std::net::SocketAddr>,
}
impl Source {
    fn close(&self) {
        self.stop.store(true, Relaxed);
        if let Some(addr) = self.address {
            let _ =
                std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(10));
        }
    }
    fn live(&self) -> Result<()> {
        ensure!(!self.stop.load(Relaxed), "Preview closed");
        Ok(())
    }
}
impl Manager {
    pub fn clear(&self) {
        for s in self.leases.lock().unwrap().drain(..) {
            s.close();
        }
    }
    fn find(&self, token: &str) -> Result<Arc<Source>> {
        self.leases
            .lock()
            .unwrap()
            .iter()
            .find(|s| s.token == token)
            .cloned()
            .context("Preview expired")
    }
}
#[tauri::command]
pub async fn preview_open(
    state: tauri::State<'_, Shared>,
    session: u64,
    id: i64,
) -> Reply<Arc<Source>> {
    job(&state, move |s| {
        let path = s.with(session, |lib| storage::managed(&lib.root, &lib.db, id))?;
        let meta = path.metadata()?;
        let bytes = meta.len();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .context("Missing file type")?;
        // Raster signature checks use only the header. Keep the larger
        // bounded probe for media containers and codec markers.
        let limit = if matches!(
            ext,
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tiff" | "tif" | "ico"
        ) {
            512
        } else {
            65536
        };
        let mut data = Vec::with_capacity(limit.min(bytes) as usize);
        File::open(&path)?.take(limit).read_to_end(&mut data)?;
        let mime = match ext {
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tiff" | "tif" | "ico" => {
                let fmt = image::ImageFormat::from_extension(ext).context("Invalid extension")?;
                ensure!(image::guess_format(&data)? == fmt, "Wrong signature");
                fmt.to_mime_type()
            }
            "svg" => "image/svg+xml",
            _ => crate::media::inspect(&path, ext, &data, bytes)?.mime,
        };
        ensure!(
            mime.starts_with("image/") || streamable(mime),
            "No internal viewer"
        );
        // Container sample entry / codec markers are hints, not a playback guarantee.
        let codec = if mime.starts_with("video/") {
            [
                ("avc1", "H.264"),
                ("hvc1", "HEVC"),
                ("hev1", "HEVC"),
                ("vp09", "VP9"),
                ("V_VP9", "VP9"),
                ("V_VP8", "VP8"),
                ("av01", "AV1"),
                ("V_AV1", "AV1"),
                ("MJPG", "Motion JPEG"),
            ]
            .into_iter()
            .find(|(needle, _)| data.windows(needle.len()).any(|w| w == needle.as_bytes()))
            .map(|p| p.1)
            .unwrap_or("")
        } else {
            ""
        };
        let mut random = [0; 16];
        let token = format!(
            "{:032x}",
            getrandom::fill(&mut random)
                .map(|_| u128::from_le_bytes(random))
                .map_err(|_| anyhow::anyhow!("Cannot start preview"))?
        );
        let stamp = format!(
            "{bytes}-{}",
            meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos()
        );
        #[allow(unused_mut)]
        let mut source = Source {
            token,
            stamp,
            path,
            mime,
            codec: codec.to_owned(),
            bytes,
            stop: Arc::default(),
            url: None,
            address: None,
        };

        let mut leases = s.viewer.leases.lock().unwrap();
        ensure!(session == s.session.load(Relaxed), "Library changed");
        #[cfg(target_os = "linux")]
        if mime.starts_with("audio/") || mime.starts_with("video/") {
            stream::listen(&mut source)?;
        }
        let source = Arc::new(source);
        if leases.len() >= 6 {
            leases.pop_front().unwrap().close();
        }
        leases.push_back(source.clone());
        Ok(source)
    })
    .await
}
#[tauri::command]
pub fn preview_close(state: tauri::State<'_, Shared>, token: String) {
    state.viewer.leases.lock().unwrap().retain(|s| {
        if s.token != token {
            return true;
        }
        s.close();
        false
    });
}
fn streamable(mime: &str) -> bool {
    mime.starts_with("audio/") || mime.starts_with("video/") || mime == "application/pdf"
}
const CHUNK: u64 = 2 << 20;
fn span(value: &str, len: u64) -> Option<(u64, u64)> {
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start = if a.is_empty() {
        len.saturating_sub(b.parse().ok()?)
    } else {
        a.parse().ok()?
    };
    let end = if b.is_empty() || a.is_empty() {
        len
    } else {
        b.parse::<u64>().ok()?.saturating_add(1).min(len)
    };
    (start < end).then_some((start, end))
}
fn range(value: &str, len: u64) -> Option<(u64, u64)> {
    let (start, end) = span(value, len)?;
    Some((start, end.min(start.saturating_add(CHUNK))))
}
type Output = Response<Vec<u8>>;
fn serve(state: &State, req: Request<Vec<u8>>) -> Result<Output> {
    let mut parts = req.uri().path().trim_start_matches('/').split('.');
    let src = state.viewer.find(parts.next().unwrap_or(""))?;
    let head = req.method() == "HEAD";
    ensure!(head || req.method() == "GET", "Read only");
    let mut out = Response::builder()
        .header("Access-Control-Allow-Origin", "*")
        .header(
            "Access-Control-Expose-Headers",
            "Content-Range, Accept-Ranges, Content-Length",
        )
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store");
    let path = &src.path;
    storage::folder(path.parent().unwrap())?;
    storage::folder(path.parent().unwrap().parent().unwrap())?;
    ensure!(
        !storage::linked(path) && path.metadata()?.len() == src.bytes,
        "Original changed"
    );
    if streamable(src.mime) {
        let len = src.bytes;
        let arg = req.headers().get("Range").and_then(|s| s.to_str().ok());
        let (start, end) = if let Some(r) = arg {
            let Some((a, b)) = range(r, len) else {
                return Ok(out
                    .status(416)
                    .header("Content-Range", format!("bytes */{len}"))
                    .body(vec![])?);
            };
            out = out
                .status(206)
                .header("Content-Range", format!("bytes {a}-{}/{len}", b - 1));
            (a, b)
        } else if let Some(start) = parts.next() {
            // PDF DataRangeTransport requests explicit spans without a CORS preflight.
            let a = start.parse::<u64>()?;
            let b = parts.next().context("End")?.parse::<u64>()?;
            ensure!(a < b && b <= len && b - a <= CHUNK, "Invalid span");
            (a, b)
        } else {
            if !head && len > CHUNK {
                out = out
                    .status(206)
                    .header("Content-Range", format!("bytes 0-{}/{len}", CHUNK - 1));
            }
            (0, if head { len } else { len.min(CHUNK) })
        };
        let mut body = vec![];
        if !head {
            let mut f = File::open(path)?;
            f.seek(SeekFrom::Start(start))?;
            body.resize((end - start) as usize, 0);
            f.read_exact(&mut body)?;
        }
        src.live()?;
        Ok(out
            .header("Content-Type", src.mime)
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", (end - start).to_string())
            .body(body)?)
    } else {
        let edge = parts.next().context("Edge")?.parse::<u32>()?;
        ensure!(
            matches!(edge, 768 | 1536 | 2048 | 3072 | 4096),
            "Invalid size"
        );
        let _guard = state
            .viewer
            .decode
            .lock()
            .map_err(|_| anyhow::anyhow!("Decoder unavailable"))?;
        src.live()?;
        let (mime, body) = raster::render(&src, edge)?;
        src.live()?;
        Ok(out.header("Content-Type", mime).body(body)?)
    }
}
pub fn respond(state: &State, req: Request<Vec<u8>>) -> Output {
    let error = |status| {
        Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };
    if state
        .viewer
        .streams
        .fetch_update(Relaxed, Relaxed, |n| (n < 12).then_some(n + 1))
        .is_err()
    {
        return error(503);
    }
    let result = serve(state, req);
    state.viewer.streams.fetch_sub(1, Relaxed);
    result.unwrap_or_else(|_| error(404))
}
#[tauri::command]
pub async fn waveform(
    state: tauri::State<'_, Shared>,
    token: String,
    progress: tauri::ipc::Channel<sound::Analysis>,
) -> Reply<tauri::ipc::Response> {
    job(&state, move |s| {
        let src = s.viewer.find(&token)?;
        ensure!(src.mime.starts_with("audio/"), "Expected audio");
        let _guard = s
            .viewer
            .sound
            .lock()
            .map_err(|_| anyhow::anyhow!("Audio analysis unavailable"))?;
        src.live()?;
        Ok(tauri::ipc::Response::new(sound::analyze(&src, progress)?))
    })
    .await
}
#[cfg(test)]
mod range_tests {
    use super::*;
    #[test]
    fn byte_ranges() {
        assert_eq!(range("bytes=4-8", 9), Some((4, 9)));
        assert_eq!(range("bytes=-5", 9), Some((4, 9)));
        assert_eq!(range("bytes=2-", u64::MAX), Some((2, CHUNK + 2)));
        for v in [
            "bytes=9-",
            "bytes=-0",
            "bytes=6-2",
            "bytes=0-1,3-6",
            "bytes=-",
            "x=0-",
        ] {
            assert!(range(v, 9).is_none())
        }
    }
}

#[cfg(test)]
mod tests;
