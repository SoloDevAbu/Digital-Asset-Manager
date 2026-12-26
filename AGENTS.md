# Digital Asset Manager

Preserve the roadmap and gates in docs/development.md. Start at docs/architecture.md, then inspect affected code and tests. Read linked topics on demand. Avoid generated trees, fixtures and logs unless debugging. Repeat audits only after meaningful workflow changes or regressions.

React (src/App.tsx) owns UI. See assets/Grid.tsx and library/resources.ts for virtualization. Rust (src-tauri/src/main.rs) owns files and SQLite. Check library.rs and migrations/ for schema, catalog and discovery for FTS5. Keep migrations, ranks and indexes transactional. Preserve import, thumbnails, organization and preview limits, session isolation, CSP, offline privacy and originals. Prefer established commercially compatible libraries.

In Cloud use the existing checkout, no worktrees unless requested. Source /workspace/.dam/activate each shell. Check branch, diff, checkpoint and CI before resuming. Reuse valid installs and outputs. Work in testable milestones with focused checks and concise diagnostics. Fix causes before reruns.

Follow docs/development.md for final pnpm, Rust, native and release benchmark commands. Keep thresholds, supported workloads, three native platforms and installer checks. Keep CI efficient and private-ready without paid services. Use a dedicated branch and detailed PR. Never push main or auto-merge.

Include the following Git trailer on every new commit so GitHub credits the project owner as co-author.

```text
Co-authored-by: SoloDevAbu <157052083+SoloDevAbu@users.noreply.github.com>
```
