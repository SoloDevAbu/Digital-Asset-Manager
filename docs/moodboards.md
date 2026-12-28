# Moodboards

Open **Moodboards** in a library, choose **New board** and give it a name. The gallery supports favorites, recently opened or modified boards, name sorting, search, rename, duplication and deletion. Deleting a board is permanent. Its source assets stay in the catalog.

## Put a concept together

- Drag a tile or an existing library selection onto **Moodboards**, then open or create its destination. From inside a board use **Add selected** or open the drawer to search, click or drag assets. Drop external files on the canvas, use **Import files** or paste a PNG to add through managed import. The import is independent of board undo. Existing digest matches can be reused. Very large imports can exceed the board limit. Additional files remain available in the library.
- Place a photo, edited copy or a static media card. Double-click for Quick Preview. **Reveal** returns to the catalog. Select one reference and choose **Replace** under a drawer item to keep its bounds. Use **Set as cover** for a custom gallery thumbnail, or clear it on the empty canvas. Automatic covers are snapshots made when leaving. Unloaded media may appear as placeholders.
- A selected photo can supply an extracted palette or one swatch. Click an RGB readout to copy its HEX value. Edit a color by entering HEX or CSS rgb() and pressing Enter. Add a font from **Fonts** to create a text specimen, or select text or a note and use **Apply font**. Preview registrations use the existing verified font pool. A fallback indication means the face has yet to load or is unavailable.
- Choose a tool, then click the canvas. Edit text, style and geometry in Properties. Drag handles to resize, hold Shift for proportions or 15° rotation steps. The upper handle rotates. Alt bypasses guides. Shift-click adds or removes items, dragging empty space marquees an area, and arrows nudge by one or ten with Shift. Group, lock, order, align, distribute or arrange the selection. Frames provide independent backgrounds and rectangular export areas. Their contents remain separate objects. Group them to move together.
- V selects. H, Space-drag and middle drag pan. Use a wheel or pinch to zoom, scroll a trackpad to pan, and click the minimap to navigate. Keys 1, 2 and 0 fit everything, fit the selection and reset the view. Presentation hides controls until Escape. Full screen depends on WebView support.
- Use Command on macOS or Ctrl elsewhere with A, G, Shift+G, D, C, X, V, Z and Shift+Z to select all, group, ungroup, duplicate, copy, cut, paste, undo and redo. Object clipboard and undo history are local to an open board. After copying objects, use Shift with paste for a clipboard PNG.

## Export and limits

Export the board, selection or selected frame as PNG (optional transparency), JPEG or a single raster PDF page. Choose the scale and background. The document is drawn independently of the viewport, grid, guides and selection handles. Library imagery uses static previews up to 1,440 px, so scaling up does not recover original pixels. A media type without a poster appears as a labeled card. Replace unavailable references or restore trashed assets before export. Text uses the local shaping engine and is rasterized. No font program is embedded. Check the rights to the type and imagery before sharing.

Output is limited to 16,777,216 pixels, 8,192 per edge and 24 MiB encoded. Rust checks the encoding and dimensions, validates the native destination and free space, syncs and verifies a staged file, then publishes without replacing existing files. The PDF contains only a JPEG image, page content and structural objects.

## Storage and recovery

Schema 11 adds boards and board_items in [011.sql](../src-tauri/migrations/011.sql). An upgrade creates empty structures inside the library transaction and advances user_version last. Back up the complete closed library before upgrading. On a migration error the transaction rolls back. Resolve the storage or permission issue before retrying. For a downgrade, close the app and restore the complete pre-upgrade copy separately. Never edit user_version or replace a live database.

Each library owns independent boards. Settings, camera, revision and a small automatic cover live in the header. Object keys, z-order and asset/font references are indexed. The payload contains geometry, style, text and group identity. Deleting a referenced asset permanently clears its foreign key. A stale thumbnail may survive until the board is closed again. Trash preserves references. Board removal cascades only to its own items. Neither asset bytes nor catalog selection revisions change on board edits.

Gestures commit once on release. A 360 ms debounce coalesces dirty IDs. The writer serializes transactions, checks the library session and expected revision and retries failed changes. The window-close guard blocks while changes are pending. Leaving explicitly flushes, with a discard option on failure. If the process dies, reopen the last committed revision. The current gesture and uncommitted changes may be lost. Undo is bounded to 80 operations and 40,000 object deltas. Boards accept up to 20,000 items, 16 KiB per serialized item and 32 MiB of stored payload.

## Rendering and redistribution

One lazy Canvas 2D surface uses the platform text engine, a spatial index for culling and hit tests, and animation frames requested by input, resize and resource changes. The controller keeps pointer motion outside React. The canvas backing store respects device scale up to 16 MP. Thumbnail requests use existing leases and size tiers. A 48 MiB weighted LRU accounts for decoded images and font leases with up to five concurrent loads. The font pool has its own shared cap. These budgets exclude native WebView and GPU allocations. Very dense views prioritize bounded previews. Export reads sequentially in layer order.

Konva and Fabric provide retained objects and transform controls. Both would duplicate the small serializable model and selection history. PixiJS would add a GPU renderer and texture lifecycle to a workspace that also needs local raster output. We chose Canvas 2D and RBush for one drawing path and indexed bounds without a second renderer. This is a design evaluation. No comparative framework benchmark was run.

