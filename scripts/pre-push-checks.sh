#!/usr/bin/env bash
# The full local gate, run only when a push updates master (see .husky/pre-push).
# A branch push relies on the pull request's CI instead, plus commit-time lint/autofix/fallow.
# E2E is not part of this: it needs a live backend and GitHub Actions owns it.
set -euo pipefail

# One task at a time. Running the five suites together starves timing-sensitive tests into their
# 15s timeout (file-tree-partition, process-group kill, breakoutAccess, import-driver rollback),
# and a gate that flakes is worse than one that is slower. A direct master push is rare; CI runs
# the same suites in parallel on separate machines.
echo "Running master pre-push checks (every workspace, not just the ones that changed)..."
echo "→ pnpm turbo run typecheck test --concurrency=1 --filter=@workspace/shared --filter=chatroom-cli --filter=@workspace/backend --filter=@workspace/webapp --filter=@workspace/local"
pnpm turbo run typecheck test \
  --concurrency=1 \
  --filter=@workspace/shared \
  --filter=chatroom-cli \
  --filter=@workspace/backend \
  --filter=@workspace/webapp \
  --filter=@workspace/local

echo "All pre-push checks passed. Proceeding with push."
