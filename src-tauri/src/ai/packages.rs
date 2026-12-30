use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek},
    path::Path,
};
struct Part {
    file: &'static str,
    url: &'static str,
    size: u64,
    sha: &'static str,
}
const PARTS:[Part;4]=[
Part{file:"model.pt",url:"https://github.com/mlfoundations/open_clip/releases/download/v0.2-weights/vit_b_32-quickgelu-laion400m_e32-46683a32.pt",size:605159845,sha:"46683a32721d5c68911153698992361285d20ca690bb4f317c11e45c03d798fa"},
Part{file:"vocab.gz",url:"https://raw.githubusercontent.com/mlfoundations/open_clip/v2.32.0/src/open_clip/bpe_simple_vocab_16e6.txt.gz",size:1356917,sha:"924691ac288e54409236115652ad4aa250f48203de50a9e4722a6ecd48d6804a"},
Part{file:"eng.traineddata",url:"https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata",size:4113088,sha:"7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"},
// Derived deterministically from part 0 by clip::pack. No separate
// network origin is trusted for these weights.
Part{file:"model.int8",url:"",size:170775040,sha:"50be28127306054f367d29cc10a5e5983c4acd76cf355c9f71044e0f9d50f229"}
];
pub fn verified(root: &Path, i: usize) -> Result<File> {
    verify_path(&root.join(PARTS[i].file), i)
}
fn verify_path(p: &Path, i: usize) -> Result<File> {
    let part = &PARTS[i];
    ensure!(
        !crate::storage::linked(&p) && p.is_file() && p.metadata()?.len() == part.size,
        "Model missing or incomplete"
    );
    let mut f = File::open(p)?;
    let mut digest = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    ensure!(
        crate::storage::hex(digest) == part.sha,
        "Model integrity check failed"
    );
    f.rewind()?;
    Ok(f)
}

use crate::storage::{folder, linked};
use anyhow::Context;
use std::{
    fs,
    io::Write,
    sync::{
        atomic::{AtomicUsize, Ordering::SeqCst},
        Mutex,
    },
    time::Duration,
};
use tauri::Emitter;

#[derive(Default)]
pub struct Transfer {
    gate: Mutex<()>,
    stop: AtomicUsize,
}

fn parts(kind: &str) -> Result<std::ops::Range<usize>> {
    Ok(match kind {
        "vision" => 0..2,
        "ocr" => 2..3,
        _ => anyhow::bail!("Unknown model"),
    })
}
pub fn vision_version(root: &Path) -> i64 {
    if root.join("vision/model.int8").is_file() {
        super::index::COMPACT
    } else {
        super::index::VISION
    }
}
pub fn installed(root: &Path, kind: &str) -> bool {
    let dir = root.join(kind);
    folder(root).is_ok()
        && folder(&dir).is_ok()
        && parts(kind).is_ok_and(|mut ids| {
            ids.all(|i| {
                let i = if i == 0 && vision_version(root) == super::index::COMPACT {
                    3
                } else {
                    i
                };
                let p = dir.join(PARTS[i].file);
                !linked(&p)
                    && p.metadata()
                        .is_ok_and(|m| m.is_file() && m.len() == PARTS[i].size)
            })
        })
}
fn stream(
    mut input: impl Read,
    mut file: File,
    mut left: u64,
    stop: &AtomicUsize,
    mut progress: impl FnMut(u64),
) -> Result<()> {
    let mut buf = vec![0; 128 * 1024];
    loop {
        ensure!(stop.load(SeqCst) == 0, "Transfer stopped");
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        left = left.checked_sub(n as u64).context("Oversized model")?;
        file.write_all(&buf[..n])?;
        progress(left);
    }
    file.sync_all()?;
    ensure!(left == 0, "Incomplete download. Resume to retry.");
    Ok(())
}

