#!/bin/sh
# Generate the self-hosted admin key from the shared backend credentials volume,
# run the codegen command, and restore the host owner of the generated files.
set -e

if [ -z "${CONVEX_SELF_HOSTED_ADMIN_KEY:-}" ]; then
  CONVEX_SELF_HOSTED_ADMIN_KEY="$(cd /convex && ./generate_admin_key.sh)"
  export CONVEX_SELF_HOSTED_ADMIN_KEY
fi

CONVEX_SELF_HOSTED_URL="${CONVEX_SELF_HOSTED_URL:-http://convex-backend:3210}"
export CONVEX_SELF_HOSTED_URL

GENERATED_DIR=/workspace/services/backend/convex/_generated
GENERATED_OWNER=""
if [ -d "$GENERATED_DIR" ]; then
  GENERATED_OWNER="$(stat -c '%u:%g' "$GENERATED_DIR" 2>/dev/null || true)"
fi

status=0
"$@" || status=$?

# Restore the owner even on failure so a partial write cannot leave root-owned
# files in the host bind mount.
if [ -n "$GENERATED_OWNER" ]; then
  chown -R "$GENERATED_OWNER" "$GENERATED_DIR" 2>/dev/null || true
fi

exit "$status"
