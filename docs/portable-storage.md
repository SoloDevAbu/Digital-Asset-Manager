# Portable library storage

## Manage libraries

Open **Manage libraries** from the library selector, the native **Library** menu, or Settings. **Open library** takes the folder containing `library.json`. Search by display name or location, sort by recent use, name or asset count, and pin frequently used libraries. The pencil changes this device’s name, icon and accent. **Remove from list** forgets a closed registration. It leaves the folder and its contents intact.

Under **On startup**, choose no library, the last active library or a fixed default. Closing clears the last-active choice for the next launch. A named default remains in effect until changed, disabled or removed. If the drive is missing, open another library or reconnect it and try **Check access**. Use **Relink** when a drive letter or directory changed. If storage disconnects mid-session, stop working, reconnect it, close and reopen the library before making more changes. Avoid force-quitting during a transfer.

Only the current catalog is live. Finish inspector edits, exit the board after saving, and complete or cancel imports, exports and batch jobs before switching. A failed switch keeps the current catalog open. Inactive counts, schema and sizes are cached. **Check access** probes just that entry. A busy or journaled catalog may show its last known schema. Access is confirmed on open. Disconnected drives are never polled by the manager.

**Storage → Calculate usage** measures the active library on demand. Counts are logical bytes. The AI estimate comes from SQLite pages. Free pages, shared structures and journal bytes remain under database and indexes. Catalog sizes of trashed managed originals appear under Trash. **Clear thumbnails** removes tracked regenerable thumbnails in batches. It leaves previews, edits, assets, boards, tags, AI data and unknown files alone. A cancelled cleanup can leave some thumbnails cleared.

## Upgrade and registration recovery

Close the previous version and preserve a complete copy before upgrading. Schema 12 needs no migration. Older catalogs follow the existing transactional migrations on first open. The first successful registration adds a random ID to a valid legacy version 1 manifest. No startup reindex or asset scan is required. A missing, malformed or incompatible manifest stops opening. Restore the correct manifest from the same library’s known-good copy. Never substitute another library’s ID.

The app reads the previous `last-library.json` on startup if no registry exists. The device app data folder now holds `libraries.json`, a recovery mirror `libraries.backup.json` and a lock. An atomic primary replacement commits the change. The mirror is refreshed afterward and may lag after interruption. Valid mirrors allow recovery from a missing or malformed primary. Unknown newer versions fail closed. If both files are damaged, quit all instances, preserve the files, move both and the legacy last-library file aside, then manually open each intact library. Recreate device preferences. An older schema-12 build ignores the extra manifest field and uses its old device preferences. Check the selected location before making changes, especially after relocation.

When an OS-level copy has the same ID at a second location and the registered original is present, a normal manual open assigns the second copy a new ID. If the original is unavailable, reconnect it to register an independent copy or use **Relink** for a move. A changed location, folder identity or database file identity gets a fresh device key. Some volume remounts can also change this key. On first upgrade from path-only preferences or after a key change, reselect watches, confirm browser destinations and opt into Local AI again. Existing location-only settings stay on the device for rollback. Installed AI packages are shared. Indexes and accepted tags stay with the catalog.

## Copy or relocate

1. Close other apps using the library. Finish edits and wait for imports, batch operations and exports. Connect the destination and leave both drives attached.
2. In **Manage libraries**, select the active library. **Copy library** creates an independent identity. **Relocate library** keeps its identity and switches the registration to the verified destination. Both leave the original on disk.
3. Choose a new folder name and a parent outside any library. The app checks space, takes a consistent catalog snapshot, copies files, then verifies them. Keep extra space for filesystem allocation overhead and SQLite temporary files. Cancel before publication to discard staging.
4. Open the result. Check important assets, Trash, boards, metadata and edits. Reconfigure local permissions and watched folders if needed. Keep the old folder closed as a fallback. Edits to separate copies do not synchronize.

To move a library manually, close it first. Copy the complete folder including the manifest, hidden files and any database sidecars. Use **Relink** on its existing registration. For rollback, close the relocated library, preserve both folders and relink to the original. Later changes in the destination remain there.

## Storage requirements

Use a local internal or external volume that supports regular files, exclusive locks, SQLite WAL with shared memory and atomic directory rename without replacement. A writable USB drive alone does not establish compatibility. Prefer native local storage. Do not use network shares, synchronized folders or concurrent mounting. Check read/write support on each OS before moving a drive. macOS commonly mounts NTFS read-only. Linux, Windows and macOS have different case, Unicode normalization, path length, timestamp and metadata semantics. Drives and drivers with partial support can reject a transfer. The app fails closed if exclusive publication is unavailable.

