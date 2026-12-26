# Edit images locally

Choose **Edit Image** on the selection toolbar, context menu or Quick Preview. Use **Original** and **Edited** or press B to compare. Drag to pan, wheel to zoom and select Fit to recenter. The live preview uses smaller pixels for speed. **Compression proof** processes the managed original at full resolution and shows the resulting byte estimate as an actual encoded size. Its displayed image still scales to fit.

1. **Crop** shows the oriented original. Drag the box or its corners, or enter coordinates in original pixels. Ratios include custom width divided by height. Choose Finish crop to return to the result.
2. **Resize** offers exact dimensions, fit, centered fill, percentage and longest or shortest edge. Exact mode can stretch when unlocked. Enable Prevent upscaling to cap size. Flip horizontally or vertically and rotate in degrees. Transparent corners apply to PNG and WebP. Set a matte for JPEG.
3. **Adjust** changes exposure, brightness, contrast, saturation, grayscale, sharpness and blur. Use the circular arrows to reset individual controls. Undo and redo use Ctrl or Command + Z and Shift + Ctrl or Command + Z outside fields. Parameter history holds 50 steps, combining consecutive changes on the same slider.
4. **Watermark** uses text shaped by the local WebView or a managed library image. Import a local logo first. For older libraries open Fonts to index font names. Pick a library face or the system sans serif, then set color, spacing, rotation, opacity, inset and a position. The nine anchors set horizontal and vertical percentages. Adjust those percentages for manual placement. Repeat uses the chosen anchor as the pattern origin. Font size, tracking, margin and gaps are output pixels. Logo width is relative to output width. A saved recipe references managed IDs. Deleting a referenced file can make the recipe unavailable. System fonts and fallback glyphs can vary by platform. Check licenses before use.
5. **Recipes** saves a named version for the source or a reusable library preset. Load a version, adjust and save again to duplicate it. Closing discards unsaved changes. The list shows up to 200 versions and presets. A derived asset can open its source to revisit the saved edit. The original remains unchanged.
6. **Output** controls format, metadata and the name template. The default is JPEG. Choose PNG or WebP to keep transparency. Export uses a native folder picker. Save as New Asset imports a separate managed copy, including digest, duplicate checks, thumbnails and queued indexing. Identical content is rejected. No source or existing export is overwritten.

## Batch

Select files and choose **Batch → Process images**. The sample is the first compatible selection. Load a preset or adjust it. Crop coordinates are absolute, so use fit or percentage for mixed sizes. Review the estimated space, choose numbering or skip, and confirm the destination. Estimates extrapolate one sample. Available space is checked per file. Patterns use the existing name, original, n, date, width, height and format variables in braces. Dimensions in names describe inputs. The output extension follows the selected encoder.

Pause, resume or cancel between processing stages. A running codec call may finish first. Browse minimizes processing while the selection snapshot stays fixed. Completed files remain and unpublished temporary files are discarded during normal cancellation. Retry failed items with the same selection or reselect after a catalog change. Processing stops at 1,000 reported errors. An interrupted external export has no persistent job queue. Rerun using Skip existing to keep completed names.

## Compatibility and privacy

| Container | Read | Write | Transparency | Size controls |
|---|---|---|---|---|
| JPEG | Static | Lossy, 8-bit | Flattened against matte | Quality ceiling, up to eight target attempts |
| PNG | Static | Lossless, 8-bit | Yes | Three effort ranges |
| WebP | Static | Lossless, 8-bit | Yes | Fixed lossless encoder |

Only static images are eligible. GIF, TIFF, APNG, animated WebP and detected multi-picture JPEG files are rejected. No frames are silently extracted. Encoded originals are limited to 128 MiB, decoded inputs to 128 MiB, edges to 32,768 pixels, and input, intermediate resize and output areas to 36 MP. Watermarks have an 8 MP limit. Some large or high-bit-depth files exceeding these budgets cannot be edited. Lossless describes the encoder after rendering to 8-bit sRGB. Valid RGB ICC profiles are transformed with moxcms. Unprofiled pixels are assumed sRGB. Invalid or unsupported profiles may fail. No source ICC is copied to transformed data.

