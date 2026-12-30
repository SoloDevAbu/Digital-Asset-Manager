# English OCR quality and cost

On ten English fixtures, version 2 reduced character errors from **73 to 1 out of 1,496**. Enlarging small text adds work. Median time for the batch rose from **1.87 to 4.55 seconds**. The [English package](local-ai.md#packages-and-privacy) is unchanged.

## Recognition quality

The [offline tests](../tests/ocr.spec.ts) draw eight images in Liberation Sans and capture two Chromium screenshots of an export dialog with controls and dividers. Character error rate divides total insertions, deletions and substitutions by total reference characters after folding whitespace. Case, digits and punctuation count. All three runs of each version produced the same counts.

| Fixture | Characters | Phase 14 errors | Version 2 errors |
| --- | ---: | ---: | ---: |
| Project overview, 15 px | 151 | 1 | 0 |
| Storage preferences, 10 px | 143 | 5 | 0 |
| Dark workspace, 13 px | 130 | 0 | 0 |
| Low contrast, 12 px | 120 | 0 | 0 |
| Payment history, 9 px | 145 | 18 | 1 |
| Dark timeline, 10 px | 129 | 2 | 0 |
| Faded receipt, 11 px | 131 | 7 | 0 |
| Delivery report, 22 px | 301 | 0 | 0 |
| Light dialog | 123 | 24 | 0 |
| Dark dialog | 123 | 16 | 0 |
| **Total** | **1,496** | **73 (4.88%)** | **1 (0.067%)** |

The remaining error was “Invoece” for “Invoice”. The six-page PDF alternated embedded text with scans. Both readers produced the exact expected text using one model load, including the three pages where embedded text took precedence over a different raster. This small, controlled sample leaves accuracy on other fonts, photographs, handwriting and damaged documents unknown.

## Isolated browser profile

Three interleaved runs per build used offline Chromium 156 on a shared Linux x86-64 AMD EPYC 9V74 host with a four-CPU quota. The baseline used the Phase 14 reader from `41b6df9`. Each trial launched Chromium afresh and used separate pages for the two workloads. Times are medians with observed ranges in milliseconds.

| Workload | Phase 14 | Version 2 |
| --- | ---: | ---: |
| First image including worker and model startup | 882 (787–1,189) | 1,638 (1,362–1,683) |
| Remaining nine images with the same worker | 992 (984–1,090) | 2,908 (2,214–3,622) |
| All ten images | 1,874 (1,771–2,279) | 4,546 (3,576–5,305) |
| Mixed PDF including startup | 1,495 (1,269–1,666) | 2,157 (1,520–2,866) |

These timings cover the production reader with fixture bytes supplied in memory. They exclude Rust rendering, package verification, IPC, queue delays and SQLite writes. Even the unchanged full-size report took 242 ms versus 392 ms at the median. Shared host load varies, so the comparison cannot isolate the exact cost of preprocessing.

| Median renderer RSS in MiB | Phase 14 peak | Version 2 peak | Phase 14 after disposal | Version 2 after disposal |
| --- | ---: | ---: | ---: | ---: |
| Images | 349 | 327 | 169 | 210 |
| PDF | 343 | 335 | 194 | 196 |

The profiler sampled the largest Chromium renderer’s Linux `VmRSS` every 40 ms throughout each test and took a final reading about 300 ms after cleanup. The figures include page and browser allocations and can miss short peaks. They do not establish a memory saving or measure total native application memory.

## Reader lifecycle

[One indexer](../src/ai/indexer.ts) processes assets serially. The [reader](../src/ai/ocr.ts) creates a Tesseract worker on the first raster that needs recognition. It clears the image after each use and reuses the loaded English model. Clearing an image does not shrink the WebAssembly heap. The reader destroys the client and its worker after 30 seconds without recognition, on error or when the queue drains or stops. A new raster after idle expiry reloads the model.

- **Images.** Rust supplies a render bounded to 2,048 pixels on the long side. Only images up to 1,024 pixels per side and 524,288 pixels total qualify for enlargement. A 128-column sample looks for a dominant background and narrow horizontal bands of ink. Matching images are doubled in each dimension, up to 2,097,152 pixels. Contrast and grayscale apply only when the sample includes both dark and light tones. The original stays unchanged.
- **PDFs.** One PDF.js worker per document streams text in page order. Any embedded letter or digit wins for that page, so even a short header can suppress recognition of a scanned body. Other pages render at up to 3× with a 2,048-pixel long side limit. The reader releases page resources and clears the canvas before sending pixels to Tesseract. It yields to foreground activity between pages. A fully searchable PDF requires no Tesseract model load. Confidence averages nonempty recognized lines only and is absent for embedded text alone.
- **Limits and cancellation.** The reader allows 30 seconds per image and five minutes per PDF, including waits between pages. A PDF may contain at most 100 pages and use at most 64 MiB. Output is limited to 1 MiB of UTF-8 per asset. The reader aborts the active job on timeout or cancellation, terminates any document worker and revokes its URL. A late model response cannot restart a timed-out job.
- **Existing libraries.** [OCR version 2](../src-tauri/src/ai/index.rs) keeps successful version 1 text searchable. The queue retries version 1 failures and skips recorded version 2 failures. Use **Reprocess selected asset** with OCR active to refresh a single result. **Rebuild** also clears the library’s derived vision index and suggestion decisions. Cancellation leaves uncommitted assets eligible for a later run.

## Reproduce

Point `DAM_AI_FIXTURE` to a private directory containing the [verified eng.traineddata](local-ai.md#packages-and-privacy). With a fresh production frontend, run the offline checks with one Playwright worker.

```bash
DAM_AI_FIXTURE=/path/to/fixtures pnpm test:e2e tests/ocr.spec.ts --workers=1
```

All four checks passed on the updated build. They cover the per-image error threshold of less than 10%, a delayed model response after timeout, cancellation between searchable PDF pages without loading Tesseract, and worker reuse followed by idle expiry. Without the fixture, the two recognition checks skip.

For the timing comparison, use the same fixtures against both production builds in isolated directories. Run the image and mixed PDF cases only. Use a real clock and replace the PDF idle expiry check with immediate reader disposal after recognition. Record the baseline errors even where they exceed the current threshold. Sum the rounded per-image durations in each trial before taking medians. For memory sampling, get renderer PIDs from Chromium’s `SystemInfo.getProcessInfo` and read `/proc/<pid>/status`. Run the unchanged tests separately to verify the idle timer and quality threshold.
