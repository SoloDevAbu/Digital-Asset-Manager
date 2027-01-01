# Development and verification

Follow [the architecture map](architecture.md) and open just the linked topics relevant to a change. Keep Phases 1–6 intact. Phase 6.1 concerns tooling only. The remaining sequence after Phase 9 is 10 fonts, 11 editing, 12 moodboards, 13 browser extensions and integrations, 14 local AI and visual intelligence, 15 multiple libraries, backup and production release.

## Work in small verified steps

- Check `git status -sb`, the current commit and the branch's PR checks. Confirm which commit, inputs, environment and flags a saved result covers before reusing it. Keep unrelated changes intact. Search tracked sources with `git grep` and path limits. Avoid printing binary data, credentials, private assets, generated reports or full command histories.
- In Cloud run `source /workspace/.dam/activate` from the checkout in each Bash shell. Check Node 24, pnpm 11.25.0, Rust 1.96.0 and the expected host. On a fresh checkout, changed manifests, lockfiles, package manager or an uncertain install, run `pnpm install --frozen-lockfile`. Use Cargo with `--locked`. Keep compatible stores and Cargo fingerprints. Avoid habitual clean builds. Never assume restored tools, services or caches exist. Use [README](../README.md) for cold setup.
- Start Vite only for interactive development. Reuse a verified server for this checkout. Playwright starts its own production preview on 4173. Cloud uses system Chromium via the activation script.
- Preserve exit status. In Bash use `set -eo pipefail` for pipelines, or redirect to a private log and on failure capture `rc=$?`, inspect the relevant lines and exit with that status. Check the first failing step. Distinguish application regressions from missing system codecs, toolchain, dependency, network or runner failures. Keep warnings visible. Avoid speculative retries, unrelated rewrites and duplicate investigations.
- Before pausing, commit a coherent milestone to the task branch and push when authorized. Put a short checkpoint in the handoff or PR with phase and milestone, branch and SHA, completed work and files, pending work, checks with input versions, blockers and next action. Local changes and results can disappear. Check the actual branch and CI when resuming.

## During implementation

| Area | Focus first |
| --- | --- |
| UI and virtualization | `pnpm exec tsc --noEmit`, `pnpm test src/assets` or the actual affected test file. Build fresh dist before `pnpm test:e2e tests/browse.spec.ts`. Check keyboard, responsive layout and both themes. |
| SQLite and FTS | `pnpm test:rust discovery` plus migration tests, fixtures and query plans. Run discovery and organization interactions when relevant. |
| Imports and thumbnails | `pnpm test:rust import`, queue and cache unit tests, native filesystem and duplicate checks, release import profile. |
| Preview | `pnpm test:rust preview`, `pnpm test src/preview`, built-dist `pnpm test:e2e tests/preview.spec.ts`, native probe and [media workloads](preview.md). |
| Workflows | `bash .github/ci/test-scope.sh`, `actionlint`, inspect real job steps and uploaded artifacts. |
| Shared dependencies, security, infrastructure or uncertain impact | Expand to all relevant checks immediately. Never infer native correctness from the browser bridge. |

## Finish a phase

Run the full gates. These commands share a freshly built frontend within one unchanged checkout. Rebuild after any frontend, dependency, toolchain or configuration change. Standalone `pnpm test:native` includes a build. A normal `pnpm tauri build` always runs its build hook. Reserve the prebuilt override for same-job validation with fresh inputs.

```bash
set -eo pipefail
pnpm build
pnpm test
pnpm test:e2e
cargo fmt --manifest-path src-tauri/Cargo.toml --check
pnpm test:rust
pnpm run test:native:prebuilt
node scripts/media.mjs
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager -- --ignored --test-threads=1 --nocapture
```

Use a graphical session or headless Linux runner with D-Bus, WebKit media temp access and sufficient timeout. Keep the native smoke, media release probe and uninstrumented production builds distinct. Review actual codec results, traces, security and dependency diagnostics. Require fresh independent CI evidence on Windows x64, macOS ARM64 and Linux x64 for product and infrastructure changes, including installer download, byte comparison and DMG verification. Never distribute smoke or benchmark binaries.

