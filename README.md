# Digital Asset Manager

Choose **Manage libraries** from the sidebar library selector, **Library** menu or **Settings**. Pin or customize libraries, set a startup choice, inspect storage, or copy and relocate a library. Only one library is active at a time. See [portable storage, permissions and recovery](docs/portable-storage.md) before moving a library to an external drive.

Protect the active library with **Settings → Backup & Recovery**. Create verified full or incremental recovery points on a separate drive. If the original is unavailable, open backups from the welcome screen and restore into a new folder. See [backup plans, library health and disaster recovery](docs/backup-recovery.md).

Open **Settings → Local AI** for optional offline semantic search, visual matches, tag suggestions and English OCR. See [installation, privacy and controls](docs/local-ai.md). All other features work without models.

Open **External integrations** beside Import to connect a browser, import from the clipboard or watch a folder. Drag copies out using the selection grip. See [development packages, setup and privacy](docs/integrations.md).

Open **Moodboards** to arrange library references, type, notes and color palettes on a local infinite canvas. Drag a selection onto the sidebar entry, or open the board’s asset drawer. Press 1 to fit everything and 2 to zoom to a selection. See [editing, export and recovery](docs/moodboards.md).

Select a managed JPEG, PNG or WebP and choose **Edit Image**, or use **Batch → Process images**. Save a recipe, create a new library asset or export verified copies. See [image editing and privacy](docs/image-editing.md).

Open **Fonts** to browse families, try variable axes and OpenType features, copy glyphs or compare two to six faces offline. See [typography, search and installation](docs/fonts.md).

A local desktop library for creative assets. Use **Duplicate review** beside Import to verify managed files, check external folders or compare visually similar images. Select assets and choose **Batch** to preview display names, organize metadata or export verified originals. Read [duplicate review, safe cleanup and batch operations](docs/duplicates.md).

Open **Search by color** to index a library, combine visual filters or save color smart folders. Expand **Color palette** to inspect, copy and export swatches. Use the eyedropper in image preview. See [color discovery and recovery](docs/colors.md). Phase 7 adds the [metadata inspector](docs/metadata.md) with local notes, annotations, custom fields and editable licensing information. Phase 6 adds quick preview and image comparison to Grid, Masonry, List and Gallery. Search, advanced filters and smart folders work offline. The app supports managed file and folder imports, Trash and restoration, creating, opening, closing and restoring libraries, browsing assets, prefix search, format filtering, sorting, ratings, favorites and inspection. The first view offers **New library** and **Open library**. Choose a parent folder when creating a library and the folder containing `library.json` when opening one. The library selector includes information and Close library.

New libraries start empty. Open **Import** to choose multiple files or folders, or drop them anywhere in the desktop window. The app copies files into the selected library and skips identical content. Keep the source until you verify your copies. You can minimize the activity panel, pause, resume, retry errors or cancel. Completed copies remain in the library. You can keep browsing during import. In the default newest-first view, scroll back to the top to see newly added items.

Click to select. Hold Command on macOS or Ctrl on Windows and Linux to toggle assets. Shift extends a range. Drag a rectangle to select visible items or use Command/Ctrl + A for all matches. The floating selection bar opens the managed copy, reveals it in the file manager, copies its name or path, changes favorites and moves items to Trash. Open Trash to restore, delete selected copies permanently or empty it. Permanent deletion requires confirmation. External sources stay in place.

**Before opening a Phase 1–4 library**, close the old app and back up the whole directory. Opening it upgrades the database transactionally. Use a backup to return to the previous version. One process at a time can hold a library open.

## Inspect and compare

Press **Space** on a selection. Use Left and Right to browse results, then Escape to return. Press Space again to close a still or play and pause media. Zoom with the wheel, drag to pan, press R to rotate, and use Ctrl/Command + 0 or 1 for fit or actual size. Choose two images and press **C** to compare. Edits to the view are temporary.

The [preview guide](docs/preview.md) covers supported formats, system codecs, PDF navigation, keyboard controls, memory budgets, local streaming, tests and license obligations. Media support varies by installed WebView. Linux streams only on the device's loopback interface. Previewing a file needs no internet connection.

