#!/bin/sh
set -eu

vector=${VECTOR_DIR:-/video-remotion/public/assets/vector}
seed=${VECTOR_SEED_DIR:-/opt/seed/vector}
generated=${GENERATED_DIR:-/video-remotion/public/.generated}
storage=${STORAGE_DIR:-/app/storage}

# A named volume hides the image's vector directory. Seed only a truly empty volume.
if [ -d "$seed" ] && [ -f "$seed/manifest.json" ] \
  && [ -z "$(find "$vector" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  cp -a "$seed"/. "$vector"/
fi

chown -R "${ASSET_OWNER:-node:node}" "$vector" "$generated" "$storage"
if [ "${LINGXI_SKIP_EXEC:-0}" = 1 ]; then
  exit 0
fi
exec su -s /bin/sh node -c 'exec "$@"' sh "$@"
