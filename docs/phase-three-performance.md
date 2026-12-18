# Phase 3 release measurements

Keep the [Phase 1 workload](performance.md) and [Phase 2 import runs](phase-two-performance.md). CI checks correctness, bounded viewport size, offline behavior, native interaction, packaging and artifact downloads. Timing is reported separately because host contention, graphics acceleration and display timing vary.

## Background import investigation

The Phase 3 indexes increased the number of dirty pages per insert. On Linux a 1,024-row SQLite 3.53.1 probe with 32 rows per transaction and the schema 3 indexes made 17,451 `pwrite64` calls. Using `temp_store=MEMORY` reduced that to 2,151 calls. The probe counts syscalls separately from the app's disk byte measurements. PRoot makes frequent syscalls particularly expensive.

The import writer now keeps statement rollback scratch space in memory. It still commits the pending file list and then the indexed catalog changes in separate on-disk WAL transactions. Batches remain limited to 32. This setting is local to the import connection so a large interactive sort cannot consume unbounded RAM through this change. A fault-injection test aborts the index transaction after the asset, FTS row and ranks were written, checks rollback and reopens the catalog to recover the published file.

The browser now releases the shared thumbnail URL on the last unmount, with a native base64 path for small images on supported WebViews. It keeps the existing encoded cache budget. The virtualizer reuses its mounted margin between scroll updates. The mixed-mode benchmark counts every interval over 25 ms separately for each view. Compare warmed modes separately from a cold Grid scroll.

The same 10,000 distinct JPEG files were imported into fresh 1,000-row libraries while scrolling, one build at a time on the Linux setup below. All copies matched their source bytes and SHA-256 digests. SQLite integrity, foreign keys, thumbnail accounting and empty staging and pending records were verified on all three libraries.

