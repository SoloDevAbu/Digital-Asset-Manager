# Digital Asset Manager development

Keep work limited to environment verification until the owner approves core features. Preserve offline operation, local assets and the restrictive production CSP. Keep the native-smoke feature out of distributed binaries.

Use the existing isolated Cloud checkout. Create a worktree only on explicit request. In Cloud, run `source /workspace/.dam/activate` in each Bash shell. Use pnpm 11.25.0, Node 24 and Rust 1.96.0. Keep both lockfiles in sync with deliberate dependency changes.

Run `pnpm dev --host 0.0.0.0` on port 3000 for Cloud preview. Verify the Check setup button. Reuse an existing server when available.

Before handoff run `pnpm build`, `pnpm test`, `pnpm test:e2e`, `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, `pnpm test:rust` and `pnpm test:native`. Inspect the screenshot and logs in reports. Follow README.md for packaging and GitHub Actions diagnostics. Report platform checks separately from Linux results.
