//! INT8 storage for the pinned ViT-B/32 checkpoint. Candle still computes
//! in FP32. Only one transformer layer is expanded at a time.
use super::layout;
use anyhow::{ensure, Context, Result};
use candle_core::{DType, Device, IndexOp, Tensor};
use candle_nn::{Conv2dConfig, VarBuilder};
use candle_transformers::models::clip::{text_model::ClipEncoder, ClipConfig, EncoderConfig};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
};

const GROUP: usize = 32;
const BYTES: usize = GROUP + 4;

// Matrix and convolution weights use a little-endian FP32 scale followed
// by 32 signed bytes. Biases, norms and the class vector stay in FP32.
fn quantize(values: &[f32], packed: &mut [u8]) {
    for (group, block) in values
        .chunks_exact(GROUP)
        .zip(packed.chunks_exact_mut(BYTES))
    {
        let scale = group.iter().map(|v| v.abs()).fold(0f32, f32::max) / 127.;
        block[..4].copy_from_slice(&scale.to_le_bytes());
        if scale == 0. {
            block[4..].fill(0);
        } else {
            for (x, q) in group.iter().zip(&mut block[4..]) {
                *q = (*x / scale).round() as i8 as u8;
            }
        }
    }
}

/// The caller must verify the original checkpoint before conversion and
/// verify the pinned output digest before publishing the staged file.
pub fn pack(mut input: File, mut output: impl Write, cancelled: impl Fn() -> bool) -> Result<()> {
    let mut data = vec![0f32; 64 * 1024];
    let mut encoded = vec![0u8; data.len() / GROUP * BYTES];
    for (_, offset, shape) in layout()? {
        input.seek(SeekFrom::Start(offset))?;
        let mut left = shape.iter().product::<usize>();
        while left > 0 {
            ensure!(!cancelled(), "Transfer stopped");
            let take = left.min(data.len());
            let chunk = &mut data[..take];
            input.read_exact(bytemuck::cast_slice_mut(chunk))?;
            if shape.len() == 1 {
                output.write_all(bytemuck::cast_slice(chunk))?;
            } else {
                ensure!(take.is_multiple_of(GROUP), "Invalid tensor shape");
                let packed = &mut encoded[..take / GROUP * BYTES];
                quantize(chunk, packed);
                output.write_all(packed)?;
            }
            left -= take;
        }
    }
    Ok(())
}

fn expand(packed: &[u8]) -> Vec<f32> {
    let mut values = vec![0f32; packed.len() / BYTES * GROUP];
    for (output, block) in values
        .chunks_exact_mut(GROUP)
        .zip(packed.chunks_exact(BYTES))
    {
        let scale = f32::from_le_bytes(block[..4].try_into().unwrap());
        for (x, q) in output.iter_mut().zip(&block[4..]) {
            *x = *q as i8 as f32 * scale;
        }
    }
    values
}

struct Weight {
    shape: Vec<usize>,
    bytes: Vec<u8>,
}
impl Weight {
    fn tensor(&self) -> Result<Tensor> {
        let values = if self.shape.len() == 1 {
            self.bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                .collect()
        } else {
            expand(&self.bytes)
        };
        Ok(Tensor::from_vec(values, self.shape.clone(), &Device::Cpu)?)
    }
}

pub(super) struct Model {
    weights: HashMap<String, Weight>,
}
impl Model {
    pub(super) fn load(mut f: File) -> Result<Self> {
        let mut weights = HashMap::new();
        for (name, _, shape) in layout()? {
            let n = shape.iter().product::<usize>();
            let mut bytes = vec![
                0u8;
                if shape.len() == 1 {
                    4 * n
                } else {
                    n / GROUP * BYTES
                }
            ];
            f.read_exact(&mut bytes)?;
            weights.insert(name, Weight { shape, bytes });
        }
        ensure!(
            f.stream_position()? == f.metadata()?.len(),
            "Invalid compact layout"
        );
        Ok(Self { weights })
    }

