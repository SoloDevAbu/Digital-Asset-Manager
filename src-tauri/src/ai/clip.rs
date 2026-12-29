// Load only the pinned OpenCLIP release. The offsets come from the known
// archive, never its executable Python serialization or user input.
use anyhow::{ensure, Result};
use candle_core::{DType, Device, Tensor};
use candle_transformers::models::clip::{ClipConfig, ClipModel};
use instant_clip_tokenizer::Tokenizer;
use std::{
    collections::HashMap,
    io::{BufReader, Read, Seek, SeekFrom},
    path::Path,
};

pub struct Encoder {
    model: ClipModel,
    tokenizer: Tokenizer,
}
impl Encoder {
    pub fn load(root: &Path) -> Result<Self> {
        let mut f = super::packages::verified(root, 0)?;
        let vocab = super::packages::verified(root, 1)?;
        let tokenizer =
            Tokenizer::with_vocabulary(BufReader::new(flate2::read::GzDecoder::new(vocab)), 49408)?;
        let mut values = HashMap::new();
        let layout: Vec<(String, u64, Vec<usize>)> =
            serde_json::from_str(include_str!("layout.json"))?;
        for (key, offset, shape) in layout {
            let mut v = vec![0f32; shape.iter().product()];
            f.seek(SeekFrom::Start(offset))?;
            f.read_exact(bytemuck::cast_slice_mut(&mut v))?;
            let t = Tensor::from_vec(v, shape, &Device::Cpu)?;
            let t = if key.ends_with("_projection.weight") {
                t.t()?.contiguous()?
            } else {
                t
            };
            values.insert(key, t);
        }
        let vars = candle_nn::VarBuilder::from_tensors(values, DType::F32, &Device::Cpu);
        Ok(Self {
            model: ClipModel::new(vars, &ClipConfig::vit_base_patch32())?,
            tokenizer,
        })
    }
    pub fn text(&self, s: &str) -> Result<Vec<f32>> {
        let mut words = vec![self.tokenizer.start_of_text()];
        self.tokenizer.encode(s, &mut words);
        words.truncate(76);
        words.push(self.tokenizer.end_of_text());
        let ids: Vec<_> = words.iter().map(|t| u32::from(t.to_u16())).collect();
        let input = Tensor::from_slice(&ids, (1, ids.len()), &Device::Cpu)?;
        unit(self.model.get_text_features(&input)?)
    }
    pub fn image(&self, pixels: &[u8]) -> Result<Vec<f32>> {
        const AREA: usize = 224 * 224;
        ensure!(pixels.len() == 3 * AREA, "Invalid image");
        let mut data = vec![0f32; 3 * AREA];
        for (i, p) in pixels.chunks_exact(3).enumerate() {
            for j in 0..3 {
                data[AREA * j + i] = (p[j] as f32 / 255.0 - [0.48145466, 0.4578275, 0.40821073][j])
                    / [0.26862954, 0.2613026, 0.2757771][j];
            }
        }
        let input = Tensor::from_vec(data, (1, 3, 224, 224), &Device::Cpu)?;
        unit(self.model.get_image_features(&input)?)
    }
}
fn unit(t: Tensor) -> Result<Vec<f32>> {
    let v = candle_transformers::models::clip::div_l2_norm(&t)?
        .flatten_all()?
        .to_vec1()?;
    ensure!(
        v.len() == 512 && v.iter().all(|x: &f32| x.is_finite()),
        "Invalid embedding"
    );
    Ok(v)
}
pub fn pixels(p: &Path) -> Result<Vec<u8>> {
    let sample = crate::media::render(p, 512)?;
    let mut img = image::load_from_memory(&sample)?
        .resize_to_fill(224, 224, image::imageops::FilterType::CatmullRom)
        .into_rgba8();
    for px in img.pixels_mut() {
        let a = px.0[3] as u16;
        for v in &mut px.0[..3] {
            *v = ((*v as u16 * a + 255 * (255 - a)) / 255) as u8
        }
    }
    Ok(image::DynamicImage::ImageRgba8(img).into_rgb8().into_raw())
}
#[cfg(test)]
#[test]
fn real_clip() -> Result<()> {
    let Some(root) = std::env::var_os("DAM_AI_FIXTURE") else {
        return Ok(());
    };
    let root = Path::new(&root);
    let start = std::time::Instant::now();
    super::search::register()?;
    let db = rusqlite::Connection::open_in_memory()?;
    let model = Encoder::load(root)?;
    println!("load {:?}", start.elapsed());
    let cases = [
        ("astronaut.png", "astronaut in a spacesuit"),
        ("coffee.png", "a cup of coffee"),
        ("chelsea.png", "a cat"),
        ("rocket.jpg", "a rocket on a launch pad"),
        ("horse.png", "a horse"),
        ("camera.png", "a man with a camera"),
    ];
    let text = cases
        .iter()
        .map(|(_, title)| model.text(title))
        .collect::<Result<Vec<_>>>()?;
    let mut scores = vec![];
    for (file, _) in cases {
        let pixels = pixels(&root.join("fixtures").join(file))?;
        let t = std::time::Instant::now();
        let v = model.image(&pixels)?;
        let row = text
            .iter()
            .map(|q| {
                db.query_row(
                    "SELECT 1-vec_distance_cosine(vec_int8(?),vec_int8(?))",
                    rusqlite::params![super::worker::compact(q), super::worker::compact(&v)],
                    |r| r.get::<_, f32>(0),
                )
                .unwrap()
            })
            .collect::<Vec<_>>();
        println!("{file} {:?} {row:?}", t.elapsed());
        scores.push(row);
    }
    let n = scores.len();
    let top = |j: usize, query: bool| {
        (0..n)
            .max_by(|&a, &b| {
                let score = |i: usize| if query { scores[i][j] } else { scores[j][i] };
                score(a).total_cmp(&score(b))
            })
            .unwrap()
    };
    for query in [true, false] {
        let correct = (0..n).filter(|&j| top(j, query) == j).count();
        println!("text-to-image={query} top one {correct}/{n}");
        ensure!(correct >= 4, "Relevance regression");
    }
    Ok(())
}
