#!/usr/bin/env python3
"""Pixel-level determinism check for two Blender PNG sequences.

Blender embeds a creation timestamp in every PNG, so file SHA-256 differs even
when the rendered pixels are identical. This tool hashes the decoded RGB pixels
instead and reports the largest per-channel difference.

    python3 tools/compare_renders.py out/run-a out/run-b --all

Requires Pillow (already used by the QA scripts in this repo).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops


def frame_files(directory: Path) -> list[Path]:
    files = sorted(directory.glob("frame-*.png"))
    if not files:
        raise SystemExit(f"no frame-*.png under {directory}")
    return files


def pixel_digest(path: Path) -> str:
    with Image.open(path) as image:
        rgb = image.convert("RGB")
        return hashlib.sha256(rgb.tobytes()).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("run_a")
    parser.add_argument("run_b")
    parser.add_argument("--frames", help="comma-separated frame numbers (default: first, middle, last)")
    parser.add_argument("--all", action="store_true", help="compare every frame")
    parser.add_argument("--json", help="write a JSON report to this path")
    args = parser.parse_args()

    a_dir = Path(args.run_a)
    b_dir = Path(args.run_b)
    a_files = frame_files(a_dir)
    b_files = frame_files(b_dir)
    if len(a_files) != len(b_files):
        raise SystemExit(f"frame count differs: {len(a_files)} vs {len(b_files)}")

    if args.all:
        selected = list(range(len(a_files)))
    elif args.frames:
        wanted = {int(item) for item in args.frames.split(",") if item.strip()}
        selected = [index for index, path in enumerate(a_files) if int(path.stem.split("-")[1]) in wanted]
    else:
        selected = sorted({0, len(a_files) // 2, len(a_files) - 1})

    records = []
    all_equal = True
    for index in selected:
        a_path = a_files[index]
        b_path = b_files[index]
        a_hash = pixel_digest(a_path)
        b_hash = pixel_digest(b_path)
        with Image.open(a_path) as image_a, Image.open(b_path) as image_b:
            diff = ImageChops.difference(image_a.convert("RGB"), image_b.convert("RGB"))
            max_diff = max(channel[1] for channel in diff.getextrema())
        equal = a_hash == b_hash and max_diff == 0
        all_equal = all_equal and equal
        records.append(
            {
                "frame": int(a_path.stem.split("-")[1]),
                "a": a_hash,
                "b": b_hash,
                "equal": equal,
                "maxChannelDiff": max_diff,
            }
        )

    report = {"frameCount": len(a_files), "compared": records, "allEqual": all_equal}
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.json:
        Path(args.json).write_text(text + "\n", encoding="utf-8")
    return 0 if all_equal else 1


if __name__ == "__main__":
    sys.exit(main())
