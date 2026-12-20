# Phase 1 performance lab

See [Phase 6 verification](preview.md#verification-and-reproduction) for the native preview profiles and media probes.

## Reference and method

Codex Cloud, Debian 13 x86-64, Intel Xeon Platinum 8573C, 4 CPU quota, 32 GiB cgroup limit, Rust 1.96 release mode, WebKitGTK 2.52.6. Xvfb, PRoot and jemalloc support an unprivileged headless desktop here. CPU time and memory include the application and WebKit children, excluding the external display, PRoot and measurement tools. Summed RSS can double-count shared mappings. PSS apportions them. Sampling is every 200 ms with Python psutil. The WebView uses software rendering, and the timings include Cloud runtime overhead. This is a development reference with variable load.

Follow the README setup, then use new directories for each fixture. Run the commands from the repository root. For Cloud, use a temporary copy of the native launcher with its smoke timeout raised for the multi-cycle test.

```sh
source /workspace/.dam/activate
sed 's/timeout 45 /timeout 240 /' "$DAM_NATIVE_RUNNER" > /tmp/dam-benchmark
chmod +x /tmp/dam-benchmark
export DAM_NATIVE_RUNNER=/tmp/dam-benchmark
pnpm build
cargo build --locked --release --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui
cargo run --locked --release --manifest-path src-tauri/Cargo.toml --example fixtures -- /tmp/NewStudio 100000 photos
python scripts/measure.py /tmp/NewStudio
python scripts/measure.py /tmp/NewStudio
```

Use a fresh destination and replace photos with metadata to compare. Only generated fixture libraries with a marker can run the script. The native test drives six cycles, 300 animation frames of 45 px scrolling per cycle, six jumps at different offsets and four section changes per cycle. FPS measures animation callbacks. Jump time measures two frames plus waiting for a rendered tile. Selection measures a DOM state change. Background WebView collection and OS caches can persist. Cold here means first process launch with an empty thumbnail cache. OS disk caches are uncontrolled. Playwright measures resizing separately in Chromium with the demo bridge.

## Optimization record

The initial 500K broad JPG prefix query materialized matching IDs and sorted 197,938 results in 168 ms. Using FTS rowids ordered by active date rank brought it to 23.5 ms. EXPLAIN QUERY PLAN used the positions primary key on (ordering, pos) and the FTS virtual table MATCH index. The SQLite SCAN label for that virtual table includes the index code M4. The query returns a bounded first page. The generator reports timings across 500 arbitrary 80-item reads.

| Generated rows | Date jumps p95 | Prefix arch | Prefix JPG |
| ---: | ---: | ---: | ---: |
| 100,000 | 0.18 ms | 3.35 ms | 4.47 ms |
| 500,000 | 0.17 ms | 14.94 ms | 23.51 ms |

These are release-mode database samples on newly generated files with warm filesystem caches. UI search also includes 60 ms of input debounce, IPC and rendering. The search target applies to measured indexed queries. Combined filters and alternative sorts can require more work.

An initial 100K native trial after switching to smaller grid thumbnails and transactional cache accounting recorded 2.53 s to first tile, 0.51% idle CPU and 35 ms selection. The next process reached a tile in 2.15 s, averaged 50.4 FPS and used 289 MiB mean idle RSS and up to 418 MiB while browsing. Metadata-only averaged 59.6 FPS. Compilation and browser testing overlapped parts of those trials. Memory remained above the 150 MiB idle and 300 MiB browsing targets. Repeated visits showed retained memory, so the next change shares a single URL per cached image with explicit release on eviction and last unmount. The PR records reruns with this change.

The asset set uses repeated photography and synthetic metadata. Six cycles can expose continued growth but cannot establish long-term leak freedom. Physical display cadence, truly cold disk launch, large unique originals, slow removable drives, Windows WebView2 and macOS WKWebView resource use require measurements on those systems.

## Release reruns

The following samples include the URL sharing change. Times are measured from starting the launcher. Ready images means the first thumbnail queue drained and mounted images decoded. Each row is one run. A warm run starts a new process with the existing library and disk cache.

| Dataset | First tile | Ready images | Idle CPU | Mean idle RSS / PSS | Peak browsing RSS | FPS | p95 frame | Mean jump | Selection |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100K photos, cold | 1.798 s | 2.068 s | 0.61% | 294 / 198 MiB | 400 MiB | 58.0 | 25 ms | 43 ms | 30 ms |
| 100K photos, warm | 1.955 s | 2.201 s | 0.72% | 293 / 197 MiB | 387 MiB | 59.0 | 24 ms | 49 ms | 24 ms |
| 100K metadata | 1.802 s | — | 1.33% | 288 / 192 MiB | 351 MiB | 61.3 | 19 ms | 39 ms | 25 ms |
| 500K photos, cold, 8M px track | 1.868 s | 2.335 s | 0.51% | 292 / 196 MiB | 466 MiB | 45.5 | 35 ms | 56 ms | 22 ms |
| 500K photos, cold, 32M px track | 2.313 s | 2.757 s | 1.12% | 295 / 199 MiB | 402 MiB | 56.4 | 27 ms | 46 ms | 15 ms |

Idle CPU exceeded 1% on the metadata run and on the revised 500K run. Memory exceeded both RSS targets even with thumbnails disabled. At 100K with thumbnails, mean RSS in the second through sixth browsing cycles varied between 363 and 377 MiB, then averaged 354–371 MiB over seven seconds after browsing. WebView memory stayed elevated after scrolling. Boundaries on cached bytes do not bound allocations in the renderer or guarantee release back to the OS.

At 500K the first track limit of eight million CSS pixels compressed several logical rows into each scroll movement. This made scrolling load more previews and increased memory use. The revised grid uses up to 32 million CSS pixels, below the Blink and WebKit layout limit. Compressed scrolling remains necessary at high zoom or narrow window sizes. The benchmark now checks that the final active asset is reachable after navigation. Browser tests check the last of 500,000 items at maximum zoom. At 500K the new cold run averaged 56.4 FPS with a 402 MiB peak during scrolling and 428 MiB peak in the seven seconds after scrolling. This run overlapped the end of a debug native check during launch. The two 500K runs exercise the same physical scroll movements, which cover different numbers of assets. See the PR for follow-up samples without parallel compilation.