| Desktop release | Time | Callbacks/s | Mean CPU | Mean / peak RSS (MiB) | Mean PSS (MiB) | Recovery RSS (MiB) | Writes (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 2 77cda56 | 41.65 s | 38.2 | 138.6% | 345 / 380 | 249 | 346 | 578 |
| Phase 3 6a7632e | 69.56 s | 42.6 | 128.9% | 348 / 363 | 252 | 359 | 691 |
| Phase 3 optimized | 33.97 s | 44.4 | 145.3% | 325 / 340 | 229 | 329 | 626 |

The optimized import took 51% less time than the prior PR revision. Mean CPU rose while the job was active. The shorter run used about 49 CPU-seconds versus 90 before. Disk writes still exceed Phase 2. The extra indexes remain in place and scrolling for different durations exercises different numbers of thumbnails.

## Reference and first trials

Debian 13 x86_64, Xeon Platinum 8573C, four-core quota, 32 GiB limit, WebKitGTK 2.52.6, Xvfb, PRoot, jemalloc and Rust 1.96 release builds. The harness samples the host and WebKit children every 200 ms. It excludes the launcher and display server. CPU uses 100% per core. RSS double counts shared pages. PSS apportions them. Idle measures ten seconds. The large fixtures repeat 16 photographs across up to 4,096 keys. About 1% of rows are in Trash. A cold launch uses a fresh thumbnail cache. OS caches are uncontrolled.

| Cold grid | First tile (s) | Callbacks/s | p95 (ms) | Selection (ms) | Idle CPU | Idle / peak browsing RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 1 100K | 2.062 | 57.0 | 27 | 16 | 0.50% | 295 / 407 |
| Phase 2 100K | 1.864 | 58.4 | 26 | 33 | 0.61% | 298 / 392 |
| Phase 3 initial 100K | 1.824 | 66.7 | 24 | 26 | 0.41% | 299 / 402 |
| Phase 3 follow-up 100K | 2.719 | 46.6 | 45 | 42 | 2.00% | 292 / 412 |
| Phase 1 500K | 2.313 | 56.4 | 27 | 15 | 1.12% | 295 / 402 |
| Phase 2 500K | 1.710 | 56.8 | 28 | 33 | 0.61% | 304 / 408 |
| Phase 3 initial 500K | 1.861 | 74.6 | 24 | 28 | 1.03% | 294 / 408 |

Early Phase 3 measurements preceded the last cache and query changes. See the Phase 3 pull request for the full follow-up matrix. The first 500K trial switched views in 41 ms on average and 70 ms maximum but retained 448 MiB mean RSS during the next ten seconds. The first 100K run peaked at 536 MiB during switching. This motivated charging at least 3 MiB per large cached image, avoiding upscaling small originals and promoting queued thumbnails without resubscribing. WebKit also retains decoded images and allocator pages. The 150 MB idle and 300 MB browsing goals remain unmet. Startup under two seconds, idle CPU under 1% and smooth frame delivery are inconsistent. The first follow-up recorded zero idle writes and 196 MiB idle PSS. Do not infer physical FPS from callbacks on a virtual display.

## Database and engine

Release fixture trials in milliseconds, including initial ordering or grouping and first page. Timings exclude the search debounce, IPC and rendering. Some runs overlapped builds. Use these samples for scale and reproduce on a quiet host before attributing small differences to the code.

| Operation | 100K | 500K |
| --- | ---: | ---: |
| 80-item random read p95 | 0.56 | 1.30 |
| JPG prefix | 8.84 | 25.46 |
| Size order | 16.9 | 64.1 |
| Modified order | 13.7 | 71.9 |
| Ratio order | 15.7 | 91.2 |
| Type groups, added order | 27.1 | 165.2 |
| Size groups, name order | 27.5 | 180.2 |
| Added month groups, added order | 19.5 | 137.5 |
| Modified month groups, modified order | 21.9 | 167.1 |

Phase 1 random reads were 0.186 / 0.303 ms and Phase 2 reads were 0.255 / 0.322 ms. JPG took 4.00 / 19.71 ms and 4.93 / 20.55 ms respectively. The first Phase 3 500K size grouping by name took 1,185 ms and same-date grouping took 454 / 551 ms. Covering scans, stable partitioning and UTC day reuse reduced these costs. Cached next-page timings for the measured orders and groups were below 0.7 ms. Other order and grouping combinations may require a temporary sort.

The standalone release test imported 100 / 1,000 / 10,000 small JPEGs in 80 ms / 655 ms / 5.97 s. Duplicate passes took 66 ms / 442 ms / 6.62 s. Generating 200 previews took 1.22 s, disk hits 6.87 ms and eviction 3.69 ms. A synthetic 24 MP resize took 230 ms and cancellation took 0.47 ms. The desktop import trial uses the larger Phase 2 sources and includes the WebView.

## Reproduction

Use fresh paths. First follow the [Phase 2 instructions](phase-two-performance.md#reproduce) to build the instrumented release, set DAM_NATIVE_RUNNER with a 240-second timeout, and reproduce the separate 10K import run. Then run the following from the repository root.

```sh
for n in 100000 500000; do
  cargo run --release --locked --manifest-path src-tauri/Cargo.toml --example fixtures -- "../Browse-$n" "$n" photos
  python scripts/measure.py "../Browse-$n"
  DAM_BROWSE_BENCH=1 python scripts/measure.py "../Browse-$n"
  python scripts/measure.py "../Browse-$n"
done
pnpm exec playwright test --workers=1
```

The instrumented native runners use a private WebView and check for a fresh Grid at startup. Previously a mixed-mode run could leave Gallery selected for the next vertical scroll test. That invalid run is excluded. Production still persists preferences and Playwright checks persistence across reloads.

The first and third desktop commands run 1,800 animation frames, 36 jumps and 24 scope switches. The second uses the warmed catalog for mixed browsing. The third launches a new process with the populated disk cache. Each mode advances 320 frames followed by seven jumps. It samples DOM size every 12 frames. The slow count tracks intervals over 25 ms as a proxy for missed frames. Request counters are deltas at render time during continuous scrolling. They cover page loads and thumbnail starts and memory hits, excluding jumps, other IPC and in-flight sharing. Jumps wait for two callbacks and a mounted tile. Gallery steps wait for an image element. These measure feedback, not completed image presentation.

The switching stage includes 24 Gallery steps, 24 mode changes, 24 size changes, 20 sidebar changes and selecting all active results. After seven seconds of recovery, four further passes scroll 120 frames per mode. The last ten seconds measure settled memory. A short soak cannot prove the absence of leaks. Playwright measures rectangle selection, an exact 100,000-row selection and viewport resizing separately using the browser bridge. Run on physical Windows and macOS devices to assess display frames, longer sessions and varied media.

For native captures, generate a fresh 1,000-row fixture and run the portfolio example with a new source path. Pass DAM_CAPTURE=1 and DAM_TEST_SOURCE pointing to that directory to the instrumented runner. Capture the window on each Light and Dark mode marker. The portfolio contains 48 mixed-aspect JPEGs generated from project photographs. Always rebuild without bench-ui before distributing.
