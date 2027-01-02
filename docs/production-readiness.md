# Production readiness · Phase 15.3

**Hold commercial release.** The candidate addresses a known database advisory, unsafe recovery edge cases and preview resource ownership. The default Linux 4K path and several performance targets still require work. This review covers the code, test fixtures and builds identified below. It does not certify arbitrary media, physical storage failures, proprietary runtimes or commercial terms.

The [distribution audit](distribution-audit.md) lists the owner checks. Consult the [hardening pull request](https://github.com/SoloDevAbu/Digital-Asset-Manager/pulls?q=is%3Apr+head%3Ahardening%2Fphase-15-3-production-audit) for the final evidence table, installer hashes and runner outcomes at the reviewed revision.

## Decisions and priorities

| Priority | Finding and disposition |
| --- | --- |
| P0 · fixed in candidate | [RUSTSEC-2026-0459](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) affects reading a catalog with a mismatched WAL. Upgraded rusqlite 0.37 to 0.41.1 and libsqlite3-sys 0.35 to 0.39.1 with bundled SQLite 3.54.1. Assert a fixed runtime in migration tests. Keep checked unsigned bindings and propagate progress handler failures. |
| P0 · fixed in candidate | A managed-only proof could accept incomplete libraries whose only surviving visual was a legacy JPEG. Backup, restore and transfer now check preview references including zero and Trash, ownership, paths, lengths and digests. A quick recheck cannot erase a known complete verification failure. |
| P0 · fixed in candidate | An open file lock survived replacement of its directory. A stale task could operate on a newer recovery point or remove an unrelated replacement at a staging path. Revalidate catalog, repository, lock, stage and point identities at critical boundaries. Require the newest verified point for retention. Private stages default to no automatic cleanup unless their identities still match. |
| P1 · unresolved | Repeated 4K H.264 seeks, first visible results on cold filters, scroll pacing, memory and startup. Keep the existing gates. Require sustained, uninstrumented trials on representative Windows, Mac and Linux machines before claiming hardware requirements. |
| P1 · release conditions | Require a clean three-platform workflow on the candidate, demo recovery from an independent drive, and resolve the distribution questions below. A successful installer build alone cannot close these. |
| P2 | Track unmaintained paste and ttf-parser advisories. Recheck available replacements against multilingual and variable-font fixtures. Profile cold FTS joins on slow removable drives and compare WebView memory with GPU accounting on a physical display. |

## Scope and regression controls

- Reviewed [#12](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/12) for query ordering and bounded caches, [#16](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/16) for event-driven canvas rendering, [#19](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/19) for exact AI ranking and playback controls, [#20](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/20) for identity checks and [#21](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/21) for backup and release measurements. Each paired trial uses both builds on the same Cloud runner. Treat all historical comparisons as descriptive.
- Preserved the single active catalog, WAL transactions, revision guards, FTS5 dirty records, count and ordering semantics, exact duplicate protection, bounded INT8 search, delayed optional modules and the existing board renderer. No schema, backup format, CSP, capability or model changes. No inference or model download at startup.
- Recovery processes pending file deletions in groups of 64, checks the digest before removing bytes and restricts interrupted staging cleanup to the expected random filename alphabet. Tests cover 130 pending rows, preservation of unrelated files, locked catalogs, cancellation, unavailable drives, space limits, permission errors, corrupted inventories and swapped directories. The source-loss test reopens a restored copy after moving the original out of reach. It checks distinct identity, original content, Trash, metadata, boards, recipes and AI records. See [backup and recovery](backup-recovery.md). This simulates failure boundaries, without a physical power cut. Identity checks cannot eliminate every race against a hostile process with write access to the same drive.
- Session changes drop pending thumbnail listeners immediately. Late consumers settle without scheduling work. Double unsubscribe cannot remove a replacement request. Preview leases must match both library and asset before display. Audio play interruption no longer reports a codec failure after pause or disposal. The 192-bar waveform updates only when the displayed progress or peaks change. Linux checks cancellation and a whole-header deadline between reads, and cancellation between partial writes. Existing socket timeouts and token, route and host checks remain.
- Thumbnail remounts previously regenerated identical inline URLs on every transition from zero leases. Preserve only strings for images up to 16 KiB within the existing 64 KiB minimum charge, including bytes and base64 expansion even for two-byte strings. Larger inline strings and Blob URLs still release at the last unmount. The 16 KiB and 32 KiB boundaries are tested. There is no new cache tier.
- An alternating Chromium 156 microbenchmark ran both revisions on 282 cached thumbnails from the fixture, 274 small enough to reuse. After two warm-up batches, 30 batches of 2,820 acquire/release pairs each took **37.8 → 16.3 ms median**, **64.5 → 40.2 ms p95**, **111.8 → 178.7 ms worst**. Both had 282 initial reads and 90,240 hits including warm-up, with equal aggregate URL length. This isolates JS lease construction with simulated IPC during other verification. The slower maximum and different WebView engines preclude inferring a display rate improvement.

## Security and privacy evidence

- The main window retains listen, unlisten and fullscreen permissions. Production CSP restricts connections to the app and its IPC and preview schemes. Linux media uses a short-lived loopback lease. Open, stream and revoke tests include invalid tokens and ranges. SVG uses rasterized output. Tests cover malformed image containers, cancellation, invalid fonts, bounded decompression, embedded metadata including hidden GPS, and offline PDF, image and media rendering. Parser tests sample known cases and cannot guarantee safety of all binary inputs.
- The separate Native Messaging host retains the extension identity check, bounded messages, single queued command, transfer timeout and cleanup. MV3 uses activeTab and optional origin grants. The desktop validates capture session and destinations. Watchers use bounded notifications. Tests cover stale capture, attribution, outgoing copies, watch bursts and recovery, explicit clipboard actions, archive boundaries and original bytes. Test actual OS clipboard and drag recipients on clean devices. No new outbound endpoints, private content logging, cloud inference or credentials.
- AI downloads remain explicit with pinned sizes and SHA-256. The isolated CPU subprocess and OCR worker have cancellation and idle cleanup. Tests include stale work, interruption, offline installation, model removal and search scoping. The 500K vector test is synthetic. The small real retrieval fixture cannot establish general accuracy.
- pnpm audit found no known vulnerabilities. cargo-audit 0.23.0 with RustSec database 013a20c (1,726 advisories) reported zero vulnerabilities in both updated locks. The yanked field-offset version was replaced by 0.3.8. Two maintenance warnings remain in the desktop graph. Repeat these time-sensitive checks on the shipping revision.
- [Inventory](distribution-inventory.csv) and [notice generation](../scripts/distribution-audit.py) cover 670 rows, including 416 Rust package versions, 38 npm packages, 201 copied resources, artwork, optional models and native inputs. The five notice files must travel with the app. The [production gate](../scripts/check-production.mjs) checks CSP, capabilities, bundle resource declarations, frontend file types, source maps and known fixture and instrumentation strings in the built renderer and executable. It accepted the previous production executable and rejected the instrumented control. A separate secret scan and platform runtime review are still required.

## Measurements

Linux x64 release probes under Xvfb, WebKitGTK 2.52.6, four CPU quota, separate writable copies from the same immutable fixtures, no model loading for ordinary browsing. The Phase 15.2 probe was retained from #21. Each row launches a new process with fresh settings. First and repeat refer to run order. The OS file cache was left intact. The first series included some overlap with verification jobs. After the Cloud session resumed, a serial comparison reversed the order to check sensitivity to load. Callback intervals do not measure display or GPU presentation.

### 100K photo catalog

Times to grid and initial images are in seconds. RSS and proportional memory are means in MiB for the host and WebView process tree. Peak is browsing RSS. Selection, repeated inspector and frame intervals are milliseconds.

| Trial | Grid / images | Idle CPU % | Idle RSS / PSS | Browse RSS / PSS / peak | Selection / inspector | Callbacks/s | Frame p50 / p95 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15.2 first | 2.948 / 3.363 | 0.92 | 312.3 / 217.0 | 359.4 / 264.2 / 375.2 | 139 / 40 | 54.3 | 16 / 31 / 278 |
| 15.2 repeat | 2.52 / 2.805 | 0.52 | 311.5 / 216.9 | 362.1 / 266.3 / 377.7 | 39.0 / 63 | 46.0 | 17 / 42 / 319 |
| 15.3 first | 3.505 / 3.839 | 1.5 | 311.9 / 217.3 | 353.1 / 258.1 / 379.3 | 69 / 54 | 46.2 | 17 / 41 / 566 |
| 15.3 repeat | 2.714 / 3.054 | 1.73 | 313.8 / 219.2 | 360.9 / 265.8 / 370.7 | 45.0 / 45 | 41.1 | 18 / 50 / 441 |
| 15.3 reverse | 3.384 / 3.725 | 0.81 | 311.0 / 216.4 | 361.9 / 266.4 / 377.7 | 47 / 47 | 51.2 | 17 / 36 / 184 |
| 15.2 reverse | 3.081 / 3.367 | 1.11 | 312.0 / 217.4 | 362.0 / 266.7 / 377.9 | 42 / 45.0 | 56.2 | 16 / 31 / 133 |

The blank window used 243.5 RSS / 151.9 PSS MiB, including 109.3 / 72.1 host and 134.2 / 79.8 WebView. The first 15.3 idle catalog used 123.8 / 84.1 host and 188.1 / 133.2 WebView. This leaves **68.4 RSS / 65.4 PSS MiB** above the blank control. It includes both application work and resulting engine allocations. Even the blank control measured 1.43% CPU. The first two 15.3 idle windows had zero physical read and write deltas at sampler resolution. After the scrolling cycles they averaged 378.5 and 374.5 MiB RSS in the final sampling segment. These short observations cannot establish absence of leaks.

### 500K discovery

Visible results include typing delay, IPC and rendering. Timings in ms are p50 / p95 across 36 text, 24 combined and 12 suggestion trials. The final column separates the instrumented invoke-to-response interval across all queries. It includes more than SQLite execution.

| Trial | Text | Combined | Tag suggestions | Invoke to response |
| --- | ---: | ---: | ---: | ---: |
| 15.3 first | 189 / 435 | 173.0 / 1182 | 112 / 339 | 23.0 / 84.0 |
| 15.3 reverse | 124 / 234.0 | 119 / 654 | 87.0 / 145 | 14 / 47.0 |
| 15.2 reverse | 121.0 / 243 | 119 / 636 | 78 / 127.0 | 15 / 98.0 |

The previous [#21](https://github.com/SoloDevAbu/Digital-Asset-Manager/pull/21) report included 2.428 s startup, 312.3 / 363.1 MiB idle / browsing RSS, 32.7 callbacks/s on the 500K grid and 42 during imports. Its 500K text, combined and tag p50 results were 96, 94 and 59 ms. Rerunning that revision also missed the original search and startup targets. The serial pair shows comparable text and combined medians with high tails. For example the first text-plus-rating result took 819 ms in 15.3 and 919 ms in 15.2. Cached ordering does not remove first-use candidate generation and sorting. Preserve deterministic filters and bounded snapshots.

The candidate was slower to launch and scrolled more slowly in both orders. In the serial pair, startup CPU time changed from 1.32 to 1.36 s in the host and 1.20 to 1.38 s in WebKit. The first browsing segment consumed 3.39 → 4.48 host CPU seconds and 7.92 → 8.70 WebView CPU seconds. At the final sampling segment host RSS was essentially unchanged (135.0 → 135.1 MiB), while WebView RSS rose from 244.6 to 253.7 MiB. Inline thumbnail strings can now stay resident within the charged budget. The original thumbnails on disk totaled about 2.25 MiB across 282 files. Neither that size nor the isolated remount test explains the full difference. Treat the slowdown and post-scroll memory difference as open risks. Inspect frame scheduling and decoded image lifetimes on device before attributing the difference to a specific component.

### Backend release workloads

Same optimized serial test suite as #21. Elapsed times are observations from shared hardware. Higher throughput or lower latency across runs does not isolate a code change.

| Backend workload | Phase 15.2 | Phase 15.3 |
| --- | ---: | ---: |
| Synthetic 500K INT8 median, ms | 176.8 | 162.3 |
| 20K board patch p50 / p95, ms | 0.069 / 3.868 | 0.064 / 2.117 |
| 10K import / duplicate pass, s | 7.12 / 4.36 | 6.25 / 4.06 |
| 100K registered switch p50 / p95, ms | 5.87 / 18.24 | 4.59 / 21.73 |
| 500K registered switch p50 / p95, ms | 5.47 / 8.23 | 4.94 / 9.49 |
| 500K copy / relocate, s | 10.36 / 7.57 | 5.32 / 6.51 |
| 500K grouping 7 / 12 bits, s | 2.19 / 5.47 | 2.71 / 5.45 |
| 100K rename preview / apply / undo, s | 0.806 / 3.00 / 3.87 | 0.896 / 2.95 / 4.00 |
| Verified export, MiB/s | 432.6 | 298.1 |
| 100K full / incremental / restore, s | 2.78 / 1.50 / 3.55 | 2.51 / 1.76 / 3.23 |
| 500K full / incremental / restore, s | 8.94 / 8.07 / 12.37 | 6.99 / 8.85 / 12.78 |

The 500K snapshot had 132 generated JPEG originals (232,410,257 bytes), then one additional image. Catalog size is simulated. The incremental point added 277,295,575 bytes for a 509,705,832-byte logical backup. Peak process RSS during the three operations was 204.7 MiB. The full and incremental runs used 99% and 103% of one core including concurrent reading. The concurrent 80-row backend page timings were 0.47 / 1.01 ms and 0.55 / 2.62 ms p50 / p95, excluding WebView rendering. The 500K restore verified 133 real JPEGs at 17.35 MiB/s. Live disk and fsync costs varied. Three isolated repeats of the unchanged 256 MiB export test measured 280.3, 302.0 and 100.2 MiB/s. Treat the historical delta as unresolved and compare the two binaries on the same storage before assigning a cause.

All ten serial release tests passed. The separate release AI run passed 15 tests with verified local packages. The vector profile ran in the serial suite. Real FP32 and compact paired embeddings had cosines 0.99993 and 0.99994. Real text-to-image and image-to-text top-one were 6/6 on the small smoke set in both directions. The 500K INT8 test used 293,306,368 vector bytes. No model was included in the default app.

### Media and platform limitations

The [decoder control](ai-media-control.md) reproduced the 4K failure without the app. The desktop passed 1080p at 1,550 ms. At 2160p the default check returned false after 4,005 ms. WebKit raised seeked at 4,239 ms. With the isolated libav plugin the same desktop release passed **three** unchanged 2160p tests at 2,838, 2,493 and 2,736 ms. Successive post-close intervals averaged 454.1, 451.1 and 448.2 MiB RSS. The final 15 s recovery averaged 434.3 RSS / 335.1 PSS MiB and peaked at 445.8 RSS. High residual memory remains after playback. The three cycles showed no monotonic increase. These results cannot establish long-term stability or actual audio output. The alternative plugin was used only during testing.

## Verification and limits

- The Linux candidate passed TypeScript and the production frontend build, 81 Vitest cases, rustfmt, 133 app and 16 fixture-target debug cases, and the separate connector test. The native test verified the 1K library, import, duplicate prevention, Trash, backup, restored registration, font cleanup, board and derived editing workflow. Recovery initially exceeded the selector wait while compiling other targets. The same binary passed in isolation without a deadline change. One interrupted benchmark lost its stdout pipe during workspace suspension. Exclude that incomplete measurement and keep the completed replacement run.
- All 55 Playwright interactions passed with real local English OCR and the extended large-board export check enabled. Browser tests use a bridge for desktop actions. The Linux connector adapter used real host and Rust import code with simulated browser calls. Native Messaging, installer and platform outcomes are tracked in the PR against the exact revision. Isolated test adapters do not establish end-user browser policy or store compatibility.
- Production package checks must use the uninstrumented executable. CI builds one frontend per job and retains its digest through the native and release probes. Require all three independent desktop jobs including installer re-download, byte comparison and macOS image verification. Instrumented builds must never ship.

## Owner actions before Phase 15.4

1. Resolve the [distribution review](distribution-audit.md) for exact installers, Evergreen runtime and installer tools, Apple terms, codec and patent exposure, artwork provenance, third-party notices and corresponding source access. Archive the reviewed source versions. Repeat dependency checks immediately before packaging.
2. Exercise the same four-second UHD seek, idle and browsing memory, offline startup, cold search and the large board on release hardware, including 8 GB machines and actual audio output. Record OS, decoder and GPU configuration. Define supported codec combinations from those results.
3. Rehearse source-loss restoration and retention from an independent verified copy on each supported filesystem. Test shutdown and reattachment with customer-sized data. Require a clean supported platform matrix before distribution.

## Rollback

Keep all recovery points, especially any marked damaged or incomplete. Stop work, close the library, and preserve the full directory and sidecars. Revert the hardening changes on a separate branch, rebuild and rerun the three target jobs. Catalog schema 12 and repository formats are unchanged. Do not distribute a rollback that reintroduces the SQLite advisory. Prefer a forward patch retaining the SQLite fix. If a transfer outcome is uncertain, inspect both locations and verify the backup in full. Restore into an empty location with a new identity. Never manually discard a WAL, overwrite the active library or prune a backup to work around verification.