    fn vars(&self, prefix: &str, dest: &str) -> Result<VarBuilder<'static>> {
        let mut values = HashMap::new();
        for (name, weight) in &self.weights {
            if let Some(key) = name.strip_prefix(prefix) {
                values.insert(format!("{dest}{key}"), weight.tensor()?);
            }
        }
        Ok(VarBuilder::from_tensors(values, DType::F32, &Device::Cpu))
    }

    // Rebase each layer to index zero for Candle's single-layer encoder.
    // The checkpoint already stores both projections in matmul order.
    fn encode(
        &self,
        mut config: EncoderConfig,
        mut x: Tensor,
        mask: Option<&Tensor>,
    ) -> Result<Tensor> {
        let count = config.num_hidden_layers();
        let tower = match &mut config {
            EncoderConfig::Text(c) => {
                c.num_hidden_layers = 1;
                "text_model"
            }
            EncoderConfig::Vision(c) => {
                c.num_hidden_layers = 1;
                "vision_model"
            }
        };
        for layer in 0..count {
            let vars = self.vars(&format!("{tower}.encoder.layers.{layer}."), "layers.0.")?;
            x = ClipEncoder::new(vars, &config)?.forward(&x, mask)?;
        }
        Ok(x)
    }

    pub(super) fn text(&self, ids: &[u32]) -> Result<Tensor> {
        let config = ClipConfig::vit_base_patch32().text_config;
        let width = config.embed_dim;
        let n = ids.len();
        // Gather just this prompt's token rows. Expanding the entire table
        // would require another 97 MiB even for a one-word query.
        let table = &self.weights["text_model.embeddings.token_embedding.weight"].bytes;
        let stride = width / GROUP * BYTES;
        let mut tokens = Vec::with_capacity(n * width);
        for &id in ids {
            let offset = id as usize * stride;
            tokens.extend(expand(
                table
                    .get(offset..offset + stride)
                    .context("Invalid token")?,
            ));
        }
        let tokens = Tensor::from_vec(tokens, (1, n, width), &Device::Cpu)?;
        let positions = self.weights["text_model.embeddings.position_embedding.weight"]
            .tensor()?
            .narrow(0, 0, n)?;
        let mask: Vec<_> = (0..n * n)
            .map(|i| if i % n > i / n { f32::MIN } else { 0. })
            .collect();
        let mask = Tensor::from_vec(mask, (1, 1, n, n), &Device::Cpu)?;
        let x = self.encode(
            EncoderConfig::Text(config),
            tokens.broadcast_add(&positions)?,
            Some(&mask),
        )?;
        let norm =
            candle_nn::layer_norm(width, 1e-5, self.vars("text_model.final_layer_norm.", "")?)?;
        // Encoder::text always appends the end-of-text token after truncation.
        let pooled = x.apply(&norm)?.i((.., n - 1, ..))?;
        Ok(pooled.matmul(&self.weights["text_projection.weight"].tensor()?)?)
    }

    fn patches(&self, pixels: &Tensor) -> Result<Tensor> {
        let vars = self.vars("vision_model.embeddings.", "")?;
        let conv = candle_nn::conv2d_no_bias(
            3,
            768,
            32,
            Conv2dConfig {
                stride: 32,
                ..Default::default()
            },
            vars.pp("patch_embedding"),
        )?;
        let patches = pixels.apply(&conv)?.flatten_from(2)?.transpose(1, 2)?;
        let class = vars.get(768, "class_embedding")?.reshape((1, 1, 768))?;
        let positions = vars.get((50, 768), "position_embedding.weight")?;
        Ok(Tensor::cat(&[class, patches], 1)?.broadcast_add(&positions)?)
    }

    pub(super) fn image(&self, pixels: &Tensor) -> Result<Tensor> {
        let config = ClipConfig::vit_base_patch32().vision_config;
        let pre = candle_nn::layer_norm(768, 1e-5, self.vars("vision_model.pre_layrnorm.", "")?)?;
        let x = self.patches(pixels)?.apply(&pre)?;
        let x = self.encode(EncoderConfig::Vision(config), x, None)?;
        let post =
            candle_nn::layer_norm(768, 1e-5, self.vars("vision_model.post_layernorm.", "")?)?;
        let pooled = x.i((.., 0, ..))?.apply(&post)?;
        Ok(pooled.matmul(&self.weights["visual_projection.weight"].tensor()?)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_blocks_have_independent_scales() {
        let mut values = [0.; GROUP * 3];
        values[..4].copy_from_slice(&[-127., -0.5, 0.5, 127.]);
        values[2 * GROUP] = 0.125;
        let mut packed = [255; BYTES * 3];
        quantize(&values, &mut packed);
        assert_eq!(&packed[..4], &1f32.to_le_bytes());
        assert_eq!(&packed[4..8], &[129, 255, 1, 127]);
        assert_eq!(&packed[BYTES..2 * BYTES], &[0; BYTES]);
        let expanded = expand(&packed);
        assert_eq!(&expanded[..4], &[-127., -1., 1., 127.]);
        assert_eq!(expanded[2 * GROUP], 0.125);
    }

    #[test]
    fn conversion_stops_before_writing_partial_blocks() -> Result<()> {
        let mut output = Vec::new();
        assert!(pack(tempfile::tempfile()?, &mut output, || true).is_err());
        assert!(output.is_empty());
        assert!(pack(tempfile::tempfile()?, &mut output, || false).is_err());
        assert!(output.is_empty());
        Ok(())
    }
}
