# Managed assets

## Import path

The toolbar and empty view open a shared source chooser. The desktop host uses rfd multi-select dialogs or paths supplied by Tauri drag events. Only the native side chooses the filesystem paths. The webview can request an import by mode. The browser demo has no filesystem access. Native tests substitute an isolated source directory in instrumented builds only.

A task lease prevents simultaneous imports, permanent deletion and library changes. A per-library file lock protects against a second instance. A separate SQLite WAL connection writes import batches. The catalog reader, ratings and favorites stay available during import. A session number guards commands and stale thumbnail responses.

1. WalkDir streams nested directories, skipping hidden entries, symlinks, Windows reparse points and recognized libraries. It holds at most 16 open directories. Selection roots already inside a library are rejected.
2. A synchronous channel holds at most 48 candidate paths. One or two workers read signatures and basic dimensions, check free space with a 16 MiB reserve, then hash and copy each file in 256 KiB chunks. Each worker reuses a single buffer. Signature checks and small raster decodes read the first chunk directly. Larger rasters use a seekable file decoder with the same limits. A worker yields for 1 ms before taking another item while a foreground page read is pending. Completion, cancellation or rejection releases that priority immediately. The app copies original bytes, including embedded metadata. There is no move or source cleanup.
3. At most 12 completed copies wait for the writer. The writer accepts batches of 32, with smaller timed flushes. Only the dedicated import connection sets `temp_store=MEMORY` to avoid spilling SQLite statement journals for index updates. The durable pending records and catalog transactions still use the on-disk WAL. A batch map catches repeats and a unique index on managed.digest catches identical SHA-256 content across the whole library, including Trash. Duplicates can be located from the summary. Copying and hashing together trades temporary disk writes on duplicates for a single sequential payload read on new files.
4. SQLite records pending digests before publishing staged files with no-clobber persistence. The second transaction inserts assets, managed metadata, counts, positions and search rows, advances a monotonic ID and clears those journal entries. The negative preview key points to the managed asset. Positive and zero keys retain legacy preview behavior.
5. The IPC channel coalesces progress at approximately 220 ms intervals. Library refreshes are throttled separately. The panel lists up to 40 errors and 30 duplicate links. A temporary retry file keeps the failed paths outside React and is replaced by the next job or discarded on close. Remaining counts reflect discovered files. Time estimates require discovery to finish and a useful sample.
6. Pause blocks workers at chunk boundaries. Cancellation releases waiting workers, drops uncommitted staging files and leaves committed batches intact. An in-flight commit can finish. On window close the host requests cancellation. Interrupted copies are recovered on the next library open. There is no automatic resumption after a process exits.

## Catalog and file safety

The [second migration](../src-tauri/migrations/002.sql) runs once in a transaction. Back up the entire library before upgrading. An older binary will reject schema 2. The manifest version continues to describe the portable directory layout.

- managed links the asset ID to SHA-256, normalized extension, detected MIME family and preview eligibility. The original name, including case, remains in assets.name. The inspector derives the aspect ratio and reports cache presence. The managed path has the form `originals/ab/ab…hash.ext`. Filesystem operations derive it again from validated components. A future referenced-file table must never grant managed deletion rights.
- Stable negative positions prepend new files. The integer span index tracks live counts in groups of 512 positions. An arbitrary jump reads group counts and seeks directly to the selected group with a skip of at most 511 live rows. Holes left by Trash require no global renumbering. Hourly counts support rolling recent totals with an indexed boundary-hour lookup. The original name positions serve unchanged libraries. After changes, indexed name and filtered views keep one vector of up to one million IDs in Rust. A revision change invalidates it. Very broad filtered views incur materialization cost.
- Active search rowids equal the added position plus one. Moving to Trash transfers search text and prior positions to the archived FTS5 table, updates section counts, removes active positions and preserves the original, rating and favorite. Restore reverses those changes. Legacy items already in Trash at migration receive a new position on restore.
- Permanent deletion requires confirmation and a trashed record. Groups of at most 64 are verified and committed independently. An interrupted empty operation can leave some items in Trash. Only a matching managed digest and path authorize removal. A modified copy is preserved and reported. Pending removals are replayed with a hash check at open. The app reserves `originals/.dam-staging/dam-<16 random characters>.part` for abandoned transfers. Keep personal files out of managed directories. If recovery reports changed files or unsafe paths, preserve a backup and inspect those files before retrying.

