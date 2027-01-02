//! WebKitGTK's GStreamer source cannot play custom URI schemes. Expose just
//! the already opened file, on loopback, only while this lease is alive.
use super::*;
use std::{
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    time::{Duration, Instant},
};

pub fn listen(source: &mut Source) -> Result<()> {
    let socket = TcpListener::bind(("127.0.0.1", 0))?;
    let addr = socket.local_addr()?;
    let mut file = File::open(&source.path)?;
    ensure!(file.metadata()?.len() == source.bytes, "Original changed");
    let url = format!("http://{addr}/{}", source.token);
    let route = format!("/{}", source.token);
    let size = source.bytes;
    let mime = source.mime;
    let stop = source.stop.clone();
    // One sequential writer. Abandon slow clients rather than accumulate
    // threads or buffers, and wake the blocked accept on preview close.
    std::thread::Builder::new()
        .name("media-range".into())
        .spawn(move || {
            while !stop.load(Relaxed) {
                let Ok((mut peer, _)) = socket.accept() else {
                    break;
                };
                if stop.load(Relaxed) {
                    break;
                }
                let _ = transfer(&mut peer, addr, &route, &mut file, size, mime, &stop);
            }
        })?;
    source.url = Some(url);
    source.address = Some(addr);
    Ok(())
}

// A socket timeout alone bounds a single read, not the full header. Check
// the lease and total deadline on every refill, including partial lines.
struct Headers<'a, R> {
    input: R,
    stop: &'a AtomicBool,
    deadline: Instant,
}
impl<R: Read> Read for Headers<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.stop.load(Relaxed) || Instant::now() >= self.deadline {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.input.read(buf)
    }
}

fn transfer(
    peer: &mut TcpStream,
    addr: SocketAddr,
    route: &str,
    file: &mut File,
    size: u64,
    mime: &str,
    stop: &AtomicBool,
) -> Result<()> {
    peer.set_read_timeout(Some(Duration::from_millis(500)))?;
    peer.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut reader = BufReader::new(Headers {
        input: (&mut *peer).take(16384),
        stop,
        deadline: Instant::now() + Duration::from_secs(2),
    });
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut req = line.split_whitespace();
    let method = req.next().context("Missing method")?;
    ensure!(
        matches!(method, "GET" | "HEAD") && req.next() == Some(route),
        "Denied"
    );
    let head = method == "HEAD";
    let mut host = false;
    let mut requested = None;

    loop {
        line.clear();
        ensure!(
            reader.read_line(&mut line)? > 0 && !stop.load(Relaxed),
            "Incomplete headers"
        );
        if line == "\r\n" {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("Host") {
                host = value.trim() == addr.to_string()
            }
            if key.eq_ignore_ascii_case("Range") {
                requested = Some(value.trim().to_owned())
            }
        }
    }
    ensure!(host, "Unexpected host");
    let (a, b) = if let Some(value) = requested {
        if let Some((a, b)) = span(&value, size) {
            write!(
                peer,
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {a}-{}/{size}\r\n",
                b - 1
            )?;
            (a, b)
        } else {
            write!(peer,"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
            return Ok(());
        }
    } else {
        write!(peer, "HTTP/1.1 200 OK\r\n")?;
        (0, size)
    };
    write!(peer,"Content-Length: {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; sandbox\r\nConnection: close\r\n\r\n",b-a)?;
    if head {
        return Ok(());
    }
    file.seek(SeekFrom::Start(a))?;
    let mut part = file.take(b - a);
    let mut buf = vec![0; 128 << 10];
    while !stop.load(Relaxed) {
        let n = part.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let mut remaining = &buf[..n];
        while !remaining.is_empty() && !stop.load(Relaxed) {
            let sent = peer.write(remaining)?;
            ensure!(sent != 0, "Media stream closed");
            remaining = &remaining[sent..];
        }
    }
    Ok(())
}

#[test]
fn header_deadline_and_revocation_apply_before_every_read() {
    let stop = AtomicBool::new(false);
    let mut headers = Headers {
        input: &b"request"[..],
        stop: &stop,
        deadline: Instant::now() + Duration::from_secs(2),
    };
    let mut buf = [0];
    headers.read_exact(&mut buf).unwrap();
    stop.store(true, Relaxed);
    assert!(headers.read(&mut buf).is_err());
    stop.store(false, Relaxed);
    headers.deadline = Instant::now();
    assert!(headers.read(&mut buf).is_err());
    assert_eq!(headers.input, b"equest");
}
