# Compact CPU vision encoder

The [Local AI](local-ai.md) vision package supports two representations of the same OpenCLIP ViT-B/32 QuickGELU LAION-400M e32 checkpoint. The compact package uses **172,131,957 bytes** including the unchanged vocabulary, down from 606,516,762. Existing FP32 installations still use the original Candle model. Conversion trades additional CPU work on each request for a smaller installation, less memory during inference and a smaller file to verify on cold starts.

## Storage and verification

- For an online install the source is still the 605,159,845-byte upstream FP32 file plus the 1,356,917-byte vocabulary. Compact installation from this source temporarily needs both weight files. For a smaller offline transfer, copy the verified `model.int8` and `vocab.gz` from a compact installation, along with [AI-NOTICES.txt](../src-tauri/AI-NOTICES.txt).
- The [package manager](../src-tauri/src/ai/packages.rs) checks the original SHA-256 before conversion. The [converter](../src-tauri/src/ai/clip/compact.rs) reads only fixed offsets in the compiled [layout](../src-tauri/src/ai/layout.json). No Python, checkpoint instructions, downloaded conversion code, tensor names or sizes from the archive are interpreted. The largest conversion buffers are 256 KiB for input and 72 KiB for output.
- The output concatenates tensors in layout order. One-dimensional tensors retain their little-endian FP32 bytes. All other tensors use groups of 32 consecutive weights. Each group stores a little-endian FP32 scale equal to the largest absolute value divided by 127, followed by 32 signed bytes. Divide each value by the scale and round ties away from zero. A zero group uses zero scale and zero bytes.
- The result must be exactly 170,775,040 bytes with SHA-256 `50be28127306054f367d29cc10a5e5983c4acd76cf355c9f71044e0f9d50f229`. The application checks this pin before publishing and again at encoder load. This is a project-specific representation. A generic INT8 or GGUF file is incompatible.
- Vision version 1 identifies FP32 and version 2 identifies this conversion. The shared vocabulary, 224-pixel input and 512-dimensional outputs stay the same. Small numerical changes can alter scores near thresholds. Re-index after switching representation. The separate per-vector INT8 encoding in SQLite stays unchanged.

The CPU child holds compressed weights and reconstructs only the token rows needed by a prompt. Each pass through the 12 transformer layers builds and drops one single-layer Candle encoder at a time. One vision layer has 7,087,872 FP32 parameters, about 27 MiB. This keeps matrix operations in Candle's existing FP32 implementation. Weight expansion takes time and increases memory traffic. A smaller installed model does not guarantee faster sustained indexing.

## Candidate measurements

An isolated encoder prototype used Rust 1.96.0 with release optimization, Candle 0.11.1, two Candle and Rayon threads, and Linux x86-64 on a shared AMD EPYC 9V74 host. For each candidate a fresh process encoded a warm-up prompt, the six prompts prefixed with “a picture of ” and six predecoded RGB crops from [the profile](../scripts/ai-profile.py). Peak resident memory is the child process's Linux VmHWM. The last column is the lowest cosine against the corresponding FP32 unit vector across those 12 outputs, before SQLite quantization.

| Weight representation | Weight bytes | Peak MiB | Lowest cosine |
| --- | ---: | ---: | ---: |
| Original FP32 | 605,159,845 | 599.5 | 1.000000 |
| INT8, 16 per group | 189,659,136 | 231.1 | 0.999915 |
| INT8, 32 per group | 170,775,040 | 213.8 | 0.999898 |
| INT8, 64 per group | 161,332,992 | 204.6 | 0.999881 |

All four retrieved the correct first result for six of six prompts and six of six images. Groups of 32 saved 18.9 MB over groups of 16 with a small change in alignment. Moving to 64 saved another 9.4 MB and reduced alignment further. The sample checks compatibility on a few easy cases. It cannot establish accuracy for arbitrary images, captions or tags.

A separate prototype run with 18 image requests measured 2.80 s versus 1.53 s to first prompt, 124 ms versus 165 ms per warm prompt and 772 ms versus 1,017 ms median per image for FP32 and compact respectively. Concurrent workloads caused large timing variation. Use the packaged child and identical fixture directories for comparisons on the target device. Each directory should contain one weight file, the vocabulary and the same six images under `fixtures/`. Follow [fixture preparation and release checks](local-ai.md#reproduction).

```bash
DAM_AI_FIXTURE=/path/to/fp32 python scripts/ai-profile.py /path/to/release/digital-asset-manager
DAM_AI_FIXTURE=/path/to/compact python scripts/ai-profile.py /path/to/release/digital-asset-manager
```

## Other options and licensing

- **FP16** needs 302,554,624 bytes for 151,277,312 parameters before vocabulary or metadata. Even with native half-precision operations this exceeds the 200 MB installation goal. Lossless disk compression alone would still expand into the original full model at load.
- **Q8_0 and Q4_0** with half-precision scales would need about 161 MB and 86 MB respectively if one-dimensional tensors stayed FP32. They require a different conversion and kernel path. Q4 also has fewer representable levels per block. These are size estimates only. Neither kernel was benchmarked.
- **MobileCLIP-S0** is smaller, but Apple's [model terms](https://github.com/apple/ml-mobileclip/blob/main/LICENSE_MODELS) restrict the weights and derivatives to noncommercial research and exclude product development. The repository's MIT code license is separate.
- **TinyCLIP ViT-39M/16 Text-19M** has [MIT-licensed code](https://github.com/microsoft/Cream/blob/main/TinyCLIP/LICENSE) and a [different architecture](https://github.com/microsoft/Cream/blob/main/TinyCLIP/src/open_clip/model_configs/TinyCLIP-ViT-39M-16-Text-19M.json). Its 16-pixel patches produce 196 image patches instead of 49 at this input size. Fewer parameters alone cannot predict latency. Separate checkpoint permissions, weight validation and a retrieval comparison remain unverified.
- **OpenCLIP** retains the [maintainer's checkpoint permission](https://github.com/mlfoundations/open_clip/issues/177#issuecomment-1258605471), the [MIT license](https://github.com/mlfoundations/open_clip/blob/v2.32.0/LICENSE) and original tokenizer notices. Candle is MIT or Apache-2.0. Conversion adds no runtime dependency. Keep the notices with redistributed packages. Model licensing cannot clear rights to training images or user assets.
