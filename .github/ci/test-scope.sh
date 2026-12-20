#!/usr/bin/env bash
# Exercise Git's real pathspec and rename handling, without a remote.
set -euo pipefail
scope="$PWD/.github/ci/scope.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.name fixture
git config user.email test@example.invalid
commit() { git add -A && git commit -qm fixture; }
check() {
  local expected=$1 event=$2 parent=$3 result
  result=$(bash "$scope" "$event" "$parent")
  if [[ "$result" != "desktop=$expected" ]]; then
    echo "Unexpected $result for $event at $(git rev-parse HEAD)" >&2
    exit 1
  fi
}
echo initial > app.rs
commit
base=$(git rev-parse HEAD)
check true push "$base"
mkdir docs
touch README.md AGENTS.md docs/design.md
commit
check false pull_request "$base"
check false push "$base"
check true workflow_dispatch "$base"
check true pull_request ""
git mv app.rs docs/moved.md
commit
check true pull_request HEAD # invalid input
check true pull_request "$(git rev-parse HEAD^)"
for file in src/App.tsx src-tauri/src/main.rs src-tauri/migrations/006.sql \
    src-tauri/src/preview/sound.rs tests/samples/test.wav pnpm-lock.yaml \
    src-tauri/Cargo.lock .github/workflows/desktop.yml docs/script.js unknown; do
  mkdir -p "$(dirname "$file")"
  touch "$file"
  echo update >> README.md
  commit
  check true pull_request "$(git rev-parse HEAD^)"
done
echo update >> README.md
commit
check true push "$base" # multiple commits, including code
echo 'Workflow scope checks passed'
