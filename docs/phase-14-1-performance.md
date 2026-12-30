# Phase 14.1 · Local AI resource controls

[Local AI setup and release commands](local-ai.md) · [Encoder](ai-encoder.md) · [Exact retrieval](ai-retrieval.md) · [OCR](ai-ocr.md) · [4K playback](ai-media-control.md)

## Decision

New installations default to Compact. Existing FP32 installations remain usable, with an explicit offline conversion. Both representations use the same upstream checkpoint, tokenizer and 224-pixel input. CPU inference still uses FP32 arithmetic. Expanding a layer per pass trades CPU time for memory. No executable model code or new runtime dependency is required.

| Package or control | Phase 14 | Phase 14.1 Compact |
|---|---:|---:|
| Official download including tokenizer | 606,516,762 B | 606,516,762 B |
| Installed vision bytes | 606,516,762 | 172,131,957 |
| Offline ZIP including notices, compression level 1 | — | 166,872,327 B |
| English OCR package | 4,113,088 B | 4,113,088 B |
| Linux isolated prototype peak RSS | 599.5 MiB | 213.8 MiB |
| Image index payload | 512 B/image | 512 B/image |

The ZIP is an offline development artifact for this revision. Extract before installation. It is separate from the desktop installer. The upstream download is larger because it remains the trusted origin. Every converted or sideloaded file must match the pinned digest. No model is fetched or initialized during startup.

## Paired inference and quality

The release CPU subprocess received identical RGB buffers and prompt strings via its stdio protocol. [The quality tool](../scripts/ai-quality.py) combines the six licensed Phase 14 photos with 16 generated scenes including light and dark dashboards, similar products in different colors, logos, icons, buildings, typography and landscape illustrations. It quantizes the final image and text vectors for ranking. Tagging compares the original normalized outputs using the same label prompt as the app. This test isolates the model from decoding, SQL and presentation.

| Real inference diagnostic | FP32 | Compact |
|---|---:|---:|
| Correct image at rank 1 / within 5 | 22 / 22 | 22 / 22 |
| Correct category first / within 3 | 15 / 21 | 15 / 21 |
| Positive pairs passing cosine 0.30 | 12 / 22 | 12 / 22 |
| Negative pairs passing cosine 0.30 | 0 / 462 | 0 / 462 |

Mean cosine between paired stored images was 0.999735, minimum 0.999620. One intended match per prompt and a small category set make this a regression test. The threshold missed ten positives. A user should review suggestions and tune the threshold before enabling automatic tagging. The sample cannot establish reliability across a commercial catalog.

On ten English screens and documents the [OCR comparison](ai-ocr.md) reduced errors from 73 to 1 over 1,496 characters. Median time for all ten rose from 1.87 to 4.55 s in Chromium. Small text enlargement has a measurable cost. Searchable PDF pages bypass recognition. Existing successful OCR rows stay valid and can be reprocessed explicitly.

## Search and resource safety

The production path borrows eligible vectors from a single read transaction and keeps up to twice the requested page size in candidate scores. It preserves the previous rounding and ID tie break. The first 8,192 rows can supply a provisional page. SQLite still stores one authoritative copy. The [500K HNSW experiment](ai-retrieval.md) added 299 MB for the graph and missed most true neighbors even with exact reranking of 10,000 candidates. That experiment uses synthetic data and measures index recall separately from real model quality.

The queue holds at most 32 references. It reuses valid inspector renders, skips previous IDs on appends and rewinds for Trash changes. Stale sessions cannot commit an embedding. A single active model child retains the last prompt and label vectors until it exits. Disabling or switching libraries can interrupt a blocked encoder read. WebKit pauses queue advancement during playback and seeking. Image decoding, recognition and inference already underway may finish. The Linux [4K player control](ai-media-control.md) also missed the original four-second deadline. Precise seeking remains required.

For an 8 GB CPU-only machine start with Compact, Low CPU and one index at a time. Keep room for the WebView, originals, WAL and concurrent media. These are operating recommendations based on isolated Linux measurements. Physical 8 GB systems, M1 thermal behavior and native hardware video acceleration need separate validation.

## Paired database controls

