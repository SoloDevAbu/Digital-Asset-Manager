# Architecture

[Local AI](local-ai.md) adds sparse schema 12 tables for versioned INT8 vectors, suggestion decisions and FTS5 OCR. The optional UI queues 32 references at a time and drives one consumer. Rust owns model validation, session and digest checks, inference subprocesses and SQLite ranking. A lazy WebAssembly worker handles OCR. Tag edits use organization transactions and history.

[Moodboards](moodboards.md) adds schema 11 with session-scoped board transactions. The lazy workspace separates the RBush scene, gesture controller, Canvas 2D renderer, preview leases, incremental writer and React panels. Rust owns clipboard/file import and verified native publication. The [Phase 12.1 profile](phase-12-1-performance.md) describes retained camera frames, resource disposal and coordinate-only patches on the same schema.

[Image editing](image-editing.md) adds schema 10 and a lazy editor. One Rust render lane serializes image processing. The native chooser, selection revision, filename planner, access checks, task lease and imported content pipeline remain shared with earlier phases.

[Fonts](fonts.md) uses sparse schema 9 tables for versioned metadata and script membership. Import and the on-demand library index share a bounded Rust reader. Lazy WebView modules register verified bytes for visible rows and release them through the existing session resource lifecycle.

See [duplicate review and batch operations](duplicates.md) for schema 8, fingerprint indexing, identity checks, rename planning and original-file export. See [Phase 8 colors](colors.md) for schema 7, the temporary worker, OKLab search and offline export. See [Phase 6 preview](preview.md) for session-scoped media access, lifecycle, budgets and codec licensing. See [Phase 7 metadata](metadata.md) for the inspector, bounded embedded readers, notes, custom fields and schema 6. See [Phase 5 discovery](discovery.md) for schema 5, [Phase 4 organization](organization.md) for schema 4, [Phase 3 browsing and selection](browsing.md) for schema 3, [Managed storage, import and preview engine](imports.md) for schema 2 and [Phase 3 performance](phase-three-performance.md) for measurements.

## Storage and recovery

Each library contains a versioned library.json, database/catalog.sqlite, originals/, thumbnails/, previews/, metadata/ and backups/. Original paths are library-relative. Preview references are numeric. All image bytes live outside SQLite. Filesystem and database work stays in Rust. The app data folder holds an atomically replaced last-library path. UI preferences use webview local storage for access before any library opens.

Creation reserves a new folder exclusively, initializes the schema in a transaction, then writes the manifest. If interrupted, inspect the partial directory and retry with a new name. Existing folders are never initialization targets. Open validates directories, symlinks, manifest, application ID, writable access and schema version. Only after validating the next catalog does the app replace the active connection. Cancellation keeps the current library. Closing releases the connection and clears the saved path.

The migrations are [001.sql](../src-tauri/migrations/001.sql), [002.sql](../src-tauri/migrations/002.sql), [003.sql](../src-tauri/migrations/003.sql), [004.sql](../src-tauri/migrations/004.sql), [005.sql](../src-tauri/migrations/005.sql), [006.sql](../src-tauri/migrations/006.sql), [007.sql](../src-tauri/migrations/007.sql), [008.sql](../src-tauri/migrations/008.sql), [009.sql](../src-tauri/migrations/009.sql), [010.sql](../src-tauri/migrations/010.sql), [011.sql](../src-tauri/migrations/011.sql) and [012.sql](../src-tauri/migrations/012.sql). SQLite uses foreign keys, WAL where supported, normal synchronous mode and a busy timeout. WAL provides transaction recovery. Unknown versions fail closed. Before future upgrades, close the app and copy the complete library including SQLite sidecars. Add one numbered transactional migration per version, advance user_version last, and test the old catalog against the new binary. For damage or failed upgrades, preserve the original, restore a known good copy to a separate directory and open that copy. The app has no scheduled backup or automated repair.

## Tables and indexes

- image_recipes stores versioned parameter sets for a managed image or the library. image_lineage stores the child, source and exact recipe in the same transaction as the imported derivative. Neither stores pixels. Cascading deletes remove references, leaving independently managed related files intact.

- fingerprints, verified, dismissed and prevented reference managed assets with cascading deletion. Fingerprints share the color worker and import queue. Review builds a session-local candidate index on demand.
- color_analysis and swatches are derived per managed image. color_queue records outstanding imports. Versioned OKLab cells and the separate color epoch isolate searches from unrelated changes.

