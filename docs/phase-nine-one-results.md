# Phase 9.1 release measurements

See [measurement methods and rollback](phase-nine-one-performance.md) and [PR #12](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/12) for platform validation. The main comparison uses the published Phase 9 baseline. Memory entries give mean RSS / peak RSS / mean PSS in MiB. FPS here measures frame callbacks per second. Preview switches during import measure navigation through the preview shell. The separate cached preview trial waits for rendered content.

| Metric | Phase 9 | Phase 9.1 | Goal |
|---|---:|---:|---:|
| 100K first tile, s | 1.845 | 1.560 | <2 |
| 100K idle CPU, % of one core | 0.91 | 0.52 | <1 |
| Idle reads / writes, MiB | 0.00 / 0.00 | 0.00 / 0.00 | ≈0 |
| Idle memory, MiB | 303.9 / 306.7 / 208.2 | 306.5 / 309.7 / 210.8 | <150 MB |
| Selection, ms | 42 | 32 | <50 |
| First / cached inspector p50, ms | 83 / 37 | 55 / 27 | cached <50 |
| Inspector switching memory, MiB | 338.7 / 364.3 / 242.5 | 339.9 / 368.5 / 243.3 | — |
| Post-switch 4 s memory, MiB | 336.5 / 366.4 / 240.1 | 339.6 / 366.2 / 243.3 | — |
| Browsing memory, MiB | 345.0 / 366.5 / 248.8 | 347.4 / 373.8 / 250.9 | <300 MB |
| Last browse cycle memory, MiB | 347.8 / 370.9 / 251.5 | 372.4 / 383.2 / 276.0 | — |
| 100K grid FPS / frame p95 ms | 66.8 / 24.0 | 65.9 / 24.0 | ≈60 FPS |
| 500K grid / masonry / list / gallery FPS | 53.5 / 68.7 / 62.9 / 94.4 | 53.5 / 75.6 / 62.1 / 93.8 | ≈60 |
| Layout frame p95, ms in same order | 32 / 23 / 27 / 18 | 29 / 22 / 26 / 17 | — |
| Gallery advance / view switch means, ms | 59.2 / 65.9 | 55.4 / 58.7 | — |
| 500K grid DOM nodes | 945 | 945 | — |
| 500K settled memory, MiB | 361.1 / 368.9 / 264.7 | 399.6 / 408.3 / 303.3 | — |
| 100K folder switch mean, ms | 75.8 | 67.1 | — |
| 500K search p50 / p95, ms | 195 / 763 | 85 / 198 | <100 |
| 500K combined filters p50 / p95, ms | 910 / 1624 | 87 / 527 | <150 |
| 500K tag suggestions p50 / p95, ms | 70 / 159 | 54 / 78 | <50 |
| 500K typing burst p50 / p95, ms | 124 / 194 | 79 / 112 | — |
| Preview switches with import p50 / p95, ms | 58 / 98 | 49 / 78 | — |
| Switches overlapping import | 344 | 376 | — |
| Cached detailed preview p50 / p95, ms | 146 / 232 | 122 / 164 | <100 |
| Thumbnail feedback p50 / p95, ms | 69 / 173 | 54 / 102 | <50 |
| 4K video playback memory, MiB | 672.4 / 712.3 / 574.2 | 666.3 / 720.0 / 568.4 | — |
| Post-media recovery memory, MiB | 463.2 / 582.4 / 364.8 | 439.5 / 560.7 / 340.5 | — |
| 10K import duration, seconds | 23.4 | 22.2 | — |
| Import scroll callbacks/s | 41.8 | 46.6 | ≈60 |

## Findings and remaining targets

Measurements are from Linux x64 Cloud release builds using the same Tauri bench-ui flags, PRoot, Xvfb, jemalloc and psutil sampler. The recorded Phase 9 numbers are from PR #11. Matched controls reran the retained Phase 9 probe on separate copies of the same fixtures. The environment restarted between measurement blocks. CPU scheduling and system cache residency vary. Do not interpret small differences as causal. Functional CI runs on three native platforms. These Linux timings do not predict physical Windows or macOS timing.

### Database and interaction costs

| Fresh 500K result construction after index rebuild | Phase 9 p50 / p95 ms | Phase 9.1 p50 / p95 ms |
| --- | ---: | ---: |
| Solstice | 15.8 / 16.6 | 15.8 / 18.2 |
| Arch | 63.8 / 70.2 | 61.4 / 65.0 |
| Amber | 17.0 / 23.6 | 16.5 / 22.3 |
| Filename substring | 48.7 / 365.1 | 46.1 / 322.7 |
| Solstice + JPG + rating | 117.9 / 129.1 | 61.9 / 128.3 |
| Type + width + size + rating | 83.9 / 224.8 | 62.4 / 332.1 |

The direct benchmark executed each query 12 times on independent copies of one rebuilt catalog. Each execution discarded the previous result vector. It included the 80-item page and excluded encoding. Tail values here are maxima. The numeric-only plan did not change. Its separate pre-rebuild median varied from 67.8 to 93.4 ms, so the direct median difference does not establish an optimization for that case. The 500K generator measured 68 µs SQL suggestions, 394 µs counts, 180 µs tag and 196 µs nested predicate medians. The rebuild and verification took 30.2 s across 2,428,572 relationships. The color profile retained four million swatches and its existing covering index. Single, brand, multi, palette, neutral and mixed-filter medians were 83, 143, 115, 147, 120 and 128 ms. Brand p95 reached 623 ms.

The old query used FTS document lookups, separate rating and text candidate lists, bloom filters and a temporary ordering B-tree. The new plan probes positions by its composite key and ratings by primary key. The sort remains where necessary. The active view keeps exact ordering and selection identity. The history trades at most 2 MiB of IDs plus small query keys for avoiding repeated SQL and sorting. Relevance partitioning is skipped only for known unchanged ordering. Related text, metadata and nested predicates still use bound parameters.

The same old text-plus-rating query measured 118 ms directly and 1,328 ms under the Cloud native launcher even without React. The launcher interposes on file system calls. A first query in the WebView still paid a large cost, including 689 ms for text plus rating and 527 ms for numeric predicates. The standard medians describe a repeated query mix. Mapped reads remain opt-in for storage safety. No synthetic index, deferred count or shortened result set was used.

Across 60 additional rounds the search median / p95 was 86 / 146 ms and combined filters were 87 / 131 ms. The WebView records deltas between input, debounce expiry, invocation, response, layout commit and observation on the following frame. These include scheduling delays. An extra Rust encoding probe measured a 0.040 ms median for the traced responses. Candidate generation on the simple paths took a median 16.2 ms. For the three fresh general queries SQLite combined filtering, ranking and sorting in the first step, taking a median 480 ms. Catalog time includes that step, ID collection and exact counts. The traced host median reflects mostly reused views. Exact transport-only time and React-only CPU were not isolated. The bridge still sends one page, around 17 KiB in this workload.

### Resource behavior

The blank control used the same origin, incognito window, WebKit content process and JavaScript bridge with a minimal document. It measured 238.8 MiB RSS / 146.1 MiB PSS. The earlier 131.6 MiB about:blank reading could skip a content process and is excluded from the comparison. Full 100K idle RSS / PSS reached 306.5 / 210.8 MiB. The approximate 68 MiB RSS difference includes app, graphics and WebKit work. RSS can double-count shared pages. PSS apportions them. USS counts private memory. These observations explain part of the memory cost without establishing a lower bound on other platforms.

The first tile measured 1.56 s on a fresh app fixture and 1.68 s in a new process with populated thumbnails. OS caches were not purged. The 100K selection took 32 ms and cached inspector median was 27 ms. The 1,800 grid intervals had a 16 / 24 ms median / p95, 79 ms maximum and 70 intervals over 25 ms. The second run with populated thumbnails measured 16 / 20 ms, 89 ms maximum and 18 slow intervals. During import, p50 / p95 / peak were 18 / 36 / 89 ms with 194 slow intervals of 1,037. The 999 keyboard transitions measured shell navigation. Only 17 showed a decoded artwork image at the sampled instant. The 35-cycle preview test measured actual rendered readiness. Thumbnail, detailed preview, tag and palette targets remain missed.

The 24 reopens reached a ready selected asset in 311 / 508 ms median / p95 with 522 ms peak. Mean RSS over four blocks rose from 332 to 364 to 374 to 374 MiB and recovered to 351 MiB over 15 seconds. This exercises session disposal on the same isolated library. Sixty search rounds occupied 366, 385, 387, 379 and 380 MiB in five blocks. Three playback cycles with hour-long audio and HD/UHD seeks recorded 447, 440 and 430 MiB in recovery windows, then 398 MiB in the last 15 seconds. The short trials do not show continuing growth after warming. They cannot exclude a longer-term leak. WebKit includes decoder and renderer allocations. Physical GPU memory and exact display drops were unavailable.

Aggregate idle I/O was zero on the 100K trial. After the concurrent import and index test the durable queue was empty, with zero reads and writes in the 10-second review recovery stage. That window still averaged 4.3% CPU. The standalone import recovery interval includes ongoing color and fingerprint indexing. The full registry had 10,000 fingerprints and color analyses with validated palette totals. All 10,000 originals matched both source bytes and digests in each of three isolated libraries. Integrity checks passed and the tag written during import persisted on exactly one managed asset.

### Release operations and storage

| Workload | Phase 9 | Initial 9.1 | Isolated 9.1 repeat |
| --- | ---: | ---: | ---: |
| 10K Rust import, s | 4.95 | 9.86 | 4.79 |
| 10K varied fingerprints, s | 0.812 | 0.596 | 0.598 |
| 100K grouping, 7 / 12 bits, ms | 86 / 352 | 93 / 430 | 73 / 270 |
| 500K grouping, 7 / 12 bits, s | 2.22 / 4.15 | 1.78 / 4.18 | 1.38 / 2.77 |
| 10K rename preview / apply / undo, ms | 63 / 308 / 296 | 66 / 220 / 143 | 71 / 182 / 147 |
| 100K rename preview, ms | 666 | 601 | 535 |
| 100K rename with FTS and undo history, s | 7.11 | 2.26 | 1.94 |
| 100K undo, s | 9.93 | 3.13 | 2.91 |

The first import measurement overlapped native validation. Its slowdown did not reproduce alone. The earlier development trial also saw 6.53 s for 500K default grouping during competing workloads, with 3.22 s for rename and 3.72 s for undo. Similarity comparisons returned all 50,000 planted pairs at each threshold on the large fixture. Variable CPU and cache effects prevent a firm grouping speedup claim. No candidate cap was added. All rename trials improved despite that variability. Larger name patches reduce repeated FTS work and increase temporary work per progress callback. SQLite cancellation, a full-chunk rollback test and grouped history remain in place. Renames still occupy the single writer until commit or rollback.

The verified 256 MiB export measured 397 MiB/s versus 188 MiB/s previously. Export code was unchanged, so this illustrates host variability. Schema, persistent storage and extraction versions are unchanged. Existing fingerprint overhead was 7,106,560 bytes at 100K and 35,885,056 at 500K. The 500K color fixture used 257,892,352 extra bytes. There is no persistent index or migration cost from Phase 9.1. No new direct or transitive dependencies, licensing obligations, network permissions or background services were introduced.

### Scrolling and retained memory across repeats

| 500K trial | Grid / Masonry / List / Gallery callbacks per second | Grid p95 ms | Settled mean RSS MiB |
| --- | ---: | ---: | ---: |
| 9.1 primary | 53.5 / 75.6 / 62.1 / 93.8 | 29 | 399.6 |
| 9 control | 65.8 / 89.7 / 84.5 / 107.3 | 22 | 365.7 |
| 9.1 repeat | 54.9 / 78.6 / 69.2 / 94.0 | 27 | 356.6 |
| 9.1 final pair | 61.6 / 88.5 / 63.3 / 95.8 | 23 | 366.6 |
| 9 final pair | 56.3 / 68.7 / 62.6 / 91.2 | 30 | 350.6 |

The final pair ran back to back. The initial deficit relative to the first control reversed across all four modes. There is no consistent scrolling improvement. Throughput during import also trails the matched control by 2 callbacks/s, despite beating the published baseline. Callback rates on Xvfb can exceed physical refresh rates.

The first 500K run retained an extra 33.9 MiB versus its control. WebKit and media RSS accounted for 34.8 MiB of the difference while host RSS fell by 0.9 MiB. The two repeats settled lower. The final pair still showed 16 MiB higher RSS on 9.1. Idle and browsing RSS are slightly above the published Phase 9 run, and below the first matched control. The final 100K browse recovery exceeded both references. The observed spread and short recoveries leave a risk of higher memory in real sessions. Neither RAM goal was met. Preview, thumbnail, tag completion and cached palette also need more work. The measured improvements in repeated search and bulk edits are much larger than the differences between reference runs.

## Matched release controls

The paired trials reuse the Phase 9 release probe and the Phase 9.1 probe on this Cloud host. Separate writable copies were made from the same closed fixture. The warm process uses a copy after a complete 100K run. Each interaction cell gives p50 / p95 in milliseconds unless indicated. Historical Phase 9 figures are separate.

| Workload | Published Phase 9 run | Phase 9 control | Phase 9.1 |
|---|---|---|---|
| 100K first tile, s | 1.845 | 1.708 | 1.56 |
| 100K idle CPU, % | 0.91 | 1.02 | 0.52 |
| 100K idle RSS / PSS, MiB | 303.9 / 208.2 | 307.4 / 211.7 | 306.5 / 210.8 |
| 100K browsing RSS / PSS, MiB | 345.0 / 248.8 | 358.9 / 262.9 | 347.4 / 250.9 |
| 100K last recovery RSS, MiB | 347.8 | 363.9 | 372.4 |
| Selection, ms | 42 | 36 | 32 |
| 100K grid callbacks/s | 66.8 | 74.4 | 65.9 |
| Cached inspector p50, ms | 37 | 28 | 27 |
| 500K search | 195 / 763 | 162 / 602 | 85 / 198 |
| 500K combined filters | 910 / 1624 | 614 / 1191 | 87 / 527 |
| Suggestions | 70 / 159 | 54 / 122 | 54 / 78 |
| Typing burst | 124 / 194 | 105 / 130 | 79 / 112 |
| 500K four modes, callbacks/s | 53.5 / 68.7 / 62.9 / 94.4 | 65.8 / 89.7 / 84.5 / 107.3 | 53.5 / 75.6 / 62.1 / 93.8 |
| 500K grid slow frames of 320 | 36 | 9 | 29 |
| 500K recovery RSS, MiB | 361.1 | 365.7 | 399.6 |
| 10K import duration, s | 23.4 | 20.8 | 22.2 |
| 10K import callbacks/s | 41.8 | 48.6 | 46.6 |
| Detailed preview | 146 / 232 | 120 / 179 | 122 / 164 |
| Thumbnail | 69 / 173 | 54 / 71 | 54 / 102 |
| After media RSS / PSS, MiB | 463.2 / 364.8 | 441.0 / 342.5 | 439.5 / 340.5 |

## Search breakdown

| 500K term | Control p50 / p95 | First in 9.1 | 9.1 p50 / p95 | 60 rounds with trace |
|---|---|---|---|---|
| `solstice` | 105 / 130 | 112 | 79 / 112 | 78 / 146 |
| `arch` | 162 / 185 | 198 | 86 / 198 | 86 / 163 |
| `amber` | 110 / 125 | 152 | 83 / 152 | 85 / 114 |
| `*stice*` | 549 / 618 | 292 | 90 / 292 | 86 / 153 |
| `solstice ext:jpg rating:>=4` | 1127 / 1276 | 689 | 86 / 689 | 87 / 140 |
| `type:image width:>=3840 size:>5MB rating:>=4` | 520 / 593 | 527 | 90 / 527 | 87 / 120 |

| Phase, all terms including clear | N | p50 / p95, ms | Peak, ms |
|---|---|---|---|
| debounced | 84 | 24 / 35 | 66 |
| invoke | 84 | 18 / 33 | 66 |
| response | 84 | 11 / 39 | 596 |
| commit | 84 | 10 / 22 | 31 |
| visible | 84 | 25 / 41 | 72 |

| Rust counter (µs source) | N | p50 ms | p95 ms | Peak ms |
|---|---|---|---|---|
| parse_places_us | 3 | 0.095 | 0.098 | 0.098 |
| candidates_us | 3 | 16.190 | 42.888 | 42.888 |
| plan_us | 3 | 0.214 | 0.467 | 0.467 |
| first_step_us | 3 | 479.621 | 493.105 | 493.105 |
| order_count_us | 481 | 0.008 | 0.123 | 496.281 |
| host_us | 481 | 0.763 | 1.846 | 498.247 |
| encode_probe_us | 481 | 0.040 | 0.167 | 0.693 |

## Process memory, CPU and I/O

Memory cells give RSS / PSS / USS in MiB for each process family. Aggregate cells use mean / peak RSS and mean PSS. CPU is a percentage of one core. Physical I/O excludes reads served by the system cache.

| Trial · stage | Aggregate | Host | WebKit + media | CPU % | Read / write MiB |
|---|---|---|---|---|---|
| blank-loaded · idle | 238.8 / 239.1 / 146.1 | 104.7 / 66.9 / 46.2 | 134.2 / 79.2 / 52.0 | 0.82 | 0.0 / 0.0 |
| grid-before · idle | 307.4 / 310.6 / 211.7 | 119.0 / 78.6 / 55.3 | 188.4 / 133.1 / 105.6 | 1.02 | 0.0 / 0.0 |
| grid-before · browse | 358.9 / 373.6 / 262.9 | 121.0 / 80.5 / 57.2 | 237.9 / 182.4 / 154.6 | 134.28 | 0.0 / 4.73 |
| grid-before · cycle5 | 363.9 / 367.9 / 267.6 | 131.5 / 91.0 / 67.7 | 232.4 / 176.5 / 148.8 | 7.49 | 0.0 / 0.0 |
| grid100 · idle | 306.5 / 309.7 / 210.8 | 119.1 / 78.7 / 55.4 | 187.4 / 132.0 / 104.6 | 0.52 | 0.0 / 0.0 |
| grid100 · inspector-switches | 339.9 / 368.5 / 243.3 | 118.6 / 78.1 / 54.8 | 221.4 / 165.2 / 137.5 | 138.37 | 0.0 / 0.27 |
| grid100 · inspector-recovery | 339.6 / 366.2 / 243.3 | 118.7 / 78.2 / 54.9 | 221.0 / 165.1 / 137.3 | 9.63 | 0.0 / 0.01 |
| grid100 · browse | 347.4 / 373.8 / 250.9 | 120.3 / 79.7 / 56.4 | 227.1 / 171.2 / 143.5 | 133.81 | 0.0 / 4.71 |
| grid100 · cycle0 | 371.5 / 380.9 / 274.8 | 129.4 / 89.0 / 65.7 | 242.1 / 185.8 / 158.0 | 84.33 | 0.0 / 0.13 |
| grid100 · cycle1 | 375.8 / 379.8 / 279.3 | 130.8 / 90.2 / 66.9 | 245.1 / 189.1 / 161.4 | 88.62 | 0.0 / 0.13 |
| grid100 · cycle2 | 368.2 / 376.0 / 272.3 | 130.9 / 90.2 / 66.9 | 237.3 / 182.1 / 154.4 | 83.97 | 0.0 / 0.14 |
| grid100 · cycle3 | 370.7 / 382.5 / 274.5 | 130.9 / 90.4 / 67.1 | 239.8 / 184.1 / 156.3 | 104.35 | 0.0 / 0.19 |
| grid100 · cycle4 | 364.5 / 377.8 / 267.9 | 132.2 / 91.6 / 68.3 | 232.3 / 176.3 / 148.6 | 117.27 | 0.0 / 0.04 |
| grid100 · cycle5 | 372.4 / 383.2 / 276.0 | 131.4 / 90.9 / 67.6 | 240.9 / 185.0 / 157.3 | 12.18 | 0.0 / 0.0 |
| warm · idle | 305.7 / 307.7 / 210.0 | 116.4 / 76.0 / 52.7 | 189.3 / 133.9 / 106.5 | 0.51 | 0.0 / 0.0 |
| warm · browse | 344.9 / 371.7 / 248.8 | 118.2 / 77.8 / 54.5 | 226.7 / 170.9 / 143.2 | 122.24 | 0.0 / 1.85 |
| warm · cycle5 | 372.3 / 381.0 / 275.9 | 130.3 / 89.8 / 66.5 | 242.1 / 186.2 / 158.4 | 10.28 | 0.0 / 0.0 |
| switches-fixed · reopen-0 | 331.9 / 353.5 / 236.4 | 119.6 / 79.2 / 55.9 | 212.3 / 157.2 / 129.7 | 130.54 | 0.0 / 0.2 |
| switches-fixed · reopen-6 | 364.3 / 382.8 / 268.8 | 122.5 / 82.1 / 58.8 | 241.8 / 186.7 / 159.2 | 144.02 | 0.0 / 0.16 |
| switches-fixed · reopen-12 | 374.2 / 386.9 / 278.3 | 124.0 / 83.6 / 60.2 | 250.3 / 194.7 / 167.2 | 147.58 | 0.0 / 0.16 |
| switches-fixed · reopen-18 | 374.2 / 378.1 / 278.9 | 124.8 / 84.4 / 61.0 | 249.4 / 194.5 / 167.1 | 139.42 | 0.0 / 0.19 |
| switches-fixed · switch-recovery | 350.5 / 377.1 / 254.7 | 122.8 / 82.5 / 59.1 | 227.6 / 172.2 / 144.7 | 17.94 | 0.0 / 0.02 |
| search-before · typing | 364.4 / 387.6 / 268.6 | 133.5 / 93.1 / 69.7 | 230.9 / 175.5 / 148.0 | 76.42 | 0.0 / 0.0 |
| search-before · recovery | 363.8 / 368.8 / 268.0 | 131.9 / 91.6 / 68.2 | 231.8 / 176.4 / 149.0 | 11.67 | 0.0 / 0.0 |
| search500 · typing | 366.5 / 387.1 / 270.9 | 132.5 / 92.2 / 68.8 | 234.0 / 178.8 / 151.3 | 115.64 | 0.0 / 0.0 |
| search500 · recovery | 377.2 / 381.0 / 281.5 | 132.6 / 92.2 / 68.9 | 244.6 / 189.3 / 161.8 | 3.74 | 0.0 / 0.0 |
| traced · typing | 366.0 / 387.0 / 270.6 | 133.9 / 93.6 / 70.2 | 232.1 / 177.0 / 149.6 | 115.09 | 0.0 / 0.0 |
| traced · typing-2 | 385.2 / 405.4 / 289.3 | 135.9 / 95.3 / 72.0 | 249.3 / 194.0 / 166.6 | 116.5 | 0.0 / 0.0 |
| traced · typing-3 | 386.5 / 415.7 / 289.2 | 138.0 / 96.0 / 71.0 | 248.4 / 193.2 / 165.7 | 117.88 | 0.0 / 0.0 |
| traced · typing-4 | 378.7 / 392.9 / 281.2 | 137.4 / 95.0 / 70.1 | 241.3 / 186.2 / 158.7 | 116.61 | 0.0 / 0.0 |
| traced · typing-5 | 379.8 / 394.5 / 282.7 | 136.9 / 94.9 / 69.9 | 242.9 / 187.8 / 160.4 | 119.3 | 0.0 / 0.0 |
| traced · recovery | 377.5 / 382.5 / 280.1 | 136.3 / 94.3 / 69.3 | 241.2 / 185.8 / 158.3 | 12.62 | 0.0 / 0.0 |
| modes-before · switching | 378.0 / 398.4 / 281.8 | 123.6 / 83.2 / 59.9 | 254.4 / 198.7 / 170.9 | 118.57 | 0.0 / 1.61 |
| modes-before · recovery | 362.8 / 368.0 / 266.4 | 122.7 / 82.3 / 59.0 | 240.1 / 184.1 / 156.3 | 9.23 | 0.0 / 0.0 |
| modes-before · soak-1 | 367.3 / 374.5 / 270.7 | 123.8 / 83.1 / 59.8 | 243.6 / 187.6 / 159.8 | 112.35 | 0.0 / 0.0 |
| modes-before · soak-4 | 377.8 / 394.4 / 280.9 | 123.8 / 83.3 / 60.0 | 254.0 / 197.7 / 169.9 | 112.85 | 0.0 / 0.12 |
| modes-before · settled | 365.7 / 386.4 / 269.3 | 122.5 / 82.0 / 58.7 | 243.2 / 187.3 / 159.6 | 6.38 | 0.0 / 0.0 |
| modes500 · scroll-Grid | 328.3 / 345.8 / 232.4 | 119.2 / 78.6 / 55.3 | 209.1 / 153.7 / 126.3 | 138.14 | 0.0 / 5.73 |
| modes500 · scroll-Masonry | 344.7 / 352.8 / 249.2 | 121.1 / 80.8 / 57.4 | 223.6 / 168.5 / 141.0 | 124.53 | 0.0 / 0.71 |
| modes500 · scroll-List | 351.7 / 359.2 / 255.8 | 121.3 / 81.0 / 57.7 | 230.4 / 174.8 / 147.4 | 121.2 | 0.0 / 15.57 |
| modes500 · scroll-Gallery | 355.1 / 366.8 / 259.3 | 122.1 / 81.6 / 58.3 | 233.1 / 177.7 / 150.2 | 96.41 | 0.0 / 0.07 |
| modes500 · switching | 388.3 / 415.9 / 291.9 | 122.7 / 82.3 / 59.0 | 265.6 / 209.6 / 181.8 | 128.9 | 0.0 / 2.11 |
| modes500 · recovery | 392.5 / 395.1 / 296.1 | 122.0 / 81.6 / 58.3 | 270.4 / 214.5 / 186.8 | 10.42 | 0.0 / 0.0 |
| modes500 · soak-1 | 396.3 / 402.2 / 299.7 | 122.5 / 81.9 / 58.6 | 273.8 / 217.9 / 190.1 | 107.43 | 0.0 / 0.0 |
| modes500 · soak-4 | 399.4 / 407.9 / 302.6 | 122.6 / 82.2 / 58.9 | 276.8 / 220.4 / 192.6 | 103.69 | 0.0 / 0.07 |
| modes500 · settled | 399.6 / 408.3 / 303.3 | 121.6 / 81.1 / 57.8 | 278.0 / 222.1 / 194.4 | 5.8 | 0.0 / 0.0 |
| modes-repeat · switching | 377.1 / 397.5 / 280.8 | 123.3 / 82.9 / 59.5 | 253.8 / 197.9 / 170.1 | 132.93 | 0.0 / 1.89 |
| modes-repeat · recovery | 361.3 / 363.6 / 265.0 | 122.8 / 82.3 / 59.0 | 238.6 / 182.7 / 154.9 | 13.3 | 0.0 / 0.0 |
| modes-repeat · soak-1 | 369.3 / 381.4 / 273.1 | 123.5 / 83.0 / 59.7 | 245.8 / 190.1 / 162.3 | 111.89 | 0.0 / 0.0 |
| modes-repeat · soak-4 | 378.2 / 381.2 / 281.9 | 123.4 / 83.0 / 59.6 | 254.9 / 198.9 / 171.1 | 108.11 | 0.0 / 0.12 |
| modes-repeat · settled | 356.6 / 377.7 / 260.3 | 122.7 / 82.2 / 58.9 | 233.9 / 178.1 / 150.3 | 6.63 | 0.0 / 0.0 |
| import-before · import | 342.5 / 355.7 / 246.7 | 129.0 / 88.5 / 65.2 | 213.5 / 158.2 / 130.7 | 152.89 | 0.0 / 693.82 |
| import-before · recovery | 340.4 / 350.3 / 244.6 | 128.5 / 88.1 / 64.8 | 211.9 / 156.5 / 129.0 | 74.95 | 0.0 / 101.69 |
| import · import | 344.6 / 360.0 / 248.3 | 128.3 / 87.7 / 64.4 | 216.3 / 160.6 / 132.8 | 156.17 | 7.59 / 648.64 |
| import · recovery | 343.3 / 350.4 / 247.0 | 127.6 / 87.1 / 63.8 | 215.7 / 159.8 / 132.1 | 76.89 | 0.0 / 89.47 |
| isolated · duplicate-review | 399.6 / 415.3 / 303.0 | 139.3 / 98.8 / 75.5 | 260.3 / 204.2 / 176.4 | 126.92 | 0.0 / 2.86 |
| isolated · color-recovery | 384.4 / 390.9 / 288.0 | 139.6 / 99.1 / 75.8 | 244.8 / 188.9 / 161.2 | 4.3 | 0.0 / 0.0 |
| background · rapid | 371.8 / 390.0 / 275.9 | 134.1 / 93.7 / 70.4 | 237.6 / 182.3 / 154.9 | 175.57 | 0.0 / 518.99 |
| background · switch800 | 401.4 / 410.7 / 305.9 | 143.9 / 103.6 / 80.3 | 257.6 / 202.3 / 174.8 | 173.51 | 0.0 / 86.27 |
| background · recovery | 380.6 / 394.7 / 284.7 | 142.5 / 102.1 / 78.8 | 238.1 / 182.6 / 155.2 | 43.97 | 0.0 / 123.04 |
| large-before · playing Cinema2160.mp4 | 663.6 / 767.3 / 565.0 | 128.3 / 86.4 / 61.9 | 535.3 / 478.5 / 450.3 | 142.91 | 0.0 / 28.37 |
| large-before · recovery | 441.0 / 560.8 / 342.5 | 127.8 / 86.0 / 61.5 | 313.2 / 256.5 / 228.3 | 0.54 | 0.0 / 0.0 |
| large · playing Cinema2160.mp4 | 666.3 / 720.0 / 568.4 | 129.0 / 86.7 / 61.6 | 537.3 / 481.7 / 453.5 | 148.01 | 0.0 / 24.36 |
| large · recovery | 439.5 / 560.7 / 340.5 | 128.6 / 86.3 / 61.3 | 310.9 / 254.2 / 226.0 | 0.54 | 0.0 / 0.0 |
| media-repeat · media-settled-0 | 446.7 / 566.8 / 348.2 | 128.4 / 86.6 / 62.0 | 318.3 / 261.6 / 233.4 | 0.31 | 0.0 / 0.0 |
| media-repeat · media-settled-1 | 439.7 / 560.0 / 341.2 | 128.3 / 86.5 / 62.0 | 311.4 / 254.7 / 226.5 | 0.72 | 0.0 / 0.0 |
| media-repeat · media-settled-2 | 429.7 / 547.2 / 331.3 | 128.4 / 86.6 / 62.0 | 301.4 / 244.7 / 216.5 | 0.61 | 0.0 / 0.0 |
| media-repeat · recovery | 397.5 / 426.3 / 299.0 | 128.4 / 86.6 / 62.0 | 269.1 / 212.4 / 184.2 | 0.47 | 0.0 / 0.0 |

## Concurrency and indexing

| Workload | Phase 9 | Phase 9.1 |
|---|---|---|
| Picker p50 / p95, ms | 33 / 70 | 24 / 56 |
| Cached palette p50 / p95, ms | 61 / 108 | 64 / 105 |
| Search latency, ms | 114 | 104 |
| Group and open review, ms | 553 | 520 |
| 120 review frames p50 / p95, ms | 24 / 42 | 23 / 45 |
| Indexing frames p50 / p95, ms | 16 / 30 | 16 / 28 |