Five paired top-80 queries at each size in a fresh 500K SQLite catalog. The vectors are synthetic and the five query magnitudes share a direction. The oracle uses the previous sqlite-vec arithmetic against the same table. Every ordered result and score was checked for equality. These figures exclude model inference, IPC and painting. The original Phase 14 final 500K median was 804 ms.

| Vectors | SQLite growth | Oracle p50 | New p50 | New range | Provisional p50 | Favorites p50 |
|---|---:|---:|---:|---:|---:|---:|
| 10K | 5,865,472 B | 24.71 ms | 7.30 ms | 5.45–13.57 ms | 5.06 ms | 94.19 ms |
| 100K | 58,658,816 B | 216.97 ms | 49.29 ms | 43.71–51.28 ms | 5.12 ms | 107.03 ms |
| 500K | 293,306,368 B | 822.42 ms | 188.52 ms | 184.91–196.47 ms | 3.95 ms | 85.79 ms |

The exact scan met 200 ms on this trial. Processing the 500K membership scope still has a material fixed cost when few vectors exist. The first 8,192 rows can supply a provisional page. The maximum is over just five observations. These timings are not a guarantee for cold disks or other CPUs. The previous 500K vector size is unchanged. OCR, history, suggestions and WAL need additional space.

The independent [HNSW test](ai-retrieval.md) added 298,589,232 bytes and returned only 37.5% recall@10 and 37.2% recall@100 even after reranking 10,000 candidates on its synthetic distribution. Exact ranking preserves model isolation, the filtering guarantees and one source of truth during recovery.

A second run added a fresh SQLite connection per size and checked an independently generated query against the same oracle. The first timer includes connection setup. OS pages can already be cached. The original five trials still run on the original connection.

| Vectors | Reopened / repeat ms | Second five-query median | Oracle median |
|---|---:|---:|---:|
| 10K | 23.34 / 6.94 | 5.73 ms | 18.74 ms |
| 100K | 93.58 / 64.85 | 51.38 ms | 171.23 ms |
| 500K | 260.81 / 280.44 | 206.69 ms | 886.59 ms |

The two 500K five-query medians straddled 200 ms. Across those ten queries, the median was 191.49 ms and the slowest was 273.56 ms. The sub-200 ms target remains inconsistent even before prompt encoding.

## Native release observations

The Linux x64 Debian package measured 17,475,498 bytes, down from 17,482,698. Native smoke, ordinary codec checks and all seven release workloads passed. AVIs were unavailable on this Linux WebKit configuration. The separate repeated 4K seek missed four seconds with AI off. Subsequent steps in an aborted stress run have no result.

On fresh 100K catalogs in Linux Cloud, six imported photos were indexed with vision and English OCR while the WebView scrolled. Time includes the pause and resume check. The Phase 14 control took 27.72 s and peaked at 1,070.9 MiB across the application, child and WebKit processes. Compact took 25.38 s and peaked at 673.4 MiB. Index CPU averaged 130.7% and 138.7% respectively, where 100% is one logical CPU. The two frame medians were both 20 ms. This is one paired workload under virtual display. It does not establish faster sustained indexing.

The combined test's native text-encoding times were 201, 159, 0.006 and 243 ms. The third request reused the second embedding. Ranking six items took 1.6–2.4 ms. The three follow-up submissions through a subsequent WebView frame took 256, 128 and 357 ms. Adding those numbers to the 500K database profile would not be an end-to-end measurement.

## CPU inference in the packaged Linux child

Same 18 predecoded image requests per row. First text includes child startup, file verification and model initialization. Image throughput includes the binary pipe. CPU is percent of one logical CPU. Settled RSS is measured after two idle seconds, before exit. Image classification uses six prompts.