## Find assets

Press **Ctrl/Command + F** to search the current section. Try `dashboard tag:design ext:png rating:>=4`, `folder:"UI Design" -tag:archived` or `favorite:true added:30d`. Use quotes for a phrase or `*board*` for a filename fragment. Search results show a count and highlight matched filename text. **Entire library** expands a scoped search. Back and Forward revisit recent queries.

Press **Ctrl/Command + Shift + F** for nested ALL/ANY rules, ranges and exclusions. Use the bookmark or sparkles beside the results to save a search or create a smart folder. The **…** next to a saved item opens its rules, group, appearance and management actions. Search preferences in the suggestion menu control typing delay, optional typo matching, local history and index maintenance.

Read the [syntax, examples, limits and benchmark guide](docs/discovery.md) before upgrading large libraries. Allow time and free space for a one-time transactional filename index build. All discovery runs locally.

## Organize a library

- Use **+** beside Folders or Collections. Double-click a name or press F2 and Enter to rename. Right-click for details, nesting, movement and deletion. Choose a selected asset for a collection cover. Select **Include subfolders** on the breadcrumb to browse a branch. Counts beside names refer to direct members.
- Drag a selection to a folder to move its single filing location, or to a collection to add another membership. Drop external files on either to import there. Existing duplicates keep their current memberships. Drag a branch onto a row to nest it, or onto its upper edge to insert before it. Escape cancels an internal drag. You can also use the inspector and the options next to a destination.
- Enter or paste comma-separated tags in the inspector. Press Enter to apply, or use the arrow keys to choose a suggestion. Click a chip to browse its members. Use **Manage tags** to group, merge, recolor or delete tags. Configure the seven labels under **Settings → Color labels**.
- Press **F** to toggle favorites, **1–5** to rate or **0** to clear. Use the Ratings row near the bottom of the sidebar to browse a rating. The inspector shows mixed values, combined size and shared memberships for a range.
- Use **Ctrl/Command + Z** to undo and **Ctrl/Command + Shift + Z** to redo. Filing, tag and collection assignments, favorites, stars, labels and tree moves or renames have bounded history. Deleting branches, deleting or merging tags and changing Trash contents clear it. Organization changes leave original bytes and embedded metadata intact.

See [organization architecture and release tests](docs/organization.md) for limits, migration details, benchmarking and licensing.

See [Import and thumbnail architecture, format support and licensing](docs/imports.md) and [benchmark results](docs/phase-two-performance.md). Assets and thumbnails stay local. No accounts, telemetry, external APIs, web fonts or runtime CDN access are needed.

## Browse a library

Use Command on macOS and Ctrl elsewhere. The modifier plus 1, 2, 3 or 4 switches between Grid, Masonry, List and Gallery. The size slider and plus/minus shortcuts control tiles, row height or filmstrip size. **View preferences** controls spacing, fit, labels, density and list columns. Click a column title to sort, drag its grip to move it or drag its right edge to resize. Keyboard users can focus grips and dividers and use the arrow keys. Double-click a tile to preview it. Right-click a selection for actions or the background for import and display controls.

Use arrows, Home, End and Page Up/Down to navigate. Hold Shift to extend selection. Escape clears the selection. Delete moves it to Trash. Command + Backspace works on macOS. Command/Ctrl + F or K focuses search and Command/Ctrl + I toggles the inspector. Changing the sort, grouping or search clears the current selection to avoid acting on different results.

See [browsing architecture](docs/browsing.md) and [performance checks](docs/phase-three-performance.md) for the tested workloads, limitations and reproduction steps.

## Develop

Start with [development gates and continuation](docs/development.md) and [CI and billing decisions](docs/ci.md). See the [architecture map](docs/architecture.md) for implementation references.

Use Node 24, pnpm 11.25.0 and Rust 1.96.0 with rustfmt. Windows x64 uses the MSVC C++ toolchain, Windows SDK and WebView2. macOS ARM64 uses Xcode Command Line Tools. Linux x64 requires GTK 3, WebKitGTK 4.1, librsvg and Ayatana AppIndicator development packages. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