For [backup and recovery](backup-recovery.md), run `pnpm test:rust backup`, `pnpm test:rust health`, the backup session tests and `tests/backup.spec.ts` during development. The native test takes and restores a disposable recovery point. For CPU and peak RSS, prefix the serial release command above with `python scripts/measure-backup.py` (psutil, 50 ms samples). This runs the same suite once. Report synthetic 100K and 500K catalog scale separately from the 132 generated JPEG originals, extra managed import, logical payload and new bytes. Page latency measures backend 80-row requests during backup. It excludes UI rendering.

### Performance

For collection changes, run the [isolated extension, clipboard, watched folder and concurrent release probes](integrations.md#build-and-verify).

Keep the [board storage, navigation and export probes](moodboards.md#verification) for canvas changes.

Keep the [editor release and browsing probes](image-editing.md#verification) for editing changes. The default desktop check also exercises a real PNG proof and derived import on a disposable library.

Include the [font collection profiles](fonts.md#release-workloads) for typography changes. Keep the native disposable-font smoke on all desktop runners.

Keep all previous workloads and acceptance criteria. Follow [baseline](performance.md), [imports](phase-two-performance.md), [four layouts](phase-three-performance.md), [organization](organization.md), [discovery](discovery.md) and [preview](preview.md). Use comparable release builds and hardware. Record app and WebView CPU, RSS and proportional memory, I/O, frame times, recovery and GPU where available. Report misses and unknowns. Do not treat passing functional tests as proof of timing targets.

Keep 100K startup under 2 s, idle CPU below 1%, near-zero idle I/O, idle and browsing RAM under 150 and 300 MB where feasible, scrolling and pan near 60 FPS, selection, tag completion and thumbnail feedback under 50 ms, indexed search and cached preview under 100 ms and common indexed filters under 150 ms.

Use fresh writable libraries outside the checkout. Generate 1K, 10K, 100K and 500K datasets as documented. Each discovery run needs a new destination with both DAM_SEARCH_FIXTURE and DAM_ORG_FIXTURE set to 1 for the large metadata profiles. Never share mutable DBs, sidecars, media leases or caches across trials. Preserve generation, migration, FTS, hashing, recovery and rebuild measurements. Reuse only isolated immutable source sets for matching generator revision, sizes, tool versions and file digests. Regenerate on any change or uncertainty. Keep test workspaces disposable and clean them up when no longer needed.

Run the [color workloads](colors.md) as well. Keep cached palette display below 50 ms and common indexed color searches below 150 ms. Check post-index CPU and memory recovery.

Run the [duplicate and batch workloads](duplicates.md) in the release suite above. Record the full group pass separately from virtualized browsing. Check fingerprint counts and the shared queue after the color profile.

Run the [Phase 9.1 controls](phase-nine-one-performance.md) for fresh versus reused queries, blank-window memory, repeated open and close, and sustained media recovery.

## CI and future private operation

See [workflow decisions and transition plan](ci.md). Keep development public through the first production release. Only change visibility, allowances or publication settings with explicit owner approval.

For collection changes also run the [MV3, host and watcher checks](integrations.md#build-and-verify). Keep extension testing isolated from personal browser profiles.

### Production audit

See [production readiness](production-readiness.md) and [distribution inputs](distribution-audit.md). Run `pnpm audit`, `cargo audit -f src-tauri/Cargo.lock`, `cargo audit -f connector/Cargo.lock` with current advisory data, and `python scripts/distribution-audit.py --check` with the reviewed three-target dependency cache. After the uninstrumented package build, run `node scripts/check-production.mjs src-tauri/target/release` (insert the target triple before release when cross-targeting). CI checks the exact renderer and executable on each desktop job before upload. Retain the independent download and binary comparison.