| Binary and model | Threads | First text s | Warm text ms | Images/s | CPU / idle % | Peak RSS / PSS MiB | Settled RSS MiB | Top 1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 14 FP32 | 1 | 1.29 | 40.0 | 4.69 | 98.9 / 0.0 | 637.7 / 636.6 | 637.7 | 6/6 |
| 14 FP32 | 2 | 1.62 | 56.2 | 3.68 | 156.5 / 0.0 | 638.5 / 637.4 | 638.5 | 6/6 |
| 14.1 Compact | 1 | 0.92 | 113.1 | 2.65 | 97.6 / 0.0 | 243.2 / 242.1 | 216.2 | 6/6 |
| 14.1 Compact | 2 | 0.81 | 108.7 | 3.30 | 139.9 / 0.0 | 243.5 / 242.5 | 216.6 | 6/6 |
| 14.1 FP32 | 1 | 3.02 | 65.8 | 4.40 | 98.7 / 0.0 | 637.8 / 636.8 | 637.8 | 6/6 |
| 14.1 FP32 | 2 | 1.75 | 45.3 | 5.93 | 171.0 / 0.0 | 638.6 / 637.5 | 638.6 | 6/6 |

Low CPU on Compact reduced the measured peak by 62%. It also reduced throughput from 4.69 to 2.65 images per second. Balanced Compact reached 3.30. In an earlier pass the Phase 14 two-thread child reached 5.55 images per second. Consecutive timings on shared Cloud hardware can vary considerably. For sustained high throughput and ample memory, keep FP32. The values describe one child with predecoded images. They exclude the app, graphics resources and page cache.

At the 4K stress gate the Phase 14.1 process tree peaked at 676 MiB with AI disabled and 970 MiB with an import backlog and Compact enabled. Playback CPU averaged 155% and 156% respectively. The concurrent run recorded no completed image encodes between the player start and seek report for each of the three media clips. Audio and 1080p seeking passed in both trials. Both missed four seconds at 4K and later advanced past 12 seconds. WebKit retains an active decoder and the recently used model can stay resident for up to 30 seconds.

### Model session expiry

In a separate vision-only run, the app kept the results dialog open. The native processes including the child averaged 332.3 MiB RSS in the first 32 seconds. After the 30-second expiry, native RSS averaged 125.7 MiB and WebKit averaged 211.3 MiB over the next five seconds. Total RSS / PSS averaged 337.0 / 242.1 MiB. The next query succeeded with 1.94 s for process restart, verification and encoding, versus 9 µs for a cached prompt earlier in the session. Disabling AI then left 342.6 MiB RSS and 0.21% CPU. No disk writes were measured in these intervals.

The five-second post-expiry interval still measured 7.41% tree CPU. The sampler recorded 0.20 CPU seconds on the host and 0.25 in WebKit. This includes the open search dialog, instrumented UI and virtual display. The isolated encoder alone recorded zero CPU over two seconds. These observations confirm memory reclamation but do not establish a sub-1% idle guarantee for the full app.

### Pending work and recovery

In the original pending-page plan, the bundled SQLite engine visited assets first and used a temporary B-tree for ordering. On a copy of the 100K grid fixture with generated managed rows, four requests for the first 32 entries took 39.5–69.3 ms. Keeping the managed integer primary key first with a SQLite CROSS JOIN eliminated that sort and took 0.30–0.58 ms. For the empty managed table the same probe fell from 12.2–32.3 ms to 0.18–0.91 ms. This affects queue discovery after activation. It cannot explain several seconds of startup before activation. The regression test checks both the keyset cursor and priority selection plans.

The earlier release run with AI enabled and an empty queue took 5.04 s to first tile, compared with 6.36 s for Phase 14 on the same fixture. Activation completed after first tile in both runs. On the 1K switch probe, 24 library reopens took 545 ms median and 831 ms p95. Mean process-tree RSS rose from 312 MiB to 360 MiB in the 15-second recovery interval. CPU was still 26.46% over that interval. Closing the model worker does not guarantee immediate WebView cleanup.

## Rollback and reproducibility

Disable AI, remove Compact and reinstall FP32 before returning to the Phase 14 binary. Back up the closed library and sidecars before changing builds. Version 1 and 2 vision results are isolated. Reindex after switching or restore a pre-change backup. Removing derived indexes clears suggestion decisions. Accepted tags and original files stay in place. Schema 12 is unchanged.

Use the commands in [development](development.md) and [Local AI](local-ai.md) with isolated writable catalogs and known model roots. Compare process-tree RSS and proportional memory separately, preserve the original timing gates and inspect individual codec records. The pull request records the final packaged and WebView trials, including timing misses and independent installer checks.
