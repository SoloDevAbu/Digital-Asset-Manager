# Phase 12.1 canvas measurements

This comparison uses the merged Phase 12 release sources (PR #15) and the optimized build in the same Linux x64 Cloud environment. Both use a production Vite build, Rust release with custom-protocol and bench-ui, WebKitGTK under Xvfb and separate writable copies of the same 100K library. The extended comparison adds the same probe to both builds. The CPU model here was AMD EPYC 9V74 with a four-core quota. Host contention and filesystem cache vary. Results are measurements of this environment, not a guarantee for a physical display, Windows or macOS. GPU counters were unavailable.

## What changed

- The old camera path sorted an RBush search and replayed Canvas 2D drawing on every input frame. One overscanned surface now supports bounded camera reprojection with a final exact paint. Spatial and selection caches avoid repeat sorting and bounds work. Hit tests keep the highest intersecting layer. Moving a selection queries its translated viewport until committing the entire group. Non-geometric edits can reuse spatial entries. Text reuses measured lines. The minimap was already cached.
- The existing single canvas avoids a second full-resolution layer. Partial redraw would require replaying overlapping translucent layers and outlying controls. Tiled output would complicate rotated frames, antialiasing and text at seams. We retained full paints when needed, one bounded export surface and the existing image tiers. The new overscan costs some pixels. It yields to high DPI resolution. During small zoom changes a retained image can be briefly rescaled. Exact repaint, hit testing and export use world coordinates.
- Leases now end on cancellation and library disposal. Large tiers and font leases leave the board cache offscreen. Long exports share the existing budget, briefly yield between draws and release their backing store before IPC. The native chooser, validated destination, disk checks, staged writes and digest verification are unchanged.
- Rust assembles a validated open response row by row, avoiding a second complete tree of objects. The writer tracks immutable edit references, coalesces changes across failures and sends only ID and coordinates for eligible large moves. Unchanged closes can skip rendering and writing a cover. No schema, dependency, CSP, import, image quality or history-limit changes. See [moodboards](moodboards.md) for the exact limits and reproduction commands.

## Interpreting the tables

Values read **Phase 12 → Phase 12.1**. Times use milliseconds. Opening starts on card click and ends at the first canvas frame. It includes UI and IPC but does not wait for every image. The first open follows fixture creation. It is cold for the workspace, not a flushed OS cache. Reopen follows an explicit close. Each row represents one run of 180 synthetic wheel events, including cursor-centered zoom. Frame intervals measure WebView callbacks, not monitor refresh or GPU presentation. Key feedback spans dispatch through two frame callbacks. The continuing targets are approximately 16.7 ms per frame and below 50 ms selection feedback.

The full sequence starts at the last wheel frame and includes select-all, keyboard movement, undo, redo and autosave. The extended run adds four more undo/redo cycles and resource settling. Remaining save wait begins after the first redo and includes any remaining debounce and polling delay. The original standard run did not record this subinterval. The standard benchmark and its one-second assertion of no additional canvas frames are retained.

CPU is percent of one logical CPU. Memory uses MiB across the application tree sampled by scripts/measure.py. RSS double-counts shared mappings. PSS apportions shared pages. Each phase includes creation, opening, actions, waiting and reopening. The extended 20K import case overlaps import of 1,024 files. The final spread case includes eight additional reopenings. Recovery samples the first 15 seconds after closing the workspace, including cleanup. It is not the application's steady idle measurement. See the [fixture instructions](moodboards.md#canvas-performance-and-recovery).

### Standard navigation

| Board | First / reopen ms | Frame p50 / p95 / max ms | Select all ms |
|---|---:|---:|---:|
| board-100 | 178/82 → 140/62.0 | 27/44/59 → 26/42/299 | 94.0 → 64.0 |
| board-1000 | 127/81 → 142/87.0 | 27/37/58 → 25/39/85 | 66.0 → 71 |
| board-5000 | 160/146 → 169/448 | 26/37/48 → 28/52/283 | 95 → 66 |
| board-10000 | 288/277 → 308/194.0 | 30/47/60 → 28/48/170 | 67 → 94 |

| Board | Move ms | Undo ms | Redo ms | Remaining save wait ms | Full sequence ms |
|---|---:|---:|---:|---:|---:|
| board-100 | 60.0 → 96 | 55.0 → 67 | 50 → 59.0 | — → 325 | 641 → 612 |
| board-1000 | 85.0 → 79 | 63.0 → 72 | 59 → 66.0 | — → 391.0 | 659.0 → 679 |
| board-5000 | 97 → 83.0 | 77 → 74.0 | 75 → 62 | — → 405 | 869 → 690 |
| board-10000 | 70 → 95 | 83 → 97 | 68.0 → 112 | — → 439 | 860 → 838 |

| Board | CPU % | Mean RSS | Peak RSS | Mean PSS | Writes MiB |
|---|---:|---:|---:|---:|---:|
| board-100 | 86.0 → 87.3 | 326.7 → 321.6 | 344.0 → 335.5 | 218.3 → 213.1 | 0.1 → 0.1 |
| board-1000 | 83.9 → 85.5 | 344.1 → 334.8 | 359.4 → 342.2 | 235.4 → 225.9 | 0.6 → 0.5 |
| board-5000 | 74.0 → 83.9 | 381.2 → 366.5 | 391.2 → 380.3 | 272.6 → 257.8 | 2.5 → 2.2 |
| board-10000 | 74.0 → 71.2 | 450.7 → 414.8 | 472.9 → 431.3 | 342.1 → 306.2 | 4.7 → 4.1 |
| 15 s recovery | 0.5 → 0.7 | 440.1 → 383.7 | 473.3 → 398.6 | 331.5 → 275.1 | 0.0 → 0.0 |

| Board | Host RSS / PSS | WebView and helpers RSS / PSS |
|---|---:|---:|
| board-100 | 118.2/70.9 → 118.7/71.2 | 208.5/147.4 → 202.9/141.8 |
| board-1000 | 123.7/76.2 → 123.3/75.7 | 220.4/159.2 → 211.6/150.2 |
| board-5000 | 148.4/101.0 → 141.8/94.4 | 232.8/171.6 → 224.6/163.4 |
| board-10000 | 209.3/161.8 → 168.7/121.1 | 241.4/180.3 → 246.1/185.0 |
| 15 s recovery | 206.4/159.0 → 143.0/95.6 | 233.7/172.5 → 240.7/179.6 |

### Extended workloads

| Board | First / reopen ms | Frame p50 / p95 / max ms | Select all ms |
|---|---:|---:|---:|
| import-20000 | 758/409.0 → 1453/461 | 32/53/130 → 36/68/300 | 116 → 154.0 |
| photos-100 | 96/64 → 90/62 | 34/52/100 → 27/55/326 | 72 → 276 |
| specimens-1000 | 112/125 → 99/113 | 53/147/312 → 25/79/297 | 86 → 89.0 |
| references-5000 | 430/217.0 → 201.0/185 | 50/106/188 → 29/76/289 | 90 → 90 |
| overlap-10000 | 445.0/355 → 373/913 | 124/202/307 → 32/164/406 | 171 → 203.0 |
| spread-20000 | 622/630 → 488/447 | 22/34/100 → 29/58/391 | 128 → 89 |

| Board | Move ms | Undo ms | Redo ms | Remaining save wait ms | Full sequence ms |
|---|---:|---:|---:|---:|---:|
| import-20000 | 105 → 218.0 | 97 → 139.0 | 72 → 172 | 795.0 → 838 | 3319 → 3320 |
| photos-100 | 56 → 74 | 80 → 95 | 145 → 91 | 301 → 322.0 | 2248 → 2448 |
| specimens-1000 | 105 → 98 | 89.0 → 60 | 79.0 → 77 | 391 → 374 | 2725.0 → 2505 |
| references-5000 | 90 → 110 | 81 → 127 | 72 → 89 | 492 → 445 | 2807 → 2650 |
| overlap-10000 | 157.0 → 258 | 177.0 → 170.0 | 149 → 214.0 | 567 → 563 | 3928 → 6453 |
| spread-20000 | 199 → 289 | 187 → 139 | 217 → 116 | 978 → 841 | 4595.0 → 4030.0 |

| Board | CPU % | Mean RSS | Peak RSS | Mean PSS | Writes MiB |
|---|---:|---:|---:|---:|---:|
| import-20000 | 82.7 → 92.3 | 466.8 → 437.4 | 627.4 → 513.1 | 358.1 → 328.8 | 147.7 → 146.3 |
| photos-100 | 86.6 → 89.0 | 564.8 → 479.1 | 607.4 → 488.6 | 455.8 → 369.9 | 1.3 → 1.5 |
| specimens-1000 | 89.4 → 90.9 | 426.2 → 473.3 | 484.8 → 497.8 | 316.7 → 363.9 | 0.9 → 1.8 |
| references-5000 | 99.2 → 96.3 | 438.9 → 472.5 | 501.6 → 522.4 | 329.6 → 363.3 | 12.0 → 7.0 |
| overlap-10000 | 94.5 → 106.9 | 476.8 → 468.1 | 547.7 → 511.6 | 367.5 → 359.0 | 17.6 → 30.2 |
| spread-20000 | 77.1 → 76.3 | 642.7 → 519.2 | 764.5 → 649.3 | 533.3 → 409.9 | 25.8 → 21.9 |
| 15 s recovery | 3.6 → 2.6 | 586.9 → 536.2 | 761.2 → 572.1 | 477.7 → 427.0 | 0.0 → 0.0 |

| Board | Host RSS / PSS | WebView and helpers RSS / PSS |
|---|---:|---:|
| import-20000 | 232.3/184.8 → 205.5/158.1 | 234.5/173.2 → 231.9/170.8 |
| photos-100 | 255.4/207.9 → 151.8/104.3 | 309.3/247.9 → 327.3/265.6 |
| specimens-1000 | 159.0/111.2 → 133.9/86.4 | 267.2/205.5 → 339.4/277.5 |
| references-5000 | 163.6/116.1 → 150.3/102.6 | 275.3/213.5 → 322.1/260.6 |
| overlap-10000 | 193.1/145.5 → 167.6/120.1 | 283.7/222.0 → 300.5/238.9 |
| spread-20000 | 317.8/270.1 → 214.1/166.6 | 325.0/263.2 → 305.1/243.3 |
| 15 s recovery | 319.4/271.9 → 183.8/136.3 | 267.5/205.8 → 352.5/290.7 |


### Variability and the scheduling change

The first optimized run still repainted on media completion. Its native dense overlap median regressed from 124 to 157 ms. A second back-to-back pair showed how much even the unmodified build could vary. Below are the frame p50/p95/worst values for all standard trials. The first and repeat candidate builds predate the final media queue adjustment. No observations were dropped.

| Items | Phase 12 | First candidate | Phase 12 repeat | Candidate repeat | Final |
|---|---:|---:|---:|---:|---:|
| 100 | 27/44/59 | 27/47/459 | 34/53/397 | 26/43/92 | 26/42/299 |
| 1000 | 27/37/58 | 31/73/372 | 40/62/210 | 25/43/264 | 25/39/85 |
| 5000 | 26/37/48 | 31/62/93 | 30/47/263 | 27/46/140 | 28/52/283 |
| 10000 | 30/47/60 | 27/44/321 | 29/53/396 | 22/35/309 | 28/48/170 |

The original build also recorded frame peaks up to 397 ms on repeat. Input dispatch, scheduling, WebView rasterization and composition contribute to frame time. Even when the JS callback is short, software rendering can stall. The extended workload below isolates cases where completing previews could invalidate the camera surface. The queue now advances without waiting for a full paint and defers media-only invalidation while the camera moves.

| Board | Phase 12 | First candidate | Final |
|---|---:|---:|---:|
| import | 32/53/130 | 31/51/122 | 36/68/300 |
| photos | 34/52/100 | 28/56/441 | 27/55/326 |
| specimens | 53/147/312 | 29/91/475 | 25/79/297 |
| references | 50/106/188 | 36/68/610 | 29/76/289 |
| overlap | 124/202/307 | 157/294/391 | 32/164/406 |
| spread | 22/34/100 | 30/49/145 | 29/58/391 |

## Save and open costs

Median of three isolated runs of the same optimized Rust test binary, using a new SQLite library each time. The full and coordinate-only operations move the same notes out and back. Payload sizes include the request. The direct open time includes SQLite reads, item validation, reference resolution, updating the open date and emitting JSON. These are backend times without WebView delivery or React. Both paths preserve the resulting objects exactly.

| Items | Direct open ms | Full save ms | Move save ms | Full bytes | Move bytes |
|---:|---:|---:|---:|---:|---:|
| 100 | 0.2 | 0.81 | 0.54 | 11557 | 1879 |
| 1000 | 2.78 | 9.76 | 5.59 | 119543 | 21665 |
| 5000 | 9.85 | 51.92 | 28.31 | 609703 | 115825 |
| 10000 | 18.94 | 80.47 | 58.81 | 1227103 | 238225 |
| 20000 | 40.38 | 172.18 | 112.52 | 2482503 | 493625 |

## Export

Matched, sequential offline Chromium runs of the 10,012-object fixture at 3,712 × 2,464. Milliseconds from the save click through encoding, mocked IPC capture and closing the panel. PDF uses the JPEG raster. Native wrapping and disk publication are separate. Each scope has identical visual bounds by design.

| Scope | Output | Phase 12 ms | Phase 12.1 ms |
|---|---|---:|---:|
| all | PNG | 2263 | 1939 |
| all | JPG | 1377 | 654 |
| all | PDF | 952 | 617 |
| selection | PNG | 974 | 1459 |
| selection | JPG | 982 | 1090 |
| selection | PDF | 1337 | 1079 |
| frame | PNG | 1652 | 1308 |
| frame | JPG | 993 | 539 |
| frame | PDF | 1059 | 974 |

The baseline Chromium tree peaked at 842.0 MiB RSS with 21.43 sampled CPU seconds.
The optimized Chromium tree peaked at 848.4 MiB RSS with 19.46 sampled CPU seconds.

Sampling includes browser startup, the page and its helpers at approximately 100 ms intervals. Shared mappings count in each process. Chromium blocked proportional memory reads. All nine stress rasters were byte-identical across builds. The standard composition also matched the prior PNG, JPEG and single-page PDF byte for byte. Timings are individual samples, sensitive to browser scheduling. Yielding during large draws can increase wall time.

## Repeated closure

Forty 5K-object open, navigation, select-all and close cycles in offline Chromium. Each sample follows forced garbage collection. Heap is JS bytes, separate from WebKit process memory.

| Cycle | Phase 12 heap | Phase 12.1 heap | DOM nodes before → after | Listeners before → after |
|---:|---:|---:|---:|---:|
| 5 | 7762396 | 7854376 | 3798 → 3708 | 390 → 390 |
| 10 | 7947152 | 8015968 | 3888 → 3708 | 390 → 390 |
| 15 | 7990548 | 8091936 | 3978 → 3708 | 390 → 390 |
| 20 | 8026616 | 8124156 | 4068 → 3708 | 390 → 390 |
| 25 | 8060400 | 8173312 | 4158 → 3708 | 390 → 390 |
| 30 | 8096888 | 8194572 | 4248 → 3708 | 390 → 390 |
| 35 | 8132024 | 8224500 | 4338 → 3708 | 390 → 390 |
| 40 | 8179324 | 8271872 | 4428 → 3708 | 390 → 390 |

Detached-node inspection found three extra IMG elements per close. A heap snapshot traced them to Blink’s viewport listener and document media-query matcher. An isolated 20-image reproducer retained 120 nodes when clearing src. Empty alt, hiding and explicit dimensions did not help. Retiring to a single valid local pixel avoids the broken-image subtree. The new run ended without those detached images. Heap variation and operating-system allocator retention remain observable. This finite test cannot establish a permanent memory bound.

## Findings and limits

- The largest improvement was dense overlap. Median frame time fell from 124 to 32 ms. On mixed references it fell from 50 to 29 ms. The extended run including import, history, repeated closure and recovery took 156.26 seconds before and 137.69 seconds after. The two standard runs took 66.20 and 67.57 seconds. This is not a universal speedup.
- The dense tail still reached 164 ms at p95 and 406 ms worst. The first open during import rose from 758 to 1,453 ms. The sparse spread median rose from 22 to 29 ms and the import median from 32 to 36 ms. Transforming a retained surface can still require browser composition. Dense overlap also spends longer settling after edits as newly visible media arrive. The 6,453 ms extended overlap sequence includes a 563 ms first save wait, repeated history and the stability check. Treat selection and worst frames as open issues. No native case hit both 60 Hz and sub-50 ms select-all.
- In a separate isolated Chromium diagnostic, the standard 10K scene went from 180 full paints to 14 in the first candidate. Its median camera callback dropped from 1.9 to 0.2 ms. In the dense case the callback dropped from 13 to 0.2 ms, with intervals of 66.7 and 16.7 ms respectively. The final queue build also recorded 0.2 ms median callbacks during parallel checks. Its loaded frame times are not comparable to those isolated runs. The callback excludes work deferred by the browser. This explains why reducing JS cost does not guarantee smooth display.
- Recovery improved across both native runs with zero measured writes during the recovery windows. The host dropped substantially on spread, but WebView memory increased for references and text. Mean process-tree CPU during overlap rose despite the shorter stage. A 48 MiB resource budget does not constrain browser internals, native allocator high-water marks or the maximum export surface.
- The standard and extended native runs used the queue build before the final missing-reference cover guard. The guard only checks boards with an existing thumbnail to prevent reusing a stale image after Trash or permanent deletion. The closure and export pairs isolate the earlier resource fix before the queue adjustment. The final queue build also passed the raster equality test. Figures are specific to the stated revisions and fixtures.

## Library regression checks

Historical release evidence uses the same workload definitions. The older Phase 12 run had substantial concurrent load. Cross-run differences are not evidence of a canvas effect on browsing. App.tsx retains a dynamic import for boards. No canvas, decoder queue, listener or board cache is started for the ordinary grid. Memory triples below are mean RSS, peak RSS and mean PSS in MiB. Targets retain the original units. CI, media results, recovery trials and installer status are tracked in the pull request.

| Metric | Phase 11 | Phase 12 | Phase 12.1 | Goal |
|---|---:|---:|---:|---:|
| 100K first tile, s | 1.893 | 2.937 | 2.141 | <2 |
| 100K idle CPU, % of one core | 2.24 | 0.72 | 1.41 | <1 |
| Idle reads / writes, MiB | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | ≈0 |
| Idle memory, MiB | 306.4 / 310.0 / 210.7 | 305.6 / 307.5 / 209.6 | 307.1 / 310.0 / 199.1 | <150 MB |
| Selection, ms | 45 | 55 | 52 | <50 |
| First / cached inspector p50, ms | 95 / 44 | 109 / 151 | 106 / 38 | cached <50 |
| Inspector switching memory, MiB | 340.7 / 371.4 / 243.3 | 344.6 / 366.6 / 247.7 | 337.4 / 366.3 / 228.8 | — |
| Post-switch 4 s memory, MiB | 355.0 / 367.6 / 258.7 | 349.3 / 351.7 / 252.6 | 353.5 / 366.1 / 244.8 | — |
| Browsing memory, MiB | 357.5 / 375.6 / 261.0 | 354.9 / 371.1 / 255.8 | 360.4 / 370.2 / 251.9 | <300 MB |
| Last browse cycle memory, MiB | 365.4 / 368.2 / 269.2 | 357.4 / 357.9 / 218.2 | 386.9 / 413.5 / 278.2 | — |
| 100K grid FPS / frame p95 ms | 52.0 / 31.0 | 14.9 / 178.0 | 50.2 / 33.0 | ≈60 FPS |
| 500K grid / masonry / list / gallery FPS | 38.4 / 58.9 / 51.3 / 79.9 | 8.7 / 20.5 / 24.1 / 45.6 | 39.4 / 58.8 / 56.5 / 82.0 | ≈60 |
| Layout frame p95, ms in same order | 40 / 28 / 31 / 18 | 260 / 110 / 91 / 65 | 36 / 22 / 27 / 19 | — |
| Gallery advance / view switch means, ms | 111.9 / 93.6 | 285.6 / 199.7 | 82.6 / 83.5 | — |
| 500K grid DOM nodes | 954 | 959 | 959 | — |
| 500K settled memory, MiB | 370.6 / 371.7 / 274.2 | 367.1 / 370.8 / 270.5 | 357.9 / 368.2 / 249.2 | — |
| 100K folder switch mean, ms | 131.7 | 173.0 | 67.3 | — |
| 500K search p50 / p95, ms | 137 / 552 | 165 / 480 | 117 / 263 | <100 |
| 500K combined filters p50 / p95, ms | 135 / 738 | 175 / 1069 | 132 / 477 | <150 |
| 500K tag suggestions p50 / p95, ms | 85 / 186 | 96 / 196 | 83 / 122 | <50 |
| 500K typing burst p50 / p95, ms | 125 / 322 | 164 / 332 | 105 / 156 | — |
