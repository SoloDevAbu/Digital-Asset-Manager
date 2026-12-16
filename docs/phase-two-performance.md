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

## Follow-up measurements

The final app code at cead910 retained the visible range while scrolling and prioritized foreground requests. The new 10,000-file desktop trial took 40.93 s with 1,622 frame callbacks (39.6 FPS). The app and WebKit averaged 146% CPU, peaked at 230% CPU and 403 MiB RSS and wrote 578.53 MiB for 279 MiB of JPEG input. Mean RSS rose from 296 MiB idle to 362 MiB during import and remained at 391 MiB over the following 15 seconds. Mean PSS for those stages was 200, 266 and 294 MiB respectively. Idle CPU in this particular trial averaged 1.74% with zero measured disk writes. The trial used 16 recurring photographs with unique JPEG comments. All 10,000 stored copies matched their source bytes and recorded SHA-256 digests. SQLite integrity and foreign key checks passed and staging was empty.

The isolated Rust trial took 73 ms, 499 ms and 6.086 s to import 100, 1,000 and 10,000 files respectively. Duplicate passes took 120 ms, 521 ms and 4.313 s. Generating and storing 200 thumbnails took 982 ms, disk hits took 7.03 ms and eviction took 3.97 ms. A 24 MP synthetic PNG took 198 ms to resize. Cancellation returned in 0.46 ms. The three recycle trials took 99, 89 and 96 ms. In 100 encodes, JPEG took 204 ms with 12,743 mean bytes versus PNG at 53.8 ms and 86,493 bytes. The cache favors smaller JPEGs for opaque images and uses PNG for transparency.

| Library | First tile | Ready images | FPS | Frame p95 | Mean jump | Selection | Idle CPU | Idle / peak browsing RSS | Idle PSS | Idle writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100K cold | 1.864 s | 2.098 s | 58.4 | 26 ms | 47.5 ms | 33 ms | 0.61% | 297.6 / 392.1 MiB | 201.3 MiB | 0.0 MiB |
| 100K warm | 1.873 s | 2.112 s | 59.2 | 24 ms | 44.1 ms | 23 ms | 1.12% | 296.0 / 399.0 MiB | 199.7 MiB | 0.0 MiB |
| 500K cold | 1.71 s | 2.169 s | 56.8 | 28 ms | 46.7 ms | 33 ms | 0.61% | 303.5 / 407.9 MiB | 207.3 MiB | 0.0 MiB |
| 500K warm | 1.954 s | 2.401 s | 58.6 | 25 ms | 45.8 ms | 32 ms | 0.8% | 297.7 / 421.1 MiB | 201.4 MiB | 0.0 MiB |

The final 100K and 500K p95 reads took 0.255 and 0.322 ms respectively. The JPG queries took 4.93 and 20.55 ms. The [Phase 1 PR](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/2) records the baseline. Imports still reduce smoothness below target. Idle CPU varies across trials and memory remained above both targets. Longer soaks and profiling on real Windows and macOS displays are needed.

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
