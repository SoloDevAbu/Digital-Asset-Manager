# Offline preview

## Inspecting assets

Select an asset in Grid, Masonry, List or Gallery and press Space. Double-click a tile or the Gallery image to open the same expanded viewer. Left and Right move through the current query. The optional filmstrip follows the preview cursor. Escape exits full screen first, then closes the viewer. Space closes a still or toggles playback. Text, range and select controls retain their keyboard behavior. The grid stays mounted. Edits that change result membership can still invalidate a selection under the normal catalog rules.

The top bar shows the filename, format, file size and known dimensions. Rate, favorite or tag the active asset by ID. Click the same star to clear the rating. Use the arrow and folder buttons to open or reveal the managed copy. An external application can change that copy. Avoid editing managed files outside the app.

### Images and comparison

- Zoom with the wheel or trackpad. Shift-wheel pans horizontally. Drag to pan. Double-click to alternate fit and actual size. Ctrl/Command with plus or minus zooms, 0 fits and 1 selects 100%. R rotates clockwise. The bottom toolbar also provides fit width, reverse rotation, both flips and Reset.
- Choose Checker, Light, Dark or Custom in Preview settings. Opaque JPEGs use a plain surround instead of the checker pattern. Transforms and PDF passwords never go into the catalog. Display preferences stay on this device.
- Select two images and press C or choose **Compare images** in the context menu. Select A or B to target replacement, rating or tagging. Use the arrows or filmstrip to replace that side. Swap, switch between Across, Stacked and Slider, or drag the divider. Linked view uses a zoom factor relative to each image's own fit and pan offsets relative to the pane. Actual size uses a common pixel scale. Unlink for independent views.
- GIF and animated WebP have pause, restart, speed and frame controls. Reduced motion starts paused. Only the active side animates. Very long or large sequences can fall back to a still.

### Media and documents

Playback is local. Native WebView codec availability depends on OS, system libraries, tracks, bit depth and hardware. Container recognition does not guarantee playback. M toggles mute. Space toggles playback. Use the timeline, skip buttons, volume, playback speed, repeat and full screen. Left and Right inside the transport seek five seconds. The small video increment advances by approximately 33 ms. There is no portable frame-accurate stepping API. Video shows the native first frame when available. The codec label is a header hint. Audio peaks and artwork depend on separate analysis support.

PDF controls include single or continuous view, page field with Enter, thumbnails, width or page fit, zoom, hand tool, rotation and Find. Disable the hand tool to select and copy text. Press Enter again to find the next matching page. Search uses extracted text in document order. Scanned pages, split text runs and unusual font mappings can limit matches and highlighting. Passwords are passed to the current worker only. Annotations, form actions, external links, XFA, document scripting and editing are not enabled. Unsupported formats keep file information and external-open controls.

## Data flow and safety

1. [Grid](../src/assets/Grid.tsx) lazy-loads [Quick](../src/preview/Quick.tsx). The viewer uses the existing page LRU, selection spans, organization writes, managed-file actions and thumbnail scheduler. Up to nine filmstrip buttons mount. With the strip off, only adjacent thumbnails get low-priority requests. Preview navigation leaves the original selection and order untouched. On return, the grid requests any evicted pages. No schema migration, new background service or duplicate catalog is required.
2. [Rust](../src-tauri/src/preview/mod.rs) accepts an asset ID and library session. It resolves the managed digest and extension, rejects links and checks file headers. No renderer-supplied path is accepted. A random 128-bit token authorizes one original. Up to six temporary leases accommodate switching. Close, navigation, hiding or switching libraries retires access. Treat the library directory as private and locally trusted. In-place concurrent filesystem replacement is unsupported.
3. The read-only dam protocol has a twelve-request admission limit. Images use validated tiers. Documents read explicit chunks up to 1 MiB. Windows and macOS use media byte ranges up to 2 MiB per response. WebKitGTK rejects custom media schemes, so [Linux playback](../src-tauri/src/preview/stream.rs) uses an ephemeral loopback socket bound to 127.0.0.1 for the active file. It accepts GET or HEAD for one unguessable path and the exact local Host. Bytes come from the open handle in blocks of 128 KiB. Closing wakes the listener and cancels streaming. No data leaves the machine. Browser caches and GStreamer can write temporary buffers during playback.
4. [Raster work](../src-tauri/src/preview/raster.rs) is serialized outside the SQLite lock. A stale lease stops at the next cancellation boundary, including JPEG refills, PNG rows and animation frames. Some library calls must finish before dropping an abandoned result. JPEGs can use scaled IDCT and non-interlaced PNGs use sampled scanlines. These paths cap input at 160 and 200 MP respectively, 32,768 per axis and 128 MiB encoded. Progressive JPEG over 16 MP is excluded from the scaled path. Ordinary full decodes keep the 25 MP and 96 MiB bounds. An image can be importable yet exceed preview limits. This implementation uses reduced representations for oversized originals. It does not provide arbitrary full-resolution region access at deep zoom.
5. The original JPEG or PNG reaches the native image decoder only within size limits. Profiles and orientation there depend on the WebView. Rust applies EXIF orientation to derivatives. Resized files do not guarantee an ICC-managed proof. AVIF and HEIC use WebView decoding after a 12 MiB file cap and checks of declared image sizes. SVG only reaches the WebView as pixels from the restricted resvg path. It excludes scripts, external images, foreign objects and complex constructs. Text and some SVG features can be omitted.
6. [Frames](../src/preview/resources.ts) deduplicates requests by asset, file length, modification timestamp and size tier. It aborts the last abandoned fetch. The encoded LRU uses one quarter of the selected 32, 64 or 128 MiB budget, charging at least 64 KiB per entry. It clears on hide or after 12 seconds closed. Existing disk thumbnails are the persistent cache. No full-size preview is written to disk by the app. Revoking object URLs, unmounting media and terminating document workers release resources independently. The image budget governs tier selection and cache retention, not process RSS. The maximum edge ranges from 1,536 to 4,096 with smaller limits in comparison. Animation packets cap at 240 frames, 32 MiB decoded frame pixels and 12 MiB encoded before first-frame fallback. OS and WebView allocations can outlive a view. Lower the budget on memory-constrained systems.
7. [Audio](../src-tauri/src/preview/sound.rs) uses one analysis worker, 192 peak buckets, bounded metadata and packet checks. Long tracks sample packets by seeking instead of decoding an entire track. This is a visual estimate. Raw AAC analysis and some containers lack peaks even when playback works. A small extracted cover is resized before transfer. The player unregisters media sources on unmount.
8. [PDF.js](../src/preview/Document.tsx) is a lazy chunk with a local worker. The Vite plugin stages CMaps, fonts, profiles and decoder resources locally, excluding QuickJS. A file cap of 128 MiB limits the worker's addressable range. The renderer limits canvases to 4.5 MP and 4,096 per axis. A fixed slot based on the first page bounds continuous layout, with aspect-preserving fits on mixed-size pages. Only visible slots plus a small margin mount. Render tasks and text streams cancel, canvases reset and page data is cleaned up on unmount. The worker and range reader stop on exit. The built-in search never runs OCR.

