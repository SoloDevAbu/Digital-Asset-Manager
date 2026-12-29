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
const PARTS:[Part;3]=[
Part{file:"model.pt",url:"https://github.com/mlfoundations/open_clip/releases/download/v0.2-weights/vit_b_32-quickgelu-laion400m_e32-46683a32.pt",size:605159845,sha:"46683a32721d5c68911153698992361285d20ca690bb4f317c11e45c03d798fa"},
Part{file:"vocab.gz",url:"https://raw.githubusercontent.com/mlfoundations/open_clip/v2.32.0/src/open_clip/bpe_simple_vocab_16e6.txt.gz",size:1356917,sha:"924691ac288e54409236115652ad4aa250f48203de50a9e4722a6ecd48d6804a"},
Part{file:"eng.traineddata",url:"https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata",size:4113088,sha:"7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"}
];
pub fn verified(root: &Path, i: usize) -> Result<File> {
    let part = &PARTS[i];
    let p = root.join(part.file);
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
pub fn installed(root: &Path, kind: &str) -> bool {
    let dir = root.join(kind);
    folder(root).is_ok()
        && folder(&dir).is_ok()
        && parts(kind).is_ok_and(|mut ids| {
            ids.all(|i| {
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
    ) -> Result<()> {
        let _guard = self
            .gate
            .try_lock()
            .ok()
            .context("Another transfer is running")?;
        self.stop.store(0, SeqCst);
        let ids = parts(kind)?;
        fs::create_dir_all(root)?;
        folder(root)?;
        if action == "remove" {
            return clear(root, kind);
        }
        let dest = root.join(kind);
        ensure!(
            !dest.try_exists()?,
            "Remove the existing model before reinstalling"
        );
        let from = if action == "local" {
            Some(
                rfd::FileDialog::new()
                    .pick_folder()
                    .context("No package chosen")?,
            )
        } else {
            None
        };
        let stage = root.join(format!("{kind}.part"));
        if !stage.exists() {
            fs::create_dir(&stage)?;
        }
        folder(&stage)?;
        let mut done = 0;
        for i in ids {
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
                        let _ = app.emit("ai-transfer", (kind, completed));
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
