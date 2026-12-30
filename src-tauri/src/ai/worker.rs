// A separate CPU process bounds Rayon parallelism and lets the OS reclaim
// model weights, workspaces and thread stacks even after allocator high water.
use super::clip::Encoder;
use anyhow::{ensure, Context, Result};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub fn serve() -> Result<()> {
    let root = std::env::var_os("DAM_ENCODER_ROOT").context("Missing model")?;
    let encoder = Encoder::load(Path::new(&root))?;
    let (mut input, mut output) = (std::io::stdin().lock(), std::io::stdout().lock());
    let mut length = [0; 4];
    while input.read_exact(&mut length).is_ok() {
        let n = u32::from_le_bytes(length) as usize;
        ensure!(
            (1..=2048).contains(&n) || n == 224 * 224 * 3,
            "Invalid length"
        );
        let mut bytes = vec![0; n];
        input.read_exact(&mut bytes)?;
        let v = if n <= 2048 {
            encoder.text(std::str::from_utf8(&bytes)?)?
        } else {
            encoder.image(&bytes)?
        };
        output.write_all(bytemuck::cast_slice(&v))?;
        output.flush()?;
    }
    Ok(())
}

struct Process {
    child: Arc<Mutex<Child>>,
    input: ChildStdin,
    output: ChildStdout,
    _lifetime: std::sync::mpsc::Sender<()>,
    query: Option<(Vec<u8>, Vec<f32>)>,
    used: Instant,
    labels: Vec<(String, Vec<f32>)>,
}
impl Drop for Process {
    fn drop(&mut self) {
        let mut child = self.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}
impl Process {
    fn request(&mut self, data: &[u8]) -> Result<Vec<f32>> {
        let text = data.len() <= 2048;
        if let Some((_, cached)) = self.query.as_ref().filter(|(key, _)| key == data) {
            self.used = Instant::now();
            return Ok(cached.clone());
        }
        let w = &mut self.input;
        w.write_all(&(data.len() as u32).to_le_bytes())?;
        w.write_all(data)?;
        w.flush()?;
        let mut out = vec![0f32; 512];
        self.output
            .read_exact(bytemuck::cast_slice_mut(&mut out))
            .context("Could not run encoder. Check memory or reinstall the model.")?;
        self.used = Instant::now();
        if text {
            self.query = Some((data.to_vec(), out.clone()));
        }
        Ok(out)
    }
}
#[derive(Default)]
pub struct Pool {
    slot: Arc<Mutex<Option<Process>>>,
    interrupt: Mutex<std::sync::Weak<Mutex<Child>>>,
}
pub type Scores = Vec<(String, f32)>;
pub fn compact(v: &[f32]) -> Vec<u8> {
    let peak = v.iter().map(|x| x.abs()).fold(0., f32::max);
    v.iter()
        .map(|x| (127. * x / peak).round() as i8 as u8)
        .collect()
}
impl Pool {
    pub fn release(&self) {
        // Invalidate the epoch before calling. Do not wait behind a cold
        // model load or blocked pipe while holding the catalog lock.
        let target = self.interrupt.lock().unwrap().upgrade();
        if let Some(child) = target {
            let _ = child.lock().unwrap().kill();
        }
        self.slot.lock().unwrap().take();
    }
    pub fn infer(
        &self,
        root: &Path,
        balanced: bool,
        bytes: &[u8],
        labels: &[String],
        valid: impl Fn() -> bool,
    ) -> Result<(Vec<u8>, Scores)> {
        let mut guard = self.slot.lock().unwrap();
        ensure!(valid(), "Cancelled");
        if guard.is_none() {
            let threads = if balanced { "2" } else { "1" };
            let mut cmd = Command::new(std::env::current_exe()?);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let mut target = self.interrupt.lock().unwrap();
            ensure!(valid(), "Cancelled");
            let mut child = cmd
                .arg("--dam-encoder")
                .env("DAM_ENCODER_ROOT", root)
                .env("RAYON_NUM_THREADS", threads)
                .env("CANDLE_NUM_THREADS", threads)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
            let input = child.stdin.take().unwrap();
            let output = child.stdout.take().unwrap();
            let child = Arc::new(Mutex::new(child));
            *target = Arc::downgrade(&child);
            let (_lifetime, closed) = std::sync::mpsc::channel();
            *guard = Some(Process {
                input,
                output,
                query: None,
                _lifetime,
                child,
                used: Instant::now(),
                labels: vec![],
            });
            let weak = Arc::downgrade(&self.slot);
            std::thread::spawn(move || {
                let idle = Duration::from_secs(30);
                let mut delay = idle;
                loop {
                    if !matches!(
                        closed.recv_timeout(delay),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                    ) {
                        break;
                    }
                    let Some(pool) = weak.upgrade() else { break };
                    let mut slot = pool.lock().unwrap();
                    if closed
                        .try_recv()
                        .is_err_and(|e| e == std::sync::mpsc::TryRecvError::Disconnected)
                    {
                        break;
                    }
                    let Some(p) = slot.as_ref() else { break };
                    delay = idle.saturating_sub(p.used.elapsed());
                    if delay.is_zero() {
                        slot.take();
                        break;
                    }
                }
            });
        }
        let p = guard.as_mut().unwrap();
        let outcome = (|| {
            let v = p.request(bytes)?;
            let mut scores = vec![];
            if !labels.is_empty() {
                if p.labels.iter().map(|x| &x.0).ne(labels) {
                    let mut next = vec![];
                    for label in labels {
                        ensure!(valid(), "Cancelled");
                        next.push((
                            label.clone(),
                            p.request(format!("a picture of {label}").as_bytes())?,
                        ));
                    }
                    p.labels = next;
                }
                for (label, q) in &p.labels {
                    scores.push((
                        label.clone(),
                        v.iter().zip(q).map(|(x, y)| x * y).sum::<f32>(),
                    ));
                }
                scores.sort_by(|a, b| b.1.total_cmp(&a.1));
                scores.truncate(3);
            }
            Ok((compact(&v), scores))
        })();
        if outcome.is_err() {
            guard.take();
        }
        outcome
    }
}
