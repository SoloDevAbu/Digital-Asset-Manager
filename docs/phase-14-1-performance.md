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

## Rollback and reproducibility

Disable AI, remove Compact and reinstall FP32 before returning to the Phase 14 binary. Back up the closed library and sidecars before changing builds. Version 1 and 2 vision results are isolated. Reindex after switching or restore a pre-change backup. Removing derived indexes clears suggestion decisions. Accepted tags and original files stay in place. Schema 12 is unchanged.

Use the commands in [development](development.md) and [Local AI](local-ai.md) with isolated writable catalogs and known model roots. Compare process-tree RSS and proportional memory separately, preserve the original timing gates and inspect individual codec records. The pull request records the final packaged and WebView trials, including timing misses and independent installer checks.
