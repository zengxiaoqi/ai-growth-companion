#!/bin/sh
set -eu

vector=${VECTOR_DIR:-/video-remotion/public/assets/vector}
seed=${VECTOR_SEED_DIR:-/opt/seed/vector}
generated=${GENERATED_DIR:-/video-remotion/public/.generated}
storage=${STORAGE_DIR:-/app/storage}

mkdir -p "$vector" "$generated" "$storage"
# A named volume hides the image's vector directory. Seed only a truly empty volume.
if [ -d "$seed" ] && [ -f "$seed/manifest.json" ] \
  && [ -z "$(find "$vector" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  cp -a "$seed"/. "$vector"/
fi

# Top-level ownership only: recursive chown on every boot delays healthcheck.
chown "${ASSET_OWNER:-node:node}" "$vector" "$generated" "$storage" 2>/dev/null || true
if [ "${LINGXI_SKIP_EXEC:-0}" = 1 ]; then
  exit 0
fi
# Compose runs backend as root (as before this entrypoint existed); do not
# downgrade via su, which broke startup health on InstaBox.
exec "$@"