From the repository root on a new machine with dependency download access, run

```sh
npm install --global pnpm@11.25.0
rustup toolchain install 1.96.0 --component rustfmt
rustup override set 1.96.0
pnpm install --frozen-lockfile
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
pnpm exec playwright install chromium
```

- Use `pnpm tauri dev` to launch the native app and Vite together. Stop any other Vite process using port 3000 first.
- Use `pnpm dev` for the standalone browser preview. Its development-only in-memory adapter simulates 100,000 records. Use the desktop app for file operations and drag-and-drop. Browser library actions are temporary, and sorting and filters are approximations. Production builds omit this adapter.
- In the prepared Codex Cloud shell, run `source /workspace/.dam/activate` in each terminal. Reuse the prepared install when its inputs match. Run `pnpm install --frozen-lockfile` after dependency changes or if unsure. Use `pnpm dev --host 0.0.0.0` for Cloud preview. The Linux native tests use Xvfb, D-Bus, a local WebKitGTK tree, PRoot and jemalloc.
- Use Settings to set appearance, reduced motion, reopening, thumbnail budgets and concurrency. Cmd on macOS or Ctrl elsewhere plus K searches, comma opens settings, B and I toggle panels and + or − resize tiles. Focus the grid to use arrows, Home and End. Escape clears selection or dismisses a dialog.

## Simulate a collection

From the repository root, choose a **new** directory under an existing writable parent. The generator refuses existing destinations. Keep development libraries outside your real library and checkout.

```sh
cargo run --locked --release --manifest-path src-tauri/Cargo.toml --example fixtures -- ../Studio 100000 photos
```

Choose 1000, 10000, 100000 or 500000. Use `metadata` instead of `photos` to skip previews. Open the generated directory in the desktop app. The generator creates a database, simulated originals paths and optional JPEG preview files. It also prints database timings and query plans. Sixteen generated photos repeat across up to 4,096 independent preview keys. About 1% of rows populate Trash.

## Check and package

| Command | Result |
| --- | --- |
| `pnpm build` | Type checking and bundled frontend in dist |
| `pnpm test` | Vitest components, settings, caches, queue and layout |
| `pnpm test:e2e` | After building, Playwright serves dist on 4173 with an injected test bridge, tests offline interaction and captures screenshots |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check` | Rust formatting |
| `pnpm test:rust` | Import, duplicate, cancellation, recovery, migration, cache, Trash search, smart folders and large database tests |
| `pnpm test:native` | Builds a temporary test catalog and an instrumented debug binary, imports real JPEGs through the webview and Rust IPC, checks all four views, duplicate handling, Trash, restoration and smart folder conversion and saves reports/native.log |

Run `node scripts/media.mjs` after the native build to probe generated images, PDF rendering and actual playback. Use a runner with a writable WebKit media temp directory. The probe reports each codec separately. A completed probe can include unavailable codecs. Never ship an instrumented binary.

Reports include JUnit XML, PNGs and Playwright failure traces. Native smoke uses a graphical session or the Cloud runner. Native tests exercise DOM interaction inside the webview. Manual platform testing covers the operating system folder picker, installer UX and signing.

Desktop checks run on PRs, pushes to main and manual dispatch. Only positively identified documentation-only diffs omit the desktop matrix. Manual runs always use all targets. Build on the corresponding host with one of

```sh
pnpm tauri build --target x86_64-pc-windows-msvc --bundles nsis,msi -- --locked
pnpm tauri build --target aarch64-apple-darwin --bundles dmg -- --locked
pnpm tauri build --target x86_64-unknown-linux-gnu --bundles deb -- --locked
```

Windows packages include offline WebView2. The workflow downloads uploaded installer archives, compares installers byte for byte and runs macOS disk-image verification. Builds are unsigned. Use `gh run list --workflow desktop.yml`, `gh run view RUN_ID --log-failed` and `gh run download RUN_ID --dir reports/ci` with Actions read access. Cloud network policy may restrict artifact storage hosts.

See [Architecture and dependencies](docs/architecture.md) and [Performance measurements](docs/performance.md).
