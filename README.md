# Digital Asset Manager

A local desktop library for creative assets. Phase 1 supports creating, opening, closing and restoring libraries, browsing assets, prefix search, format filtering, sorting, ratings, favorites and inspection. The first view offers **New library** and **Open library**. Choose a parent folder when creating a library and the folder containing `library.json` when opening one. The library selector includes information and Close library.

New libraries start empty. Import, other view modes, palette extraction, smart folders and moodboards are reserved for later phases. Generate a separate test library below to explore populated views. Assets and thumbnails stay local. No accounts, telemetry, external APIs, web fonts or runtime CDN access are needed.

## Develop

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
- Use `pnpm dev` for the standalone browser preview. Its development-only in-memory adapter simulates 100,000 records. Library actions are temporary, and sorting and filters are approximations. Production builds omit this adapter.
- In the prepared Codex Cloud shell, run `source /workspace/.dam/activate` in each terminal, then `pnpm install --frozen-lockfile`. Use `pnpm dev --host 0.0.0.0` for Cloud preview. The Linux native tests use Xvfb, D-Bus, a local WebKitGTK tree, PRoot and jemalloc.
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
| `pnpm test:rust` | Library, migration, persistence, cache and 100K database tests |
| `pnpm test:native` | Builds a temporary test catalog and an instrumented debug binary, exercises the actual webview and Rust IPC and saves reports/native.log |

Reports include JUnit XML, PNGs and Playwright failure traces. Native smoke uses a graphical session or the Cloud runner. Native tests exercise DOM interaction inside the webview. Manual platform testing covers the operating system folder picker, installer UX and signing.

Desktop checks run on PRs, pushes to main and manual dispatch. Build on the corresponding host with one of

```sh
pnpm tauri build --target x86_64-pc-windows-msvc --bundles nsis,msi -- --locked
pnpm tauri build --target aarch64-apple-darwin --bundles dmg -- --locked
pnpm tauri build --target x86_64-unknown-linux-gnu --bundles deb -- --locked
```

Windows packages include offline WebView2. The workflow downloads uploaded installer archives, compares installers byte for byte and runs macOS disk-image verification. Builds are unsigned. Use `gh run list --workflow desktop.yml`, `gh run view RUN_ID --log-failed` and `gh run download RUN_ID --dir reports/ci` with Actions read access. Cloud network policy may restrict artifact storage hosts.

See [Architecture and dependencies](docs/architecture.md) and [Performance measurements](docs/performance.md).