impl Transfer {
    pub(super) fn idle(&self) -> Result<std::sync::MutexGuard<'_, ()>> {
        self.gate
            .try_lock()
            .ok()
            .context("Another transfer is running")
    }
    pub fn control(&self, action: &str, root: &Path, kind: &str) -> Result<()> {
        parts(kind)?;
        self.stop
            .store(if action == "pause" { 1 } else { 2 }, SeqCst);
        if action == "cancel" {
            let _guard = self.gate.lock().unwrap();
            clear(root, &format!("{kind}.part"))?;
        }
        Ok(())
    }
    pub fn change(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        action: &str,
        kind: &str,
        compact: bool,
        enabled: &std::sync::atomic::AtomicBool,
    ) -> Result<()> {
        let _guard = self.idle()?;
        ensure!(!enabled.load(SeqCst), "Disable AI before changing models");
        self.stop.store(0, SeqCst);
        parts(kind)?;
        fs::create_dir_all(root)?;
        folder(root)?;
        if action == "remove" {
            return clear(root, kind);
        }
        if action == "optimize" {
            ensure!(
                kind == "vision" && installed(root, kind),
                "Install vision first"
            );
            return self.convert(&root.join("vision"));
        }
        let from = if action == "local" {
            Some(
                rfd::FileDialog::new()
                    .pick_folder()
                    .context("No package chosen")?,
            )
        } else {
            None
        };
        self.install(root, kind, compact, from.as_deref(), |n| {
            let _ = app.emit("ai-transfer", (kind, n));
        })
    }

    fn convert(&self, dir: &Path) -> Result<()> {
        folder(dir)?;
        let destination = dir.join(PARTS[3].file);
        let original = dir.join(PARTS[0].file);
        let temp = dir.join("model.part");
        if destination.try_exists()? {
            // A crash after publication but before cleanup is recoverable.
            verified(dir, 3)?;
        } else {
            ensure!(
                fs2::available_space(dir)? > PARTS[3].size + (8 << 20),
                "Insufficient space for conversion"
            );
            let input = verified(dir, 0)?;
            if temp.try_exists()? {
                fs::remove_file(&temp)?;
            }
            let result = (|| -> Result<()> {
                let mut f = File::create_new(&temp)?;
                super::clip::pack(input, &mut f, || self.stop.load(SeqCst) != 0)?;
                f.sync_all()?;
                drop(f);
                verify_path(&temp, 3)?;
                ensure!(self.stop.load(SeqCst) == 0, "Transfer stopped");
                fs::rename(&temp, &destination)?;
                Ok(())
            })();
            if result.is_err() {
                let _ = fs::remove_file(temp);
            }
            result?;
        }
        if original.try_exists()? {
            fs::remove_file(original)?;
        }
        Ok(())
    }

    fn install(
        &self,
        root: &Path,
        kind: &str,
        compact: bool,
        from: Option<&Path>,
        mut progress: impl FnMut(u64),
    ) -> Result<()> {
        let dest = root.join(kind);
        ensure!(
            !dest.try_exists()?,
            "Remove the existing model before reinstalling"
        );
        let stage = root.join(format!("{kind}.part"));
        if !stage.exists() {
            fs::create_dir(&stage)?;
        }
        folder(&stage)?;
        // Never mix an old partial conversion with the next requested flavor.
        let packed =
            kind == "vision" && compact && from.is_some_and(|p| p.join(PARTS[3].file).is_file());
        let ids = parts(kind)?;
        if kind == "vision" {
            for name in [if packed { "model.pt" } else { "model.int8" }, "model.part"] {
                let p = stage.join(name);
                ensure!(!linked(&p), "Unsafe model location");
                if p.try_exists()? {
                    fs::remove_file(p)?;
                }
            }
        }
        let mut done = 0;
        for i in ids {
            let i = if i == 0 && packed { 3 } else { i };
            let part = &PARTS[i];
            let path = stage.join(part.file);
            ensure!(!linked(&path), "Unsafe model location");
            let mut n = path.metadata().map_or(0, |m| m.len());
            if n > part.size || from.is_some() && path.exists() {
                fs::remove_file(&path)?;
                n = 0
            }
            if n < part.size {
                ensure!(
                    fs2::available_space(root)? > part.size - n + 8 * 1024 * 1024,
                    "Insufficient disk space"
                );
                let input: Box<dyn Read> = if let Some(dir) = &from {
                    let p = dir.join(part.file);
                    ensure!(
                        p.is_file() && !linked(&p) && p.metadata()?.len() == part.size,
                        "Expected {}",
                        part.file
                    );
                    Box::new(File::open(p)?)
                } else {
                    use ureq::tls::{RootCerts, TlsConfig};
                    let agent = ureq::Agent::config_builder()
                        .https_only(true)
                        .timeout_global(Some(Duration::from_secs(1800)))
                        .timeout_recv_body(Some(Duration::from_secs(60)))
                        .tls_config(
                            TlsConfig::builder()
                                .root_certs(RootCerts::PlatformVerifier)
                                .build(),
                        )
                        .build()
                        .new_agent();
                    let mut get = agent.get(part.url);
                    if n > 0 {
                        get = get.header("Range", format!("bytes={n}-"));
                    }
                    let response = get.call().map_err(|_| {
                        anyhow::anyhow!(
                            "Download failed. Retry or install a verified local package."
                        )
                    })?;
                    if response.status() == 200 {
                        if path.exists() {
                            fs::remove_file(&path)?;
                        }
                        n = 0
                    } else {
                        ensure!(
                            response.status() == 206
                                && response
                                    .headers()
                                    .get("Content-Range")
                                    .and_then(|v| v.to_str().ok())
                                    .is_some_and(|s| s.starts_with(&format!("bytes {n}-"))),
                            "Unexpected range"
                        );
                    }
                    Box::new(response.into_body().into_reader())
                };
                if n == 0 && path.exists() {
                    fs::remove_file(&path)?;
                }
                let f = fs::OpenOptions::new()
                    .create_new(n == 0)
                    .append(true)
                    .open(&path)?;
                let mut last = 0;
                stream(input, f, part.size - n, &self.stop, |left| {
                    let completed = done + part.size - left;
                    if completed >= last + 1024 * 1024 || left == 0 {
                        last = completed;
                        progress(completed);
                    }
                })?;
            }
            if let Err(err) = verified(&stage, i) {
                fs::remove_file(path)?;
                return Err(err);
            }
            done += part.size;
        }
        ensure!(self.stop.load(SeqCst) == 0, "Transfer stopped");
        if kind == "vision" && compact && !packed {
            self.convert(&stage)?;
        }
        ensure!(self.stop.load(SeqCst) == 0, "Transfer stopped");
        fs::rename(stage, dest)?;
        Ok(())
    }
}
fn clear(root: &Path, name: &str) -> Result<()> {
    let dir = root.join(name);
    if dir.try_exists()? {
        folder(root)?;
        folder(&dir)?;
        for part in PARTS {
            let path = dir.join(part.file);
            if path.try_exists()? {
                fs::remove_file(path)?
            }
        }
        let tmp = dir.join("model.part");
        if tmp.try_exists()? {
            fs::remove_file(tmp)?;
        }
        fs::remove_dir(dir)?;
    }
    Ok(())
}
#[test]
fn interrupted_and_corrupt() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let p = tmp.path().join("eng.traineddata");
    let stop = AtomicUsize::new(0);
    assert!(stream(&b"half"[..], File::create(&p)?, 8, &stop, |_| {}).is_err());
    assert_eq!(p.metadata()?.len(), 4);
    stop.store(1, SeqCst);
    assert!(stream(
        &b"next"[..],
        fs::OpenOptions::new().append(true).open(&p)?,
        4,
        &stop,
        |_| {}
    )
    .is_err());
    assert_eq!(p.metadata()?.len(), 4);
    stop.store(0, SeqCst);
    stream(
        &b"next"[..],
        fs::OpenOptions::new().append(true).open(&p)?,
        4,
        &stop,
        |_| {},
    )?;
    assert_eq!(fs::read(&p)?, b"halfnext");
    File::create(&p)?.set_len(PARTS[2].size)?;
    assert!(verified(tmp.path(), 2).is_err());
    Ok(())
}

