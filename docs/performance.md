# Phase 1 performance lab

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
