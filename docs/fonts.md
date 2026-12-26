# Typography workspace

Import a file or directory and open **Fonts**. Expand a family, switch between grid and list, then try a preset or paste multiline text. Adjust size, leading, tracking and colors. The workspace remembers its settings locally. Favorites, ratings, tags and project collections use the existing assets.

Use Space for Quick Preview. Try another face, move variable axes or toggle layout features. The selected asset remains the target for organization. Search the character grid and click a glyph to copy it. Missing characters may use a fallback. Script and missing-character checks describe Unicode mappings. They cannot establish language completeness, shaping quality, variation sequences or glyph availability after contextual substitution.

Select two to six faces and choose **Compare**. Change the text and spacing together, then change each face independently. Switch between columns and stacked samples or expand the comparison.

## Discovery

Try these in search or build nested smart folder rules with the same fields.

- `type:font variable:true`
- `family:"Roboto" weight:>=700`
- `style:Italic ext:woff2`
- `mono:true script:Latin`
- `character:U+03A9`
- `manufacturer:Adobe rating:>=4`

Designer and manufacturer use embedded names. Weight describes the face default, even when its axis offers more choices. Classification uses available declarations. Open Fonts to populate older libraries before relying on these predicates. Unreadable and unindexed faces lack searchable details.

## Preview, activation and installation

Preview loads a private WebView face. **Activate in app** confirms before retaining a face across navigation (up to four). Deactivate it or close the library to release it. This provides session activation only inside the app. Other programs cannot use these private names.

For a trusted, live TTF or OTF, check local installation in the inspector. A visible name conflict blocks the installer action. OS privacy settings and aliases may hide matches. Check the destination and existing versions again in the native application. On confirmation the app hands the verified original to the registered viewer (Font Book on macOS, the Windows font viewer or a Linux desktop handler, depending on associations). Use its user-level option where available. A missing handler or denied permission can prevent installation. Verify the result there. No registry writes, elevated privileges, automatic removal or system-wide temporary registrations. WOFF and WOFF2 stay in preview. Review the license before use. Metadata and installation imply no permission to redistribute.

## Processing and recovery

Migration 009 creates empty indexed tables in the library transaction. Close and back up the whole library before upgrade. To roll back, restore that copy separately with the earlier application. Never decrement the schema number manually. Managed identity changes invalidate derived rows. Extraction version 1 records failures as negative versions. A stopped indexing pass can resume from committed rows. No scan runs on startup.

The reader caps input at 16 MiB and expansion at 32 MiB. It extracts selected SFNT tables, inflates WOFF with flate2 and reads bounded Brotli output for WOFF2. Transformed outlines are left to the WebView. Unsupported collections, excessive tables or malformed mappings may be rejected. Metadata parsing alone cannot validate every outline. The native shaping engine determines final rendering. The session pool admits two simultaneous loads and charges at least 256 KiB per registered face against 48 MiB of encoded data. WebView glyph caches and transient decoding buffers consume additional memory.

## Dependencies and fixtures

ttf-parser 0.25.1 provides low-level table access without an additional runtime dependency tree. unicode-script 0.5.9 classifies mapped characters. Both use their MIT option. The existing WebView handles layout and rasterization, avoiding a second shaping stack or rasterizer. Existing flate2 and brotli-decompressor provide decompression. Retain the bundled [notices](../src-tauri/PREVIEW-NOTICES.txt) including permissive MIT and BSD terms for compression, allocator and checksum dependencies. Commercial distribution requires preserving copyright, license and disclaimer text and respecting non-endorsement clauses.

Test-only files in tests/fonts come from google/fonts (ofl/roboto and ofl/robotomono) and adobe-fonts/source-serif (OTF/SourceSerif4-Regular.otf). Roboto and Source Serif are unchanged. Roboto Italic and Roboto Mono were repacked with fontTools as WOFF2 and WOFF. Keep the three SIL OFL 1.1 files with redistributed fixtures, respect reserved names and do not sell fonts alone. These files are excluded from the application bundle. Native automation disables installer launch.

## Release workloads

Run the regular desktop smoke for all four formats. For release profiling generate a new directory with `python scripts/font-fixtures.py /tmp/type-samples` using fontTools. Use the bench-ui release binary and scripts/measure.py as in [performance verification](phase-nine-one-performance.md). Set DAM_PREVIEW_CHECK=type-soak and DAM_NATIVE_TIMEOUT=750. Set DAM_TEST_SOURCE to the first subdirectory for 1,000 faces or the entire directory for 10,000. Use separate writable copies of the 100K and 500K photo fixtures respectively. Once closed, run the release fixtures example with the same library path, the actual imported font count (1000 or 10000) and font-profile. These synthetic small Latin faces exercise grouping and registration churn. Use the licensed fixtures separately for shaping and variable controls.

## Phase 10 measurements

The Linux WebKit release probe used separate writable copies of the photo libraries. The small trial overlapped fixture generation. The 10K run used 10,000 distinct fonts in addition to 500,000 photos. The [PR report](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/13) records platform checks, prior-version controls and remaining performance misses.

| Metric | 1K + 100K | 10K + 500K |
|---|---:|---:|
| Import seconds | 4.45 | 145.88 |
| Workspace ready ms | 829 | 735 |
| Family grouping DB p50 / p95 ms | 1.59 / 1.91 | 18.29 / 18.65 |
| Character lookup DB p50 / p95 ms | 4.01 / 4.16 | 44.23 / 48.23 |
| Scroll interval p50 / p95 ms | 33 / 71 | 15 / 35 |
| Preview p50 / p95 ms | 229 / 688 | 155 / 603 |
| Comparison p50 / p95 ms | 107 / 177 | 78 / 91 |
| Peak registrations / remaining | 5 / 0 | 6 / 0 |
| Post-close RSS / PSS MiB | 366.4 / 270.6 | 396.2 / 300.2 |
| Font tables and indexes bytes | 589824 | 5468160 |

These are synthetic specimens. Registration cleanup was complete, but memory remained above the pre-import idle readings of 303.7 and 303.3 MiB. Complex scripts and larger webfonts can cost more.
