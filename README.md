# Digital Asset Manager

This development placeholder verifies React, TypeScript, Vite, Tailwind CSS, a local shadcn/ui button and Tauri 2. **Check setup** exercises local state in the browser and calls a Rust command in the desktop window.

## Local setup

Use Node.js 24, pnpm 11.25.0 and Rust 1.96.0 with rustfmt. Install the Tauri prerequisites for your host. Windows x64 needs Visual Studio C++ Build Tools, the Windows SDK and WebView2. Apple Silicon needs Xcode Command Line Tools. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

From the repository root, run the following with network access for dependency downloads.

```sh
npm install --global pnpm@11.25.0
rustup toolchain install 1.96.0 --component rustfmt
rustup override set 1.96.0
pnpm install --frozen-lockfile
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
pnpm exec playwright install chromium
```

Run `pnpm dev` for browser development on port 3000 or `pnpm tauri dev` to launch the desktop window and start Vite together. Stop the existing Vite process before switching modes.

## Codex Cloud

In each Bash shell use the prepared Linux environment.

```sh
cd /workspace/Digital-Asset-Manager
source /workspace/.dam/activate
pnpm dev --host 0.0.0.0
```

Use HTTP Preview port 3000 for interactive access when configured. Playwright uses the installed Chromium and serves its own production preview on port 4173. The native smoke runner uses Xvfb, D-Bus and a workspace-local WebKitGTK installation. PRoot maps WebKit helper paths and jemalloc handles allocations for those processes. Run desktop development interactively on Windows or macOS.

## Verification

| Command | Coverage |
| --- | --- |
| `pnpm build` | Type checking and production frontend in `dist/` |
| `pnpm test` | Vitest browser state and desktop error handling |
| `pnpm test:e2e` | After building, checks local requests, switches offline, clicks the button and saves `reports/setup.png` |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check` | Rust formatting |
| `pnpm test:rust` | Rust command response |
| `pnpm test:native` | Builds a test-only desktop binary, clicks the rendered button in the native webview and checks its Rust response |
| `pnpm tauri build --debug --no-bundle -- --locked` | Normal debug binary with embedded frontend |

The native test needs a graphical session or the Cloud runner. It fails on timeout, a nonzero exit or a missing success marker. The smoke feature drives the DOM inside the webview. OS input, installer behavior and signing require separate platform checks.

## Packaging and CI

Desktop checks run on pushes, pull requests and manual dispatches. On the respective hosts the release commands are

```sh
pnpm tauri build --target x86_64-pc-windows-msvc --bundles nsis,msi -- --locked
pnpm tauri build --target aarch64-apple-darwin --bundles dmg -- --locked
```

The workflow uploads per-target check artifacts with JUnit XML, available Rust and native logs, screenshots and failure traces. Successful packaging uploads unsigned EXE and MSI installers or a DMG. Windows packages include the offline WebView2 installer. Build tools can download dependencies. The packaged UI uses bundled assets and system fonts, with local IPC and no external API, telemetry or CDN dependency.

Use GitHub CLI with Actions read access from this checkout.

```sh
gh run list --workflow desktop.yml
gh run view RUN_ID --log-failed
gh run download RUN_ID --dir reports/ci
```