## Verification and reproduction

Use the commands in [README](../README.md). Tests use generated assets from [tests/samples](../tests/samples). Regenerate in a new directory with Python 3, Pillow with AVIF, pillow-heif, ReportLab and a development FFmpeg CLI with x264 and VP8 support. None of these generators ship. The password on the generated test PDF is `sample`.

```sh
python scripts/preview-fixtures.py ../Clips
python scripts/preview-fixtures.py ../Large --large
pnpm test:native
node scripts/media.mjs
pnpm build
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui --bin digital-asset-manager --example fixtures
src-tauri/target/release/examples/fixtures ../PreviewTest 1000 photos
DAM_PREVIEW_CHECK=large DAM_TEST_SOURCE="$PWD/../Large" python scripts/measure.py ../PreviewTest
```

Use a fresh generated library for each trial. On Linux choose a DAM_NATIVE_RUNNER that launches its argument in Xvfb with D-Bus and a sufficient timeout. WebKitGTK needs a writable media temp directory, typically /var/tmp. The default Cloud smoke wrapper has a short timeout. Use at least 240 seconds for release profiles. The sampler uses psutil. It sums RSS and PSS, CPU deltas and disk counters for the app, WebKit and media helper processes every 200 ms. RSS may double-count shared pages. CPU is per core. Xvfb and PRoot use additional resources. Frame callbacks on a virtual display do not measure physical display or GPU throughput.

| DAM_PREVIEW_CHECK | DAM_TEST_SOURCE | Workload |
| --- | --- | --- |
| matrix | Absolute path to tests/samples | Native rendering, animation, comparison, PDF, fallback, codec and seeking checks |
| capture | Same | Adds screenshot markers, 35 cycles, zoom and pan series and recovery |
| large | Generated Large directory | 4K, 8K, 16K, transparent PNG, two-image comparison, 520 pages, one-hour audio excerpt, 1080p and 4K seeking |
| rapid | Directory of at least 1,000 distinct generated JPEG files with unique names | 1,000 consecutive positions and return to the original selection |
| import | Directory of 10,000 generated JPEG files | Preview navigation during import, with overlap count |

Use [the probe](../scripts/preview-check.js) to distinguish shell, mounted thumbnail, tier completion, frame intervals, seek progress and resource removal. The reported RGBA figure is a single-surface estimate from displayed dimensions. Encoded bytes are measured per response. GPU memory, decoder internals and total operating-system cache occupancy are not exposed. CI records actual playback results in job notices, reports/media.log and the preview artifact. Its filename lists extra image probes, formats that played and formats that also sought successfully. The native harness is compiled only into separate verification builds. Never distribute those builds.

## Dependency decisions and redistribution

- Keep image and resvg with existing feature limits. Direct png and getrandom already existed transitively. jpeg-decoder enables reduced IDCT without Rayon. No separate fast_image_resize or OpenSeadragon stack is required for the bounded tiers. A tiled deep-zoom backend could replace the tier source later.
- Native HTML media uses installed codecs. No FFmpeg binary, proprietary codec pack or paid service is bundled. Patents, OS runtime rights and local codec availability remain distributor considerations. Test files are generated patterns, tones and geometric artwork.
- Symphonia 0.5.5 uses only PCM, WAV, MP3, FLAC, Ogg, Vorbis and ISO MP4 features. The unmodified crates are MPL-2.0. Preserve the license and source availability notices, keep corresponding source available, and publish changes to covered files under the MPL. This file-level license permits commercial redistribution in a larger work. No AAC decoder was selected. Additional Rust licenses include MIT, Apache-2.0 alternatives and the encoding_rs BSD terms.
- PDF.js 5.7.284 is Apache-2.0. Preserve license, copyright, applicable notices and change notices. Local CMaps, Foxit fonts, Liberation fonts, ICC profile and WebAssembly decoder components have separate terms reproduced in the notices. Keep their attribution, redistribution and font conditions. The optional Node canvas dependency is MIT and excluded from the browser build. No PDF viewer server is required.
- Ship [preview notices](../src-tauri/PREVIEW-NOTICES.txt) and [import notices](../src-tauri/IMPORT-NOTICES.txt) alongside the application. Recheck the lockfiles and upstream licenses on every upgrade. Check patent and distribution rights for each planned market and platform.
