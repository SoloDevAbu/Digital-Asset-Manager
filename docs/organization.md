# Organization and storage in Phase 4

## Ownership and migration

The desktop app owns one library at a time. Close all copies of the old app and back up the complete library before upgrading. The portable manifest stays at version 1. The catalog opens schemas 1–4, applies missing migrations in one transaction and rejects future schemas. Downgrade by restoring the closed backup separately. Do not open a writable catalog in another program while the app is running.

[Migration 004](../src-tauri/migrations/004.sql) reuses assets.folder, folders, collections, asset_collections, ratings, tags and asset_tags. Folder assignment is nullable. Each many-to-many table has a composite primary key and a reverse index. The cover is a reference to an existing asset with ON DELETE SET NULL. A trashed cover can be restored. It is hidden while in Trash. Cover thumbnails use the existing preview cache. No organization command needs a file path. Only the import and managed storage engines can change files.

The migration installs parent/rank indexes, direct counts, expansion and descendant browsing preferences, a rating index, seven editable labels, viewed timestamps, history and tag metadata. A tag group is a category string shared by its members, indexed with the normalized name. [Library upgrade](../src-tauri/src/library.rs) walks legacy tags by ID in batches of 512. The identity key collapses Unicode whitespace and applies lowercase. The first spelling survives a collision. Unique memberships are combined before the redundant tag is removed. Only affected active and archived FTS rows are regenerated. This does not perform transliteration or accent folding for tag identity.

## Data path

- [Catalog](../src-tauri/src/catalog.rs) returns fixed section totals and label definitions on open. Direct counts exclude Trash. An unorganized asset has neither a primary folder nor any collection. The 30-day recent count keeps the existing hourly buckets. The viewed list uses a monotonic stamp and at most 512 distinct IDs. Single selections outside Trash and Recently Viewed are coalesced for 750 ms or 32 distinct IDs, then flushed. Default date order here follows view order. Other sorts remain available.
- [Navigation](../src-tauri/src/organization/read.rs) recursively follows expanded nodes. A connection-local temporary index of visible IDs and depths is reused until the hierarchy version changes. Seek by row number, join only the requested window to live names, previews and counts, and tie-break equal ranks by ID. Only 96 rows cross IPC per window. The fixed-height tree renders at most 16 per section. Substring search intentionally visits names in that section, including collapsed branches. Tag completion uses an indexed normalized prefix range, a limit of 12 and up to eight displayed results. The inspector requests combined bytes, common or mixed properties and the first 100 memberships of each kind, prioritizing shared memberships.
- [Edits](../src-tauri/src/organization/edits.rs) reuse Phase 3 half-open intervals, total, ordering and revision. An internal drag freezes these on pointer down. Single-asset edits use a stable ID. The Rust reader verifies the result before resolving ranges. A separate WAL writer rechecks the revision under an immediate transaction. Changing filters after resolution cannot redirect an edit. If the snapshot has expired, reselect. The same rules apply to selection summaries.
- Each bulk edit writes only changed fields in batches of 2,048 within one transaction. SQLite triggers maintain assignments, usage, untagged positions and automatic totals through import, reassignment, Trash and restoration. Untagged positions share the added coordinate. Tag edits update FTS5 inside the same transaction. The progress channel reports work and the SQLite interrupt hook permits cancellation. A failure rolls back data, history and counters together.
- [Tree operations](../src-tauri/src/organization/nodes.rs) reject cycles and depths over 128. Drag to insert before a sibling using its rank interval, or append under a parent. The options dialog offers keyboard-accessible moves. Delete can promote children or remove a branch. Assets can be unfiled or filed under the deleted node's parent. Collection deletion only drops memberships. Collection ordering refers to sidebar order. Contents retain the active workspace sort.
- [React organization controls](../src/organization) share the selection store and viewport. A stable direct edit patches one card. Membership, ordering or query changes can require a page refresh. Per-section invalidation avoids fetching all three trees for every star. Single-session requests discard stale replies. The inspector limits aggregate results, so a membership beyond its first 100 may require visiting its destination.
- External OS drops use Tauri physical coordinates scaled to CSS pixels and the existing import channel. The import holds a lease while the destination is validated. Each newly committed asset is filed in the same transaction. Duplicates are skipped and retain their previous locations. Retry remembers the target for this import. Internal pointer drags mount one badge, auto-scroll the sidebar and expand a closed target after a delay. Escape cancels an internal drag.