## Format coverage

| Formats | Behavior |
| --- | --- |
| JPEG, PNG, GIF, WebP, BMP, TIFF, ICO | Local image decoding for supported codec variants. Animated files use the first frame. EXIF orientation is applied where the decoder provides it. |
| SVG | Vector rasterization with no external or embedded image resolution, no system fonts and no scripts. Complex patterns, filters, image references, text and fonts may be omitted or use an icon instead. |
| AVIF, HEIC, HEIF | Stored with an image fallback. |
| MP4, MOV, WebM, AVI, MKV, MP3, WAV, FLAC, AAC, OGG, M4A | Stored with a media icon. |
| TTF, OTF, WOFF, WOFF2 | Stored with a font icon. |
| PDF, PSD, PSB, AI, EPS, ZIP, Sketch, KRA, IDML, DOCX, PPTX, BLEND, FIG | Stored with a document, archive or generic icon. ZIP containers share an application/zip classification. |

Validation checks extensions and header signatures. It does not verify every frame, video track, font table or archive member. Unsupported or damaged files can fail validation or display a fallback on first decode. Opening a managed file delegates to the operating system. On Linux reveal opens its containing directory and clipboard support uses X11 or XWayland.

## Preview and cache policy

The grid requests 128, 256 or 512 pixels on demand. The inspector gets priority. Legacy fixture libraries retain 160 and 320 pixel tiers. React deduplicates requests and cancels queued work when views unmount. It keeps a byte-weighted LRU and revokes shared object URLs after eviction and the last consumer. Decoded WebView surfaces are separate from the configured encoded cache.

Rust checks byte length and modification time on memory misses and reuses persistent thumbnails. The managed cache uses JPEG quality 85 for opaque RGB and PNG for alpha. Decode limits include 128 MiB file and decoder budgets, 32,768 pixels per axis, 25 MP and 96 MiB of decoded pixels. SVG input is bounded to 1 MiB with complexity checks. These are per-operation limits. Unusual formats and large images can use icons. Originals are never sent to the grid. Eviction uses indexed access timestamps, with automatic batches of 32 and manual batches of 64. Rebuild clears the cache and requests visible tiers again. Other tiers rebuild as needed.

## Dependencies and redistribution

[Bundled notices](../src-tauri/IMPORT-NOTICES.txt) contain the reviewed new Cargo packages, versions, license choices, copyright notices and terms, including transitive packages from the lockfile delta. Include this file in redistributed packages. MIT, BSD and Apache licenses permit commercial distribution under their terms. Retain attribution and licenses, preserve BSD disclaimers and non-endorsement terms, and retain applicable Apache notices and mark modified Apache sources. BSL-1.0 here is the Boost Software License. Source distributions retain its notices. No new copyleft runtime dependency was selected. Existing system and WebView licenses still apply.

| Library | License choice and rationale |
| --- | --- |
| image 0.25 | MIT. Reuse the existing decoder with only the required image features. Its thumbnail path avoids a second resizing framework. |
| resvg 0.51 | MIT. Rasterize locally with default features disabled. No font database or nested raster decoder. |
| sha2 0.11 | MIT. Already present in Cargo.lock, provides streaming SHA-256. BLAKE3 would add another digest implementation. |
| walkdir 2.5 | MIT. Already present, streaming traversal without ignore-file semantics. |
| fs2 0.4 | MIT. Small, long-established free-space API. The standard library supplies file locking. |
| arboard 3.7 | MIT. Text clipboard only, no clipboard image stack. |

While scrolling away from the top of All Assets in default order, the grid remembers the prior total. It offsets new page reads by the number of prepended items. This keeps the visible rows stable as imports complete. Return to the top or choose Show new to refresh.

The app uses bounded standard-library threads and Tauri's blocking executor. Extra Rayon or Tokio pools would duplicate scheduling. Header checks and decoder metadata cover the selected file families without a second MIME inference or dimension parser. Existing rfd dialogs avoid adding general filesystem access to the webview. Additional SIMD resizing, HEIC codecs and font rendering are deferred pending measurements and distribution review.
