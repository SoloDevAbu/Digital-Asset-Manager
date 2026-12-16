# Import and browsing measurements

## Reference environment

Codex Cloud, Debian 13 x86_64, Intel Xeon Platinum 8573C, four CPU quota, 32 GiB memory limit, Rust 1.96 release mode, WebKitGTK 2.52.6, Xvfb, PRoot and jemalloc. The desktop measurements include the host app and its WebKit children. The test harness, display and PRoot process are excluded. PRoot still imposes overhead, particularly on filesystem operations. RSS sums shared mappings multiple times. PSS apportions them. CPU values use 100% for one logical core. See the [Phase 1 method](performance.md) for workload details.

## Browsing comparison

Cold means a new process with an empty thumbnail cache. OS caches are uncontrolled. The Phase 2 samples below precede the final import-specific scheduling change. Latest measurements and installer links are recorded in the Phase 2 pull request. The large catalogs use the same 16 repeated JPEGs over up to 4,096 preview keys, including approximately 1% Trash.

| Release trial | First tile | Images ready | FPS | Selection | Idle CPU | Mean idle / peak browsing RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 1 cold 100K | 2.062 s | 2.379 s | 57.0 | 16 ms | 0.50% | 295 / 407 MiB |
| Phase 2 cold 100K | 1.834 s | 2.192 s | 55.2 | 35 ms | 0.51% | 295 / 399 MiB |
| Phase 1 cold 500K | 2.313 s | 2.757 s | 56.4 | 15 ms | 1.12% | 295 / 402 MiB |
| Phase 2 cold 500K | 2.051 s | 2.459 s | 55.1 | 36 ms | 1.02% | 298 / 407 MiB |

The Phase 2 100K and 500K trials recorded 0 MiB of idle writes over ten seconds and 199 and 202 MiB idle PSS respectively. The 36 jumps per run averaged 51 and 45 ms. Each trial included 24 section switches and 1,800 animation frames. Frame callback timing cannot measure physical presentation. Both memory targets remain unmet. Idle CPU and startup are close to the target thresholds and timing varies across runs.

The first Phase 2 release database runs recorded 0.252 ms and 0.290 ms p95 for 500 arbitrary 80-item range reads, versus Phase 1 samples of 0.186 ms and 0.303 ms. The JPG prefix query took 4.29 and 19.89 ms, versus 4.00 and 19.71 ms. These timings exclude 60 ms UI debounce and IPC.

## Import engine

An isolated release test generated distinct small JPEGs of 21,253 bytes in nested directories. It ran with two workers and no WebView. Each row is one trial, including hashing, copying, journaling and SQLite writes. Repeated imports include reading the external sources and checking their hashes against the existing index.

| Files | Import | Duplicate pass |
| ---: | ---: | ---: |
| 100 | 70 ms | 73 ms |
| 1,000 | 525 ms | 454 ms |
| 10,000 | 5.47 s | 5.06 s |

Generating and persisting 200 cold 256 px previews took 999 ms. The 200 disk hits took 12.1 ms. Eviction took 4.1 ms. A synthetic solid 6,000 × 4,000 PNG took 197 ms to resize. Cancellation after discovery of 50 paths returned in 0.59 ms for small files. Three consecutive 100-file trash, purge and reimport cycles took 137, 77 and 86 ms. These samples do not predict slow disks or video workloads.

A separate native desktop trial imported 10,000 distinct JPEGs into a 1,000-row fixture library while scrolling. It took 43.92 seconds under PRoot, averaged 30.1 frame callbacks per second and 154% CPU, peaked at 227% CPU and 433 MiB RSS, and wrote about 603 MiB including cache and database writes. Mean RSS over the next 15 seconds was 402 MiB. The grid was replacing rows while new files arrived. This motivated retaining the visible range and giving foreground work priority. Use the PR for the follow-up trial. The runs cover different rows after that change.

## Reproduce

Use fresh directories. The example, generated files and benchmark scripts are excluded from production. The UI benchmark uses the same import command and a development-only source override. Run on a quiet host with sufficient space. The 10K desktop run uses about 300 MiB of input plus the managed copies, catalog and thumbnails.

```sh
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager -- --ignored --nocapture
pnpm build
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui
cargo run --release --locked --manifest-path src-tauri/Cargo.toml --example fixtures -- ../Study 1000 photos
python scripts/sources.py ../ImportStudy 10000
```

In the prepared Linux Cloud environment with psutil, use the following after sourcing the activation script. Give the benchmark launcher enough time for repeated browsing.

```sh
sed 's/timeout 45 /timeout 240 /' "$DAM_NATIVE_RUNNER" > ../dam-benchmark
chmod +x ../dam-benchmark
export DAM_NATIVE_RUNNER=../dam-benchmark
DAM_TEST_SOURCE=../ImportStudy python scripts/measure.py ../Study
```

For regular browsing, omit DAM_TEST_SOURCE and point measure.py at fresh 100000 and 500000 fixture libraries. Test the second launch to measure warm behavior. Manual workflow dispatch also runs the isolated engine measurements on Linux. CI asserts correctness and viewport bounds. Wall-clock thresholds depend on hardware and are reported separately.
