mod install;
mod wire;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::PathBuf,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use wire::*;
const FRAME: usize = 320 << 10;
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "op", rename_all = "camelCase")]
enum Command {
    Hello {
        v: u8,
    },
    Begin {
        v: u8,
        session: String,
        capture: Capture,
    },
    Chunk {
        v: u8,
        data: String,
    },
    Finish {
        v: u8,
    },
    Cancel {
        v: u8,
    },
}
fn read(mut r: impl Read) -> Result<Command> {
    let mut header = [0; 4];
    r.read_exact(&mut header)?;
    let size = u32::from_ne_bytes(header) as usize;
    ensure!((1..=FRAME).contains(&size), "Invalid frame");
    let mut buf = vec![0; size];
    r.read_exact(&mut buf)?;
    Ok(serde_json::from_slice(&buf)?)
}
fn reply(v: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    let data = serde_json::to_vec(&v)?;
    ensure!(data.len() <= FRAME, "Response too large");
    out.write_all(&(data.len() as u32).to_ne_bytes())?;
    out.write_all(&data)?;
    out.flush()?;
    Ok(())
}
struct Transfer {
    _lease: fs::File,
    path: PathBuf,
    request: Request,
    file: fs::File,
}
impl Drop for Transfer {
    fn drop(&mut self) {
        for ext in ["req", "data", "out"] {
            let _ = fs::remove_file(self.path.with_extension(ext));
        }
    }
}
impl Transfer {
    fn start(expected: Option<String>, capture: Option<Capture>) -> Result<Self> {
        let root = base()?;
        let session: String = serde_json::from_slice(&fs::read(root.join("active"))?)?;
        ensure!(
            valid(&session) && expected.as_ref().is_none_or(|s| s == &session),
            "Library changed"
        );
        let dir = root.join(&session);
        ensure!(dir.is_dir() && !dir.is_symlink(), "Offline");
        let lease = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("sending"))?;
        fs2::FileExt::try_lock_exclusive(&lease)?;
        // Recover interrupted transfers, with a single producer per user.
        for item in fs::read_dir(&dir)?.flatten() {
            let p = item.path();
            if p.file_stem().and_then(|s| s.to_str()).is_some_and(valid)
                && matches!(p.extension().and_then(|s| s.to_str()), Some("data" | "out"))
                && !p.with_extension("req").exists()
            {
                let _ = fs::remove_file(p);
            }
        }
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(|_| anyhow::anyhow!("Random failed"))?;
        let path = dir.join(format!("{:032x}", u128::from_le_bytes(nonce)));
        let file = fs::File::create_new(path.with_extension("data"))?;
        Ok(Self {
            _lease: lease,
            path,
            request: Request {
                v: VERSION,
                session,
                capture,
            },
            file,
        })
    }
    fn limit(&self) -> u64 {
        self.request.capture.as_ref().map_or(0, |c| c.size)
    }
    fn append(&mut self, data: &str) -> Result<()> {
        let bytes = STANDARD.decode(data)?;
        ensure!(
            !bytes.is_empty()
                && bytes.len() <= 192 << 10
                && self.file.metadata()?.len() + bytes.len() as u64 <= self.limit(),
            "Invalid chunk"
        );
        self.file.write_all(&bytes)?;
        Ok(())
    }
    fn finish(self) -> Result<Value> {
        ensure!(self.file.metadata()?.len() == self.limit(), "Incomplete");
        publish(&self.path.with_extension("req"), &self.request)?;
        let out = self.path.with_extension("out");
        let start = Instant::now();
        let timeout = if self.limit() == 0 { 3 } else { 35 };
        while start.elapsed().as_secs() < timeout {
            if out.is_file() {
                ensure!(out.metadata()?.len() <= FRAME as u64, "Invalid response");
                return Ok(serde_json::from_slice(&fs::read(out)?)?);
            }
            thread::sleep(Duration::from_millis(25));
        }
        anyhow::bail!("Timeout")
    }
}
fn handle(t: &mut Option<Transfer>, cmd: Command) -> Result<Value> {
    match cmd {
        Command::Hello { v: VERSION } if t.is_none() => {
            return Transfer::start(None, None)?.finish()
        }
        Command::Begin {
            v: VERSION,
            session,
            capture,
        } if t.is_none() => {
            capture.extension()?;
            *t = Some(Transfer::start(Some(session), Some(capture))?);
        }
        Command::Chunk { v: VERSION, data } => t.as_mut().context("No transfer")?.append(&data)?,
        Command::Finish { v: VERSION } => return t.take().context("No transfer")?.finish(),
        Command::Cancel { v: VERSION } => *t = None,
        _ => anyhow::bail!("Invalid protocol"),
    }
    Ok(json!({"ok":true,"v":VERSION}))
}
fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() == 2 && matches!(args[0].as_str(), "install" | "repair" | "remove") {
        return install::run(&args[0], &args[1]);
    }
    ensure!(install::authorized(&args), "Unauthorized extension");
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        while let Ok(cmd) = read(io::stdin().lock()) {
            if tx.send(cmd).is_err() {
                break;
            }
        }
    });
    let mut transfer = None;
    while let Ok(cmd) = rx.recv_timeout(Duration::from_secs(45)) {
        let res=handle(&mut transfer,cmd).unwrap_or_else(|_|{transfer=None;json!({"v":1,"ok":false,"error":"Open the desktop library, enable Browser capture and retry. Another transfer may be active."})});
        reply(res)?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrictions() {
        assert!(!install::authorized(&["chrome-extension://fake/".into()]));
        assert!(!install::authorized(&[
            "manifest.json".into(),
            "other".into()
        ]));
        assert!(read(u32::MAX.to_ne_bytes().as_slice()).is_err());
        assert!(read([8, 0, 0, 0, 12].as_slice()).is_err());
        assert!(serde_json::from_str::<Command>(r#"{"op":"hello","v":1,"path":"x"}"#).is_err());
        assert!(handle(&mut None, Command::Finish { v: 1 }).is_err());
        assert!(handle(&mut None, Command::Hello { v: 2 }).is_err());
    }
}
