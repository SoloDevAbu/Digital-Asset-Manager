# Digital Asset Manager

Phase 5 adds offline discovery to four virtualized browsing modes, grouped sorting and range selection. Read docs/discovery.md before editing queries, saved definitions or schema 5. Read docs/organization.md before editing relationships or history. Preserve managed imports, thumbnails, Trash, portable libraries, metadata and settings. See docs/browsing.md. Keep AI, editing, playback and moodboards for later phases. All runtime processing stays local. Preserve CSP, native session isolation and bounded caches. Never distribute fixture assets, smoke hooks or profiling code.

Use the existing isolated Cloud checkout. Create a worktree only on explicit request. In Cloud run `source /workspace/.dam/activate` per Bash shell. Use Node 24, pnpm 11.25.0 and Rust 1.96.0. Keep lockfiles synchronized. Start a browser preview with `pnpm dev --host 0.0.0.0` on port 3000 or reuse an existing server. This preview uses simulated data. Exercise native libraries with the Rust tests and native smoke runner.

Run `pnpm build`, `pnpm test`, `pnpm test:e2e`, `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, `pnpm test:rust` and `pnpm test:native` before handoff. Inspect reports and GitHub Actions results. See README.md and docs/architecture.md for fixture generation, benchmarks and migration invariants. Keep schema, rank indexes and FTS updates transactional.
