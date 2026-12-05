#!/usr/bin/env bash
# Stage the breakout image build context from the packed CLI tarball.
# Writes chatroom-cli.tgz (the tarball) and chatroom-cli.deps.json (its package.json with the
# version zeroed, so the dependency layer keeps its cache key across CLI releases).
set -euo pipefail
tgz="${1:?usage: stage-context.sh <chatroom-cli-*.tgz>}"
dir="$(cd "$(dirname "$0")" && pwd)"
cp "$tgz" "$dir/chatroom-cli.tgz"
tar -xzOf "$tgz" package/package.json | node -e '
  const p = JSON.parse(require("fs").readFileSync(0, "utf8"));
  p.version = "0.0.0";
  process.stdout.write(JSON.stringify(p, null, 2) + "\n");
' > "$dir/chatroom-cli.deps.json"