#[test]
fn invalid_compact_install_cannot_replace_a_package() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let transfer = Transfer::default();
    let source = dir.join("source");
    fs::create_dir(&source)?;
    File::create(source.join("model.int8"))?.set_len(16)?;
    assert!(transfer
        .install(dir, "vision", true, Some(&source), |_| {})
        .is_err());
    assert!(!installed(dir, "vision"));
    transfer.control("cancel", dir, "vision")?;
    assert!(!dir.join("vision.part").exists());
    let _guard = transfer.idle()?;
    assert!(transfer.idle().is_err());
    Ok(())
}
#[test]
fn verified_offline_upgrade_and_removal() -> Result<()> {
    let Some(path) = std::env::var_os("DAM_AI_FIXTURE") else {
        return Ok(());
    };
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let transfer = Transfer::default();
    transfer.install(dir, "vision", false, Some(Path::new(&path)), |_| {})?;
    let source = dir.join("vision");
    assert_eq!(vision_version(dir), super::index::VISION);
    transfer.stop.store(1, SeqCst);
    assert!(transfer.convert(&source).is_err());
    assert!(installed(dir, "vision") && !source.join("model.part").exists());
    transfer.stop.store(0, SeqCst);
    transfer.convert(&source)?;
    assert_eq!(vision_version(dir), super::index::COMPACT);
    assert!(!source.join("model.pt").exists());
    let other = tempfile::tempdir()?;
    transfer.install(other.path(), "vision", true, Some(&source), |_| {})?;
    clear(dir, "vision")?;
    assert!(!installed(dir, "vision"));
    assert!(installed(other.path(), "vision"));
    // A deterministic raster exercises the complete image encoder on each
    // native CPU. The separate labeled suite measures retrieval quality.
    let pixels: Vec<_> = (0..224 * 224 * 3)
        .map(|i| (i * 17 ^ i / 224) as u8)
        .collect();
    let encode = |folder: &Path| -> Result<_> {
        let encoder = super::clip::Encoder::load(folder)?;
        Ok([
            encoder.image(&pixels)?,
            encoder.text("a colorful illustration")?,
        ])
    };
    let reference = encode(Path::new(&path))?;
    let candidate = encode(&other.path().join("vision"))?;
    for (a, b) in reference.iter().zip(candidate) {
        let cosine: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
        println!("Paired native embedding cosine {cosine}");
        assert!(cosine > 0.99);
    }
    clear(other.path(), "vision")?;
    Ok(())
}
