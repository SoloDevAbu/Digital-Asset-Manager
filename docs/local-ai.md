# Local AI and visual intelligence

Open a library and choose **Settings → Local AI**. The scan icon beside Search also opens this workspace. Processing is off by default. Packages are shared on the device. Choices, CPU budget, category rules and pause state are specific to the device and library. The first upgrade from path-based preferences and a fresh registration both require renewed opt-in. Existing indexes remain in the catalog. Select installed packages, then **Enable AI**. Existing search, previews and editing work without either package.

For limited memory choose **Compact** and **Low CPU**. See the [Phase 14.1 measurements](phase-14-1-performance.md), [encoder formats](ai-encoder.md), [retrieval controls](ai-retrieval.md), [OCR profile](ai-ocr.md) and [4K control](ai-media-control.md).

## Using the results

- **Search** accepts a short visual description. Try “a cup of coffee on a table”. Turn on **Current scope & filters** to intersect results with the current folder, collection, smart folder, text and metadata filters. Try a low cosine threshold for text. The display starts at 40 and expands up to 1,000. Newer results can displace provisional matches.
- **Find Visually Similar** uses the stored vector and omits the source. **Hide near-duplicates** excludes direct Phase 9 fingerprint matches within seven bits and the existing color guard where fingerprints are available. Exact SHA-256 checks, duplicate review and color matching remain separate. No results trigger deletion or merging.
- **Suggestions** lists up to 100 pending category matches at a time. Choose a category and accept listed assets together, or edit, accept or reject individual suggestions. Acceptance adds a normal tag through the organization transaction and supports Undo. The inspector retains a record of the decision even after undoing the tag. Use regular tag rules in smart folders. Optional automatic tagging applies only the top fresh match above the chosen threshold and uses the same history. Scores measure relevance. They are uncalibrated and may reflect training bias. Never infer identity, ownership or rights from matches.
- **Inspector → Local AI** shows recognized text, mean OCR line confidence when available and a copy action. Reprocess a selected item to prioritize it during an active run. Use **ocr:"Sign up"** or **ocr:Invoice** in ordinary searches, including compound and saved rules. OCR stays separate from notes and authored metadata.
- Resume skips committed work. Cancel stops indexing and disables inference. Disabling preserves results. **Delete AI data** clears this library's vectors, decisions and recognized text. Accepted tags are ordinary user changes and stay. Remove packages separately while disabled. Removing a shared package affects every library on that device. SQLite can reuse freed pages. Logical deletion cannot erase backups or guarantee secure erasure.

## Packages and privacy

Only an explicit model download needs network access. The Rust downloader uses HTTPS, platform trust, fixed URLs, size bounds and SHA-256. A staged folder is published by rename only once all parts validate. Resume requests a byte range and restarts a part if a server ignores ranges. Pause can wait for an in-flight read. Discard partial downloads to start over. No analytics or inference service is involved. No weights are in Git or the installer.

For offline installation, download the files below on a trusted connected computer and use the local filenames shown. Copy the folder to the offline computer. Choose **Local folder** on the corresponding card and select that folder. Both installation methods use the [same pins](../src-tauri/src/ai/packages.rs).