- libraries stores the library identity. preferences stores library-specific settings and tree revision. folders has an indexed parent. collections permits optional rule data. asset_collections and asset_tags each have a composite primary key and a reverse lookup index.
- assets stores basic display metadata, date fields, trash, relative path and preview key. Indexes support active/trash browsing by date or case-insensitive name, folder and format. IDs break ties. metadata holds descriptions, source URLs and optional extra fields. favorites and ratings use indexed asset keys. Rating writes enforce 1 through 5, with zero represented by deletion.
- counts holds section totals. Favorite triggers update the count transactionally. Recent counts use the last 30 days and the date index. positions maps sort and zero-based position to asset ID for direct access to date, name and untagged ranges. Each page performs one indexed range read and one ordered batch join via json_each. The inspector fetches a single detail or a bounded aggregate for the selection.
- search indexes filename, tag text and description with FTS5 Unicode tokenization and two- and three-character prefix indexes. The unindexed asset column points back to the asset. Legacy active rowids start at one. New active rows use negative asset IDs to prepend without shifting ranks. Trashed rows live in archived. Default search reads matching ranks in index order and joins the requested page to active positions. Other filters use asset IDs. Input terms are compiled from bounded typed rules. Literal words and phrases are quoted and bound. Schema 5 adds trigram filename fragments, folder and collection text, source URLs, extra metadata, saved predicates, dependency links and per-library search history.
- **Write invariant** — The fixture generator populates positions, search and counts together in the bulk transaction. The current importer maintains these indexes, counts and FTS records in the same transaction. Flush discovery_dirty before committing destination or metadata changes and repair saved references before a removed ID can be reused.
- thumbnails stores timestamp/length version, dimensions tier, size and last access per preview key. cache_usage tracks total bytes via insert/delete triggers. Eviction uses the indexed oldest access. Only app-managed thumbnail paths are eligible. Cache hits refresh timestamps at most once per minute. External preview changes are checked on the next memory-cache miss. Clear the cache or reopen to release in-memory data.

## Resource boundaries

- Tauri schedules blocking work with a 16-job admission limit. Catalog access is serialized, with image decoding outside the database lock. A session token rejects stale work across libraries. A request counter and SQLite progress callback interrupt superseded page queries. Active decodes finish, and abandoned queued requests are removed. There is no permanent service or idle polling.
- The shared viewport computes visible rows, filmstrip items and grouped offsets arithmetically. Masonry measures bounded bands using metadata. A proportional scroll track above 32 million CSS pixels handles WebView height limits. React subscribes to compact selection ranges and uses a 12-page LRU of 80-item responses. The IPC limit is 160 items. The active filtered result vector in Rust holds up to 1,000,000 64-bit IDs or ranks. A [bounded query history](phase-nine-one-performance.md) holds up to eight additional text views with a combined ID budget of 2 MiB. Direct browsing uses indexed ranges without an OFFSET. Sidebar windows fetch at most 96 entries per section and mount up to 16 rows. The inspector displays up to 100 tags and 100 collections.
- The thumbnail scheduler deduplicates work by size and preview, prioritizes the inspector and visible assets, caps the queue at 256 and defaults to two concurrent jobs. The cache holds encoded bytes with a default budget of 16 MiB. Mounted consumers share a URL. With native Uint8Array.toBase64 support, images up to 32 KiB use a data URL to avoid per-image Blob registration. Other images use an object URL. The final unmount drops the string or revokes the object URL immediately, even when the bytes remain cached. Preloading creates no URL. Each cache entry costs at least 64 KiB to bound the number of small items. WebView decoded surfaces are separate from this budget. The 160 and 320 pixel JPEG tiers derive from local previews with input limits. Temporary files and atomic persistence protect against torn writes. Disk budget defaults to 256 MiB per library. Managed images use the additional 128, 256 and 512 pixel tiers described in imports.md. Gallery requests up to 1,440 px for the selected item and two immediate neighbors.

## Direct dependencies and licenses

Pinned versions and transitive packages are recorded in pnpm-lock.yaml and src-tauri/Cargo.lock.

| License | Packages |
| --- | --- |
| MIT | React, React DOM, Radix Dialog and Slot, clsx, tailwind-merge, local shadcn/ui pattern, Vite, React Vite plugin, Tailwind CSS and its Vite plugin, Vitest, jsdom, Testing Library React and DOM, Node and React type definitions, pnpm, rusqlite, rfd |
| MIT or Apache-2.0 | Tauri, tauri-build, Tauri API and CLI, serde, serde_json, anyhow, image, tempfile |
| Apache-2.0 | TypeScript, Playwright Test, class-variance-authority |
| ISC with inherited MIT notices | lucide-react |
| Public domain | Bundled SQLite including FTS5 |
| BSD-3-Clause | psutil, optional Linux measurement tool |

Linux links the system WebKitGTK and GTK runtime. Windows uses WebView2 subject to Microsoft's redistribution terms. macOS uses the system webview. The generated JPEG samples are development fixtures.

## Local collection

[External integrations](integrations.md) keep browser code in extensions/ and the separate stdio-only host in connector/. The host and src-tauri/src/integrations share a closed wire schema. Only the active desktop takes the import lease. Session rotation discards the bridge and workers. Watched paths and recovery bookmarks live in device-local settings. Matches are coalesced into bounded import batches. Attribution, tags, memberships and FTS changes commit together only for newly published originals. Clipboard and drag commands resolve the active selection and use native APIs. Drag copies reuse verified export staging. No schema, capability or CSP changes.