Internal managed paths stay relative. The copying tool rejects links and reparse points, special files, reserved Windows names, conflicting lowercase paths, non-Unicode names and nesting beyond 32 levels in a managed directory. It creates files exclusively, so a normalization collision on the destination also stops the operation. This does not guarantee that every custom filename works on every OS. Keep paths short and avoid names differing only in case or Unicode representation. ACLs, extended attributes, alternate data streams, sparse allocation and hard-link relationships are outside the portable format.

## Verification and interruptions

The transfer includes `library.json` and the six managed directories. Loose files at the library root, device settings and shared AI model packages are outside the transfer. SQLite online backup reads a pinned transaction in 128-page steps, including committed WAL data. The destination creates its own lock and journal files. The app checks catalog integrity, foreign keys and access on the destination. Interrupted recovery work must finish before transfer.

The worker streams files through a 64 KiB buffer. It syncs and rereads each copy, compares SHA-256 with the source and joins a disk-backed temporary file inventory to every managed digest, including Trash. Legacy previews and auxiliary files receive a byte comparison by digest. Records with no managed original cannot supply a historical digest. Never edit or rename source files during a transfer.

Only a verified folder is published at the requested name, in one no-replace rename. Routine failures discard staging. If the process ends or storage disconnects abruptly, a sibling `.dam-copy-*` directory may remain. Do not open or register staging folders. Reconnect storage and verify the original first. Retry to a fresh name. Remove only confirmed abandoned staging folders after closing the application. If the final folder exists but registration was interrupted, inspect it and open the verified copy or relink the relocated path. A transfer does not delete the source, merge later edits or replace a backup strategy. Close the library before ejecting any drive.

## Storage overview

Refresh the active library on demand. Inactive libraries retain the last measured values. Totals use logical file lengths and can differ from space allocated by the filesystem. Trash uses recorded managed byte sizes, capped by original bytes on disk. AI counts allocated SQLite pages for AI tables and indexes, including empty root pages. Database includes journal files, free pages and other catalog structures, excluding the counted AI pages. Other covers the manifest, metadata and backups.

**Clear thumbnails** uses the existing indexed eviction path in batches of 64. Cancelling leaves completed batches cleared. Browsing regenerates thumbnails. Untracked files, legacy previews, AI data, Trash, authored metadata, tags, recipes, boards and originals stay intact.

## Distribution

The SQLite online backup feature is part of rusqlite (MIT) and bundled SQLite (public domain). Exclusive publication uses rustix 1.1.6 on Linux and macOS (MIT option) and windows-sys 0.61.2 on Windows (MIT option). Both were already locked dependencies. Commercial redistribution under the MIT option requires retaining copyright and permission notices. Keep [the existing notices](../src-tauri/COLLECT-NOTICES.txt) in distributed builds.

## Implementation and regression checks

The SQLite backup feature uses existing rusqlite and bundled SQLite. Exclusive publication uses rustix 1.1.6 on macOS and Linux, and windows-sys 0.61.2 on Windows. Both were already locked transitive dependencies. MIT terms allow commercial redistribution with notices. Ship the bundled COLLECT-NOTICES.txt including the copyright and license texts.

The release suite in [development](development.md) includes the 10/50/100-entry registry profile, 40 alternating switches of 100K and 500K synthetic catalogs and a 500K-row verified transfer with one managed 128 MiB payload. The switching test checks delayed requests after session rotation. Unit tests exercise missing drives, tampering, insufficient space, interrupted transfer, rollback, locking and permission isolation.

For end-to-end Linux measurements, use the instrumented release build from the performance guide and separate, writable photo fixtures for every run. Use an isolated app profile. With `DAM_SWITCH_BENCH=1`, run `python scripts/measure.py /path/to/fresh-1k` for the 24 reopen control. For cross-library switching add `DAM_SWITCH_PEER=/path/to/fresh-500k` and pass a fresh 100K directory as the argument. The peer is opened once, followed by 24 registered switches. The timer runs from opening the selected library through thumbnail readiness and selected details. The recovery interval is 15 seconds. Add `DAM_AI_START=1` with verified installed packages to enable only the primary. To exercise interruption during indexing also set `DAM_TEST_SOURCE` to a directory of new images. The probe requires pending vision work before switching. Never use personal libraries as fixtures.