The same metadata policy applies to each encoder. **Web** is the default and omits EXIF. **Keep selected EXIF without GPS** allows primary artist, copyright, description, make, model, date taken, lens model, exposure time, aperture, focal length and sensitivity. **Keep selected EXIF and GPS** additionally retains primary GPS fields. Free text can itself describe a location. Choose Web to avoid retaining such text. Every policy drops XMP, IPTC, EXIF thumbnails, maker notes, old orientation and library notes. Pixel content including visible text is unaffected by metadata removal.

A nonzero target is a ceiling in KiB. JPEG searches bounded quality settings. Lossless modes report oversize results without changing the image. A failed target does not publish a file. Encoded size is reported separately from the interactive approximation.

## Architecture and recovery

Migration 010 creates empty indexed recipe and lineage tables without opening image files. Before upgrading, close the library and back up its entire directory including SQLite sidecars. For rollback open a separate restored pre-upgrade copy with the preceding application. Never manually lower user_version. SQLite rollback protects a failed migration. Asset import uses the existing pending-file journal. Source and derivative links commit atomically with a successful new record.

Recipe version 1 fixes execution order independently of panel order. Orientation and sRGB normalization precede crop, resize, flips, rotation, tone, sharpness, blur, watermark, JPEG matte and encoding. Quarter turns use exact pixel transforms. Other angles use inverse bilinear sampling. Resize uses Lanczos3 with premultiplied alpha. Interactive rendering uses one cached source up to 1,600 pixels per edge and a 1,280-pixel output. Parameter changes invalidate older tickets. Checks occur between codec calls and inside long loops. The WebView releases private text faces and object URLs. The Rust worker checks source digests and performs processing locally. Text uses a 256 px WebView glyph mask scaled by the renderer.

The existing MIT/Apache-compatible image stack supplies JPEG, PNG and WebP codecs, filtering and color transforms. The existing EXIF reader also writes selected fields. This avoids an additional native build chain for mozjpeg or libwebp, a second resizer, or an extra PNG optimization pass. WebP lossy quality and exhaustive PNG optimization are unavailable. The sole additional direct crate, base64 0.23.1, was already locked and has no normal dependencies. Preserve its MIT notice in [bundled notices](../src-tauri/PREVIEW-NOTICES.txt) and existing license texts. These permissive licenses allow commercial distribution subject to their notice requirements. No fonts are distributed with the editor.

## Verification

Run the full [development gates](development.md). Focused checks include `pnpm test src/edit`, `pnpm test:rust edit::` and `pnpm test:e2e tests/editor.spec.ts` after building. Browser fixtures simulate the IPC image response. Native smoke imports a real JPEG, exercises slider changes, encodes a full PNG proof and verifies a derived import.

The ignored release test edit_benchmark uses deterministic 3840×2160 and 7680×4320 inputs, scales each to half width, times compression per format and checks dimensions. It also decodes, adjusts, resizes and encodes 100 and 1,000 inputs from 16 fixture photos with varied settings. For the separate native workload use a release bench-ui binary with scripts/measure.py, DAM_PREVIEW_CHECK=edit-soak and DAM_NATIVE_TIMEOUT=610. Set DAM_TEST_SOURCE to a directory of distinct fixture JPEGs named Process00000.jpg onward. Run once each for 100 and 1,000 on independent 100K photo library copies. Only this instrumented mode redirects exports into a disposable directory. Record edit-open, 120 slider events, proof and derived import, processing while scrolling and 15 seconds of post-close recovery. Separate app and WebView RSS/PSS from aggregate memory. Compare the original startup and grid workloads against the previous release using the same host.

### Render memory

Full-resolution exports and proofs consume the decoded RGBA buffer. A real crop releases the uncropped source before resizing. Interactive rendering borrows a cached source and keeps it unchanged. Batch progress sends the first and final counts and at most ten intermediate updates per second. The result summary retains the actual counts.

On Linux x64 Cloud, sampled release test process peaks fell from 139.0 to 105.9 MiB for 4K and from 557.2 to 430.5 MiB for 8K after eliminating the extra full-frame copy. Both trials resized to half width and checked all three codecs. These peaks include the resampler and tests, exclude the desktop WebView and are workload-specific. A regression test checks pixel and encoded byte equality between borrowed and owned input paths.
