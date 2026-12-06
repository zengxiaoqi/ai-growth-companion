#!/usr/bin/env bash
# Encode a rendered PNG sequence into a human-review preview MP4.
#   tools/encode_preview.sh <frames-dir> <output.mp4> [fps]
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "usage: $0 <frames-dir> <output.mp4> [fps]" >&2
  exit 2
fi

frames_dir=$1
output=$2
fps=${3:-30}

if [[ ! -d "$frames_dir" ]]; then
  echo "frames directory not found: $frames_dir" >&2
  exit 2
fi
first=$(find "$frames_dir" -maxdepth 1 -name 'frame-*.png' | sort | head -n 1)
if [[ -z "$first" ]]; then
  echo "no frame-*.png under $frames_dir" >&2
  exit 2
fi

ffmpeg -y -hide_banner -loglevel error \
  -framerate "$fps" -start_number 1 \
  -i "$frames_dir/frame-%04d.png" \
  -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p \
  -movflags +faststart "$output"

ffprobe -v error -select_streams v:0 -count_frames \
  -show_entries stream=codec_name,width,height,pix_fmt,nb_read_frames \
  -show_entries format=duration -of json "$output"