RBush 4.0.1 (MIT), quickselect 3.0.0 (ISC) and development declarations @types/rbush 4.0.0 (MIT) permit commercial redistribution with copyright and permission notices retained. See [bundled notices](../src-tauri/PREVIEW-NOTICES.txt). No new Rust runtime or external service is needed.

## Verification

Run the gates in [development](development.md). The ignored release suite measures inserts, individual patches and reopening at 100, 1,000, 5,000, 10,000 and 20,000 items. The offline browser suite exercises drag, grouping, persistence and 3,712 × 2,464 exports. To verify the browser rasters and produce a PDF use a fresh output directory containing the three board raster files from reports and set DAM_BOARD_OUTPUT to its absolute path for pnpm test:rust verify_raster_pdf. The output name board.pdf must be unused.

After a fresh production frontend build, build the instrumented release with custom-protocol,bench-ui and run the Linux measurement script on an isolated writable 100K photo fixture with DAM_PREVIEW_CHECK=board-soak and DAM_NATIVE_TIMEOUT=620. The probe measures 180 pan/zoom events per size, selects and moves every object, undoes and redoes, waits for autosave, verifies idle rendering stops, closes and reopens, checks persisted coordinates, and samples 15 seconds of recovery after closing. The normal desktop smoke includes a small save/reopen exercise on the disposable editing library. Never ship instrumented binaries.

### Canvas performance and recovery

[Phase 12.1 measurements](phase-12-1-performance.md) cover the standard probe and a separate extended workload. The application still uses schema 11. No migration, new runtime dependency or change to redistribution terms is required.

- The scene keeps one sorted RBush neighborhood, filters exact intersections and invalidates on edits. Immutable items allow reuse of selection bounds and text lines. A moving selection uses an inverse viewport query until release. Rotation and resizing still compute individual transforms.
- A small camera change can composite the existing surface until the next full paint. Overscan is at most 72 CSS pixels per side, reduced first on high DPI displays. Zoom reuse is limited to 0.91–1.09 times the painted scale with complete coverage. Object, overlay and size changes force repaint. During camera motion, completed media join the next necessary paint or the final settled frame. The visible queue holds at most 48 waiting keys and five active decodes. A new paint discards obsolete demand. The final paint after 90 ms restores precise rasterization. The minimap stays in screen space.
- Export borrows matching full preview and font leases. It divides the same 48 MiB cache between the screen (32) and export (16), yields during long draws and frees its surface before calling the native save dialog. Cancellation stops work between objects and before publication. An in-progress browser encode or native dialog must finish or be dismissed. Transparent layers and rotated text still render on one bounded surface.
- Continuous camera input cannot postpone a pending object edit. The writer holds immutable edit references until acknowledgement. For at least 64 dirty IDs, coordinate-only moves can send ID and coordinates. Inserts and other edits still carry the full item. SQLite checks the same revision, row presence, geometry and size limits in the same transaction. Unchanged boards with an existing thumbnail skip cover regeneration on exit. A failed save retains the latest edits for retry. The crash test exits before the row patch, after it and after commit, then reopens a disposable database.

For the extended Linux test, prepare a **new** writable 100K photo library, the 10K [import tree](phase-two-performance.md) and [large media](preview.md) with their usual generators. Reuse unchanged sources only. From the checkout with the instrumented release built, run

```bash
python scripts/board-fixtures.py ../ImportStudy ../Large ../BoardMaterial
DAM_PREVIEW_CHECK=board-lab DAM_NATIVE_TIMEOUT=900 DAM_TEST_SOURCE="$PWD/../BoardMaterial" python scripts/measure.py ../BoardStudy
DAM_BOARD_BENCH=1 pnpm test:e2e tests/boards.spec.ts -g 'Large board'
```

The first test imports 1,024 files while navigating 20K objects, then visits photography, type, reference, overlap and spread boards. The repeated images use 16 distinct JPEG pictures with unique comments plus high-resolution media. Each case replays history, requires idle rendering to stop and verifies persisted positions. The last board adds eight open/close cycles. The browser test adds 10,000 translucent rotated marks to the reference composition. It checks equality across board, selection and frame for PNG and JPEG including the PDF raster. Use DAM_BOARD_DIST only to compare a trusted local production build. Copy the standard raster samples first as the stress test also writes to reports.

To isolate retained DOM objects, run `DAM_BOARD_CYCLES=40 pnpm test:e2e tests/boards.spec.ts -g 'Repeated board'` with Chromium. The test visits a 5,000-object board, pans and zooms, selects all and closes each time. It samples the JS heap, node count and listener count after forced collection every five visits. It checks for detached preview images at the end. This diagnostic is separate from normal RSS and PSS sampling, which never forces garbage collection.

For independent camera diagnostics run `DAM_BOARD_TIMING=1 pnpm test:e2e tests/boards.spec.ts -g 'Camera callback' --workers=1`. This records JavaScript callback duration, full paint count and synthetic frame intervals separately, with standard and densely overlapped 10K boards. Run comparisons serially, outside builds and other probes. CI runs deterministic correctness tests by default. Timing and forced-GC probes remain opt-in.
