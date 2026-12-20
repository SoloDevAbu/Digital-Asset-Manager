use super::*;
use symphonia::core::{
    io::{MediaSource, MediaSourceStream},
    meta::{Limit, MetadataOptions, MetadataRevision, StandardTagKey as Tag},
    probe::Hint,
};
struct Budget(File, usize, Instant);
impl Read for Budget {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        if self.1 == 0 || self.2.elapsed().as_millis() > 1200 {
            return Err(std::io::Error::other("Probe limit"));
        }
        let limit = b.len().min(self.1);
        let n = self.0.read(&mut b[..limit])?;
        self.1 -= n;
        Ok(n)
    }
}
impl Seek for Budget {
    fn seek(&mut self, p: SeekFrom) -> std::io::Result<u64> {
        self.0.seek(p)
    }
}
impl MediaSource for Budget {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.0.metadata().ok()?.len())
    }
}
fn tags(m: &MetadataRevision, out: &mut Report) {
    if !m.visuals().is_empty() {
        out.put("Embedded artwork", "Present");
    }
    for t in m.tags().iter().take(256) {
        let key = match t.std_key {
            Some(Tag::TrackTitle) => "Title",
            Some(Tag::Artist) => "Artist",
            Some(Tag::Album) => "Album",
            Some(Tag::Genre) => "Genre",
            Some(Tag::TrackNumber) => "Track",
            Some(Tag::ReleaseDate | Tag::Date) => "Release date",
            _ => continue,
        };
        out.put(key, &t.value);
    }
}
pub(super) fn parse(mut file: File, len: u64, out: &mut Report) -> Result<()> {
    let mut header = [0; 10];
    file.read_exact(&mut header)?;
    if header.starts_with(b"ID3") {
        let size = header[6..]
            .iter()
            .fold(0usize, |n, &x| (n << 7) | usize::from(x));
        ensure!(
            header[6..].iter().all(|x| *x < 128) && size <= 2 << 20,
            "Oversized ID3 tag"
        );
    }
    file.rewind()?;
    let stream = MediaSourceStream::new(
        Box::new(Budget(file, 4 << 20, Instant::now())),
        Default::default(),
    );
    let mut p = symphonia::default::get_probe().format(
        &Hint::new(),
        stream,
        &Default::default(),
        &MetadataOptions {
            limit_metadata_bytes: Limit::Maximum(256 << 10),
            limit_visual_bytes: Limit::Maximum(2 << 20),
        },
    )?;
    if let Some(m) = p.metadata.get() {
        if let Some(rev) = m.current() {
            tags(rev, out);
        }
    }
    if let Some(m) = p.format.metadata().current() {
        tags(m, out);
    }
    if let Some(track) = p.format.default_track() {
        let info = &track.codec_params;
        if let Some(rate) = info.sample_rate {
            out.put("Sample rate", format!("{rate} Hz"));
        }
        if let Some(c) = info.channels {
            out.put("Audio channels", c.count());
        }
        if let Some(bits) = info.bits_per_sample {
            out.put("Bits per sample", bits);
        }
        if let (Some(tb), Some(n)) = (info.time_base, info.n_frames) {
            let t = tb.calc_time(n);
            out.duration(t.seconds as f64 + t.frac, len);
        }
    }
    Ok(())
}