## Undo and limits

Each action records prior and updated field values or a single tree node's changed metadata. Undo and redo use a keyset cursor. A new recorded edit drops the redo branch. A replay checks tree state before applying. The library retains up to 40 complete gestures and one million changes across them. Assignments accept at most one million assets and 64 tags or collection destinations, subject to the change limit. Tag management accepts up to 1,000 tag IDs. The history is persistent. Creation of containers, definitions, expansion preferences, imports and deletion are outside undo. Undoing the assignment of a new tag leaves an unused definition. Deleting a tree item or tag, merging tags and managed Trash changes invalidate history to prevent obsolete references. Repeated insertions into the exact same tiny rank gap may require moving the adjacent node to the end first.

## Architecture and licenses

The former catalog response coupled navigation with library info. A fully expanded recursive walk and sort on each scroll request was also too expensive. Separate bounded windows, a cached visible order and batched inspection keep those operations off the asset-card render path.

| Candidate | Decision |
| --- | --- |
| dnd-kit, MIT | Its sensors still need native file events and integration with offscreen range selections. Reuse the existing viewport hit testing and pointer events. |
| React Arborist, MIT | Its client tree model would duplicate the library's parent ordering and expansion state. Page through SQLite instead. |
| React Aria Components, Apache-2.0 | Retain existing controls and keyboard handling. A second collection model would add dependency and focus management work. |
| TanStack Virtual, MIT | The sidebar has one known row height. Use fixed row arithmetic alongside the Phase 3 viewport. |
| Radix UI, MIT | Reuse the installed dialog and focus handling for editing and confirmations. |

No new direct or transitive packages. Both manifests and lockfiles are unchanged. No code from rejected candidates is shipped. The selected licenses permit commercial redistribution subject to their terms. Preserve MIT and ISC copyright and permission text, BSD disclaimers, Apache license and applicable notices, and the bundled [codec notices](../src-tauri/IMPORT-NOTICES.txt). See [existing inventory](architecture.md#direct-dependencies-and-licenses) and [redistribution requirements](imports.md). OS WebView and packaging requirements continue to apply. Browser fixtures and instrumentation are development-only.

## Reproduce

Run the [regular matrix](../README.md), then use fresh disposable paths on an idle machine. Keep the existing [Phase 3 workloads](phase-three-performance.md) and [engine tests](imports.md). The Linux CI job exercises the large organization test on pull requests. Query plan assertions and bounded windows are deterministic gates. Record noisy hardware timings separately.

```bash
pnpm build
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager -- --ignored --nocapture --test-threads=1
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui --bin digital-asset-manager --example fixtures
DAM_ORG_FIXTURE=1 src-tauri/target/release/examples/fixtures /tmp/Org100 100000 photos
DAM_ORG_FIXTURE=1 src-tauri/target/release/examples/fixtures /tmp/Org500 500000 photos
DAM_ORGANIZE=1 python scripts/measure.py /tmp/Org100
DAM_ORGANIZE=1 python scripts/measure.py /tmp/Org500
src-tauri/target/release/examples/fixtures /tmp/Active 1000 photos
DAM_ORGANIZE=1 DAM_TEST_SOURCE=/tmp/Samples python scripts/measure.py /tmp/Active
```

The sampler requires psutil and DAM_NATIVE_RUNNER. Use a long enough runner timeout for the chosen workload. It sums CPU, RSS, proportional memory and write bytes for the app and WebView processes. The sidebar run records 720 animation callbacks, mounted rows, IPC, twelve folder switches, organization edits and recovery. The database run exercises 10,000 folders, 10,000 collections, 50,000 tags, up to two million starting links, 10K and 100K tag operations, a 100K move, undo, redo, 100 drop-equivalent writes and 200 scope changes. The browser tests exercise pointer events separately. Record timing and memory on real target hardware before treating Xvfb callback rates as display smoothness. Never ship the instrumented binaries.
