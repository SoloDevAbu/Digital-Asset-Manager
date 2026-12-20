use super::*;
use symphonia::core::{
    audio::SampleBuffer,
    formats::{SeekMode, SeekTo},
    io::MediaSourceStream,
    meta::{Limit, MetadataOptions, MetadataRevision},
    probe::Hint,
};

#[derive(Serialize, Clone)]
pub struct Analysis {
    rate: u32,
    channels: usize,
    peaks: Vec<u8>,
    title: String,
}

fn metadata(m: &MetadataRevision, analysis: &mut Analysis) -> Option<Vec<u8>> {
    analysis.title = m
        .tags()
        .iter()
        .filter(|t| {
            matches!(
                t.std_key,
                Some(
                    symphonia::core::meta::StandardTagKey::Artist
                        | symphonia::core::meta::StandardTagKey::TrackTitle
                )
            )
        })
        .take(2)
        .map(|t| t.value.to_string().chars().take(100).collect::<String>())
        .collect::<Vec<_>>()
        .join(" · ");
    let data = &m.visuals().first()?.data;
    if data.len() > 2 << 20 {
        return None;
    }
    let mut r = image::ImageReader::new(std::io::Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(16 << 20);
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    r.limits(limits);
    crate::media::encode(&r.decode().ok()?.thumbnail(400, 400)).ok()
}
pub(super) fn analyze(src: &Source, progress: tauri::ipc::Channel<Analysis>) -> Result<Vec<u8>> {
    let stream = MediaSourceStream::new(Box::new(File::open(&src.path)?), Default::default());
    let mut probe = symphonia::default::get_probe().format(
        &Hint::new(),
        stream,
        &Default::default(),
        &MetadataOptions {
            limit_metadata_bytes: Limit::Maximum(256 << 10),
            limit_visual_bytes: Limit::Maximum(2 << 20),
        },
    )?;
    let mut reader = probe.format;
    let track = reader.default_track().context("No audio")?;
    let id = track.id;
    let rate = track.codec_params.sample_rate.unwrap_or(0);
    let len = track.codec_params.n_frames.unwrap_or(0);
    let mut analysis = Analysis {
        rate,
        channels: track.codec_params.channels.map_or(0, |c| c.count()),
        peaks: vec![],
        title: String::new(),
    };
    let decoder = symphonia::default::get_codecs().make(&track.codec_params, &Default::default());
    let art = probe
        .metadata
        .get()
        .and_then(|m| m.current().and_then(|v| metadata(v, &mut analysis)))
        .or_else(|| {
            reader
                .metadata()
                .current()
                .and_then(|v| metadata(v, &mut analysis))
        })
        .unwrap_or_default();
    progress.send(analysis.clone())?;
    let Ok(mut decoder) = decoder else {
        return Ok(art);
    };
    if len == 0 || rate == 0 {
        return Ok(art);
    }
    // Long clips sample one packet per bucket. Short clips accumulate peaks
    // as the decoder advances. Keep only one packet's PCM at a time.
    let sparse = len > rate as u64 * 120;
    analysis.peaks.resize(192, 0);
    let mut bucket = 0;
    let mut last = std::time::Instant::now();
    for _ in 0..20_000 {
        src.live()?;
        if sparse {
            if bucket >= 192 {
                break;
            }
            let ts = len.saturating_mul(bucket) / 192;
            if reader
                .seek(SeekMode::Coarse, SeekTo::TimeStamp { ts, track_id: id })
                .is_err()
            {
                break;
            }
            decoder.reset();
        }
        let Ok(packet) = reader.next_packet() else {
            break;
        };
        if packet.track_id() != id {
            continue;
        }
        let Ok(audio) = decoder.decode(&packet) else {
            break;
        };
        let channels = audio.spec().channels.count();
        if channels == 0 || audio.capacity().saturating_mul(channels) > 1 << 20 {
            break;
        }
        let mut samples = SampleBuffer::<f32>::new(audio.capacity() as u64, *audio.spec());
        samples.copy_interleaved_ref(audio);
        for (i, s) in samples.samples().chunks(channels).enumerate() {
            let idx = if sparse {
                bucket
            } else {
                packet.ts.saturating_add(i as u64).saturating_mul(192) / len
            };
            let peak = &mut analysis.peaks[idx.min(191) as usize];
            for sample in s {
                *peak = (*peak).max((sample.abs() * 255.) as u8)
            }
        }
        bucket += 1;
        if last.elapsed().as_millis() >= 150 {
            progress.send(analysis.clone())?;
            last = std::time::Instant::now()
        }
    }
    progress.send(analysis)?;
    Ok(art)
}
