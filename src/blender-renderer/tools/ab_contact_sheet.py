"""Compose a labelled Three.js / Blender A/B contact sheet.

Example:
    python3 tools/ab_contact_sheet.py \
        --three-dir out/ab-slide-three --blender-dir out/official/bear-slide \
        --frames 0,44,89 --out out/ab-slide-sheet.png \
        --title "小熊滑滑梯 A/B" --left-label "Three.js stage" --right-label "Blender 4.2 Cycles"

Three.js stills use the Remotion frame index (`three-0000.png`); Blender frames
are 1-based (`frame-0001.png`), so frame f maps to f + 1.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = (
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/System/Library/Fonts/PingFang.ttc",
)


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    raise SystemExit(f"no CJK font found; expected one of {', '.join(FONT_CANDIDATES)}")


def fit(path: Path, width: int) -> Image.Image:
    image = Image.open(path).convert("RGB")
    height = round(image.height * width / image.width)
    return image.resize((width, height), Image.LANCZOS)


def tagged(image: Image.Image, label: str, font: ImageFont.FreeTypeFont) -> Image.Image:
    canvas = image.copy()
    draw = ImageDraw.Draw(canvas, "RGBA")
    pad = max(8, canvas.width // 100)
    bbox = draw.textbbox((0, 0), label, font=font)
    draw.rectangle(
        (0, 0, bbox[2] + 2 * pad, bbox[3] + 2 * pad),
        fill=(15, 23, 42, 210),
    )
    draw.text((pad, pad), label, font=font, fill=(248, 250, 252, 255))
    return canvas


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--three-dir", required=True, type=Path)
    parser.add_argument("--blender-dir", required=True, type=Path)
    parser.add_argument("--frames", required=True, help="comma separated Remotion frame indexes")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--title", default="Three.js / Blender A/B")
    parser.add_argument("--left-label", default="Three.js")
    parser.add_argument("--right-label", default="Blender")
    parser.add_argument("--tile-width", type=int, default=960)
    parser.add_argument("--gap", type=int, default=12)
    args = parser.parse_args()

    frames = [int(item) for item in args.frames.split(",") if item.strip()]
    title_font = load_font(args.tile_width // 20)
    tag_font = load_font(args.tile_width // 34)

    tiles: list[tuple[Image.Image, Image.Image]] = []
    for frame in frames:
        three_path = args.three_dir / f"three-{frame:04d}.png"
        blender_path = args.blender_dir / f"frame-{frame + 1:04d}.png"
        if not three_path.exists():
            raise SystemExit(f"missing {three_path}")
        if not blender_path.exists():
            raise SystemExit(f"missing {blender_path}")
        tiles.append((fit(three_path, args.tile_width), fit(blender_path, args.tile_width)))

    tile_height = tiles[0][0].height
    header = title_font.size * 3
    gap = args.gap
    width = len(frames) * args.tile_width + (len(frames) + 1) * gap
    height = header + 2 * tile_height + 3 * gap

    sheet = Image.new("RGB", (width, height), (241, 245, 249))
    draw = ImageDraw.Draw(sheet)
    title_bbox = draw.textbbox((0, 0), args.title, font=title_font)
    draw.text(
        ((width - title_bbox[2]) // 2, (header - title_bbox[3]) // 2),
        args.title,
        font=title_font,
        fill=(15, 23, 42),
    )

    for index, frame in enumerate(frames):
        x = gap + index * (args.tile_width + gap)
        y_top = header + gap
        y_bottom = y_top + tile_height + gap
        three, blender = tiles[index]
        sheet.paste(tagged(three, f"{args.left_label} · f{frame}", tag_font), (x, y_top))
        sheet.paste(tagged(blender, f"{args.right_label} · f{frame}", tag_font), (x, y_bottom))

    args.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.out)
    print(f"wrote {args.out} ({sheet.width}x{sheet.height})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
