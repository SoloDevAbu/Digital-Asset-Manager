#!/usr/bin/env bash
# Only a known, nonempty, all-documentation diff is exempt. Check the actual
# merge tree against its base so PRs with earlier code commits still run.
set -euo pipefail
event=$1
base=$2
if [[ "$event" == pull_request || "$event" == push ]] &&
   [[ "$base" =~ ^[0-9a-f]{40}$ ]] &&
   [[ "$(git rev-parse --verify -q HEAD^1)" == "$base" ]]; then
  if git diff --quiet --no-ext-diff --no-renames "$base" HEAD -- . \
      ':(top,exclude)README.md' ':(top,exclude)AGENTS.md' \
      ':(top,glob,exclude)docs/*.md'; then
    # Empty diffs and errors default to the full suite too.
    if git diff --quiet --no-ext-diff "$base" HEAD; then
      :
    elif [[ $? == 1 ]]; then
      echo desktop=false
      exit 0
    fi
  fi
fi
echo desktop=true