| Package file | Download and installed bytes | SHA-256 |
|---|---:|---|
| [model.pt](https://github.com/mlfoundations/open_clip/releases/download/v0.2-weights/vit_b_32-quickgelu-laion400m_e32-46683a32.pt) | 605159845 | 46683a32721d5c68911153698992361285d20ca690bb4f317c11e45c03d798fa |
| [vocab.gz](https://raw.githubusercontent.com/mlfoundations/open_clip/v2.32.0/src/open_clip/bpe_simple_vocab_16e6.txt.gz) | 1356917 | 924691ac288e54409236115652ad4aa250f48203de50a9e4722a6ecd48d6804a |
| [eng.traineddata](https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata) | 4113088 | 7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2 |

**Compact** is the default for new installations. Online installs still download the 606,516,762 bytes above and convert the official checkpoint locally. Allow 800 MB of free staging space. Offline, choose **Local folder** with either the original files or an unpacked pair of `model.int8` (170,775,040 bytes, SHA-256 `50be28127306054f367d29cc10a5e5983c4acd76cf355c9f71044e0f9d50f229`) and `vocab.gz`. The installed pair occupies 172,131,957 bytes. English OCR remains independent.

Existing FP32 installs stay in place. Disable AI before changing packages. **Convert to Compact** verifies the old checkpoint and the new file before replacing it. Switching model formats affects every library using the package. Old vectors become ineligible and are replaced incrementally when indexing resumes. Review any automatic tag rules first. To revert, remove Compact and choose **Original · FP32** for the next install. A damaged package should be removed and installed again.

Allow an estimated 512 MiB of additional memory for Compact or 1 GiB for FP32, 256 MiB for typical OCR and extra headroom for documents, previews and the WebView. Leave at least 64 MiB free during indexing plus space for the index, WAL and text. Settings counts vector and recognized text payload bytes only.

## Runtime and redistribution

| Choice | Evidence and trade-off |
|---|---|
| OpenCLIP ViT-B/32 QuickGELU LAION-400M e32 | See the [maintainer's checkpoint permission](https://github.com/mlfoundations/open_clip/issues/177#issuecomment-1258605471) and [MIT license](https://github.com/mlfoundations/open_clip/blob/v2.32.0/LICENSE). The BPE file is from that repository and derives from [OpenAI CLIP](https://github.com/openai/CLIP/blob/main/LICENSE). Keep both notices. These permissions provide no clearance of training images or user assets. |
| Candle CPU | Apache 2.0 or MIT. Reads verified FP32 tensors at fixed offsets for this exact checkpoint without Python or pickle execution. The official FP32 download is large. Third-party INT8 ONNX conversions could not be independently validated here. ONNX Runtime would add native packaging per target. |
| Tesseract via tesseract-wasm | BSD-2-Clause wrapper, Apache 2.0 Tesseract, Comlink and [tessdata_fast 4.1.0 English](https://github.com/tesseract-ocr/tessdata_fast/blob/4.1.0/LICENSE), Leptonica permissive notice. The local WebAssembly worker avoids a separate system install. A future language requires a pinned package and separate index identity. |
| Exact cosine | Rust scans eligible signed INT8 BLOBs in SQLite. The MIT or Apache 2.0 sqlite-vec 0.1.9 extension serves as an independent test oracle. The benchmark-only USearch graph fell short on recall. |

Distribute [AI-NOTICES.txt](../src-tauri/AI-NOTICES.txt) with binaries, including copyright notices, license texts and attribution. It includes newly locked transitive packages across targets. Recheck licensing, performance, layout and digests before changing any model version.

## Storage, limits and recovery

Close the application and copy the entire library including sidecars before upgrading. Migration 012 creates empty tables and FTS5 transactionally without decoding files. Restore the closed backup into a different directory if needed. Older builds cannot open schema 12.

The 512-dimensional L2-normalized image and text embeddings use symmetric per-vector INT8 quantization. Cosine removes the common scale. Each vector needs 512 payload bytes. On broad searches, the first 8,192 indexed rows can produce provisional matches. One bounded top-K pass completes the ranking in the same SQLite snapshot. Other scopes use the catalog query compiler. The managed digest guards writes and changes invalidate results. Trash preserves derived data. Permanent removal cascades. Negative versions record failures. Recovery skips committed rows, including failures. Use reprocess or rebuild to retry. Rebuilding clears prior suggestion decisions, so review automatic rules first.

Only managed images marked ready by the thumbnail pipeline enter the image queue. Oversized or unsupported images marked “original only” remain available for ordinary browsing and export. PDFs marked “original only” still qualify for text extraction.

The vision encoder runs in a separate process with one or two CPU threads, released after 30 seconds idle or on disable or library change. It consumes a 224-pixel center crop from a validated 512-pixel inspector sample when available or a bounded render. The last text embedding can be reused while adjusting filters. Playback holds the queue between items and PDF pages. A pointer, key or scroll event briefly defers work, with additional spacing during imports or on constrained devices. Edge content, unusual layouts and small text can be missed. OCR uses a separate 2048-pixel render. PDF.js uses embedded text first and rasterizes pages lacking letters or numbers. Limits are 64 MiB and 100 pages per PDF and 1 MiB of text per item. Password-protected, malformed and oversized inputs can fail.

## Reproduction

Use fresh generated libraries and isolated application data. Keep test packages separate from personal models.

1. Set DAM_AI_FIXTURE to a private directory containing the three verified files. In its fixtures subfolder use astronaut.png, coffee.png, chelsea.png, camera.png, horse.png and rocket.jpg from [scikit-image 0.24.0](https://github.com/scikit-image/scikit-image/tree/v0.24.0/skimage/data). [Fixture credits](https://github.com/scikit-image/scikit-image/blob/v0.24.0/skimage/data/_fetchers.py) identify NASA and SpaceX public-domain imagery and CC0 work by Rachel Michetti, Stefan van der Walt, Lav Varshney and Andreas Preuss.
2. Run the real release test with RAYON_NUM_THREADS=2 and CANDLE_NUM_THREADS=2. English recognition and fixture-based UI controls use the production frontend.
3. The ignored vector_profile workload uses synthetic vectors in a fresh 500K library and measures storage and retrieval only.
4. With the bench-ui release build, set XDG_DATA_HOME to an isolated folder and place verified packages beneath com.solodevabu.digitalassetmanager/local-ai-v1/{vision,ocr}. The ai-soak mode checks disabled startup, pause and recovery, browsing during analysis, semantic queries and post-disable memory.

    cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager ai::clip::real_clip -- --nocapture
    pnpm exec playwright test tests/ai.spec.ts
    DAM_PREVIEW_CHECK=ai-soak DAM_TEST_SOURCE="$DAM_AI_FIXTURE/fixtures" python scripts/measure.py /path/to/fresh/library

### Release controls

With an isolated application data directory, run `DAM_AI_START=1 python scripts/measure.py /path/to/fresh/library` on a **bench-ui** binary. This seeds both package choices in its incognito WebView before the generated library reaches React. Verify “AI activation complete” in the log. Compare with a separate fresh copy without that variable. Repeat the [large media workload](preview.md) with the same switch and both verified packages present. Check committed OCR and vector counts to distinguish activation from actual work. No production build reads this switch. Keep copies and caches independent between runs.

Profile the CPU child with `python scripts/ai-profile.py /path/to/release/digital-asset-manager` and DAM_AI_FIXTURE set as above. The script requires Pillow and psutil. It times the first prompt including model verification, six warm labels and 18 requests with predecoded pixels. It measures child RSS and, where available, PSS, checks six-way classification and verifies exit after closing the pipe. Use the Rust fixture test for the production image preparation and compact vector retrieval path.

In the initial Linux release test, six of six photos and six of six descriptions were retrieved at rank one. Three clean English text samples had zero errors in 28 characters. The synthetic index added 5,865,472 / 58,658,816 / 293,306,368 bytes at 10K / 100K / 500K vectors on the generated fixture. Five exact top-80 searches at each size had medians of 50 / 331 / 1,611 ms on the shared Cloud runner. These figures exclude text encoding and UI work. Broad visual relevance, hard negative examples and noisy or handwritten text need separate evaluation. The 500K result is a latency limitation of exact ranking.

A separate Linux SQLite microbenchmark ran five synthetic 500K top-80 scans with the release sqlite-vec archive. A 512 MiB mapping reduced the median from 1,523 ms to 1,107 ms but raised peak process RSS from 10.9 MiB to 282.2 MiB, including mapped file pages. A 64 MiB mapping measured 1,222 ms and 74.8 MiB. The application keeps the existing 8 MiB SQLite page cache without requesting a larger mapping. At 100K the corresponding unmapped single-table files used 58,667,008 bytes for INT8 versus 410,619,904 bytes for expanded FP32 with the same samples. These controls omit catalog conditions and measure neither ANN performance nor model accuracy.


### Phase 14.1 verification

Use the same six public fixtures for both model representations. The compact folder also needs the fixtures directory for the CPU profile. Use an original FP32 fixture folder for the install and upgrade tests. The separate quality tool uses Pillow and DejaVu fonts. It generates 16 more labeled scenes in memory and performs real paired inference.

```bash
export DAM_AI_FIXTURE=/path/to/fp32
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager ai:: -- --nocapture --test-threads=1
python scripts/ai-quality.py /path/to/release/digital-asset-manager "$DAM_AI_FIXTURE" /path/to/compact
pnpm exec playwright test tests/ai.spec.ts tests/ocr.spec.ts --workers=1
```

Repeat the ai-soak command above with `ai-vision` and `ai-ocr` for independent runs. Each run needs a fresh library and both installed packages. The original helper delay is included in the first query. The three additional WebView samples use direct submits and wait through the frame following completion. The second repeats the first prompt. Vision-only mode waits 32 seconds after the fourth query, samples the next five seconds and checks another query after idle eviction. Native microsecond counters separate preprocessing and encoding from retrieval without printing prompts.

For one-time CI verification, include `[verify-local-ai]` in the opening body of a same-repository pull request. Each native runner checks a real text and image embedding before and after a verified package upgrade. Temporary weights stay outside the checkout and artifacts. Ordinary pushes, subsequent updates and pull requests without the marker skip the downloads.
