# Phase 9.1 performance and resource checks

The feature set, schema 8, supported formats, extraction versions, app permissions and dependency graph are unchanged. Use the [full verification sequence](development.md) and keep every existing workload. See the [release measurements](phase-nine-one-results.md) for matched controls and the PR for platform checks on its exact revision.

## Where time goes

- **Search** — Reading the unindexed asset column makes FTS5 load matching documents. Resolve active posting rowids through the primary key of the existing added positions table. The archived rowid already identifies the asset. The planner can probe individual ratings for text candidates. Queries including zero still account for unrated assets. Scope, place, tag and color matching use the existing typed predicates. SQLite still sorts when relevance or grouping requires it.
- **Navigation** — A library retains its active view for selection resolution. A separate history of up to eight eligible text views uses at most 2 MiB of ID or rank storage. A hit restores ordering and count together. It never authorizes an edit. Queries with groups, non-global scopes, rule trees, time filters or large result lists bypass history. Revision and color epoch changes invalidate reuse. The WebView shares identical in-flight page requests only for the same generation and latest request.
- **Browsing** — Reuse layout windows across selection-only renders, advance sidebar and review windows by rows and leave one thumbnail slot available for visible work while scrolling. The full pool resumes after 80 ms without a window change. With one worker, prefetch waits until the viewport settles. Mounted thumbnails acquire their lease before paint. The encoded cache retains the original URL release rules.
- **Media** — A cache hit on a requested raster tier bypasses the resize delay. Header-only raster validation reads at most 512 bytes. Media container probes retain their 64 KiB cap. The preview pool, inspector snapshots and PDF metadata belong to the thumbnail owner's lifetime and are cleared on disposal. PDF metadata uses a 512 KiB estimated string budget with a 48 KiB minimum charge. Decoded WebView surfaces and decoder allocations are separate.
- **Background work** — The color and fingerprint worker yields after computing an update when foreground jobs or an import are active. An unchanged version and stamp skip the delay. Recheck cancellation after acquiring the decoder gate. No worker polls an idle library.
- **Review and renaming** — Aligned anchors and grouped head reads preserve band layout, traversal order, tie breaks, channel checks and dismissal handling. Build the temporary normalized conflict index after collecting planned names. Use primary-key updates and 8,192-row name patches to reduce statement and FTS work. Multiline values retain 2,048-row patches. Progress callbacks still run between chunks and SQLite checks cancellation inside statements. The transaction includes history, originals, names, substring index and active and archived FTS. The cancellation test interrupts after the first 8,192 writes and checks rollback.

## Reproduce and interpret

Use a new disposable copy per trial. Keep the closed generator output immutable. Use a fresh process for each run. For a warm disk-cache run copy a closed, previously browsed test library to a new directory. Never discard the operating system page cache on a shared host. Record host, flags and trial order.

For the [discovery workload](discovery.md), generate a 500K metadata fixture with both DAM_ORG_FIXTURE and DAM_SEARCH_FIXTURE enabled. Use the following additional command on an isolated copy **after** the benchmark's rebuild and verification. The fixture marker is required.

```bash
DAM_QUERY_PLAN=1 cargo run --release --locked --manifest-path src-tauri/Cargo.toml \
  --features bench-ui --example fixtures -- "$COPY" 500000 profile
```

Each of six terms gets 12 fresh catalog executions, an exact first-page byte comparison within the run and an encoding timer. The example clears view reuse but retains SQLite's normal page cache. The printed first trial can include cold pages. The p95 of 12 samples is the maximum. Explain output includes forced-fresh general plans. The simple posting path has its own plan in the existing fixture suite.

Use the [Linux release probe](performance.md) with the existing launcher. These opt-in settings extend the existing profiles.

| Environment | Workload |
| --- | --- |
| DAM_EMPTY_BENCH=1 | Same instrumented host, origin, response headers and incognito window. A minimal local HTML response exercises the WebKit content process and JavaScript bridge without loading the application or library. |
| DAM_SWITCH_BENCH=1 | Close and reopen a disposable photo library 24 times using the UI, select an asset and wait for readiness. Sample four blocks and 15 seconds of recovery. |
| DAM_SEARCH_BENCH=1 | Standard 12 rounds with first results and input, dispatch, round trip, commit and following-frame deltas. Use soak for 60 rounds. |
| DAM_TRACE=1 | Add to a separate search run to measure simple parsing and place probes, candidates, general planning, first SQLite step, catalog order and count, host response and an extra JSON encoding probe. |
| DAM_PREVIEW_CHECK=media-soak | Use the large preview source directory via DAM_TEST_SOURCE. Repeat the long audio, HD and UHD playback and seeks three times with recovery intervals. Allow a longer runner timeout. |

Keep untraced trials for primary comparisons. Stage deltas run from input to debounce expiry, then page invocation, response, React layout effect and frame observation. The round trip includes host scheduling and IPC. The extra encode is a proxy for serialization cost. A sorted SQLite first step includes candidate generation, filtering and sorting. Catalog time includes those stages and collection. Counts come from the vector length or maintained counts. These nested measurements cannot be added. Frame callbacks measure presentation opportunities on the virtual display. Slow intervals over 25 ms are a proxy for missed frames.

The sampler preserves aggregate RSS, PSS, CPU and device I/O and also reports host and WebKit/media RSS, PSS, USS and sampled CPU seconds. RSS includes shared pages in each process. PSS apportions them, while USS counts private pages. Short-lived processes between samples and physical GPU allocations may be missed. Retain full-process numbers alongside blank-window controls. Compare repeated blocks for sustained growth.

## Rollback

Close the app cleanly and keep a backup of the whole library. Revert the optimization commits together or rebuild the preceding schema-8 revision with its locked dependencies. Restart to discard transient caches. No SQL downgrade, rehash, reindex or original-file restoration is required.
