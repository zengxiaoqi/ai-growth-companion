"""Stage geometry and camera framing for the Blender P0 templates.

This is a Python translation of the parts of
`src/video-remotion/src/character/{pose,setpiece,stage-layout}.ts` that decide
how big the scene is and how the camera frames it. Keeping the numbers here in
sync with the Three.js stage is what makes the A/B comparison fair: both
renderers frame the same world with the same FOV and the same ground line.

Coordinate systems:
  - "three" space (the source of truth in the TypeScript code): +x right,
    +y up, +z towards the viewer.
  - Blender space: +x right, +y away from the viewer, +z up.
  - Conversion: (x, y, z)_three -> (x, -z, y)_blender.
"""

from __future__ import annotations

import math

# ---------------------------------------------------------------------------
# Character proportions (pose.ts SPEC / ACTOR)
# ---------------------------------------------------------------------------

SPEC = {
    "torso_r": 0.3,
    "shoulder": (0.28, 0.42, 0.02),
    "hip_joint": (0.14, -0.12, 0.0),
    "arm_len": 0.54,
    "leg_len": 0.52,
    "head_y": 0.72,
    "head_r": 0.29,
    "stand_hip_y": 0.66,
}

BALL_RADIUS = 0.26
SLIDE_SEAT_LIFT = 0.27
SLIDE_STAND_AHEAD = 0.8

# ---------------------------------------------------------------------------
# Slide setpiece (setpiece.ts SLIDE / LADDER)
# ---------------------------------------------------------------------------

SLIDE = {
    "deck_thickness": 0.12,
    "deck_width": 1.4,
    "rail_half": 0.72,
    "rail_height": 0.18,
    "rail_thickness": 0.1,
    "rail_lift": 0.09,
    "platform_width": 1.6,
    "platform_thickness": 0.12,
    "platform_inset": 0.75,
    "top_post_radius": 0.08,
    "top_post_inset": 1.2,
    "top_post_half_z": 0.6,
    "top_post_foot": 0.1,
    "post_lift": 0.06,
    "end_post_radius": 0.07,
    "end_post_inset": 0.3,
    "end_post_half_z": 0.5,
    "end_post_foot": 0.06,
    "ladder_inset": 1.5,
    "ladder_foot": 0.12,
}

LADDER = {
    "rail_half": 0.33,  # SPEC.torso_r * 2 * 1.1 / 2
    "rung_start": 0.04,
    "step": 0.21,
    "side_post_radius": 0.05,
    "side_rung_radius": 0.04,
    "side_rung_length": 0.66,
}

# ---------------------------------------------------------------------------
# Plant setpiece. One deterministic grow action: seed -> sprout -> stem ->
# leaves -> bud -> bloom. Every dimension here is shared by the builder, the
# motion sampler and the camera framing, exactly like the slide constants.
# ---------------------------------------------------------------------------

PLANT = {
    "pot_radius": 0.58,
    "pot_top_radius": 0.64,
    "pot_height": 0.9,
    "soil_radius": 0.52,
    "soil_y": 0.88,
    "stem_base_y": 0.9,
    "stem_top_y": 3.2,
    "stem_radius": 0.062,
    "stem_segments": 10,
    "leaf_nodes": (1.34, 1.66, 1.98, 2.3, 2.62, 2.92),
    "leaf_len": 0.62,
    "leaf_width": 0.24,
    "petal_len": 0.36,
    "petal_width": 0.2,
    "petal_orbit": 0.24,
    "petal_count": 8,
    "flower_center_r": 0.16,
}


def plant_bounds() -> dict[str, float]:
    """Bounding box of pot, leaf spread and the fully open flower."""
    reach = max(
        PLANT["petal_orbit"] + PLANT["petal_len"],
        PLANT["pot_top_radius"],
        PLANT["leaf_len"] + 0.08,
    )
    return {
        "minX": -reach,
        "maxX": reach,
        "minY": 0.0,
        "maxY": PLANT["stem_top_y"] + PLANT["petal_len"] + 0.08,
    }

# ---------------------------------------------------------------------------
# Screen constants (stage-layout.ts STAGE)
# ---------------------------------------------------------------------------

STAGE = {
    "width": 1920,
    "height": 1080,
    "center_x": 960,
    "title_band_bottom": 121,
    "title_gap": 30,
    "ground_y": 856,
    "safe_x": 72,
}

SUBJECT_TOP = STAGE["title_band_bottom"] + STAGE["title_gap"]
SUBJECT_BAND = STAGE["ground_y"] - SUBJECT_TOP

CAMERA_FOV = 40.0
SHOT_FILL = {"wide": 0.62, "medium": 0.62, "close": 0.92}
PPU_LIMIT = {"min": 110.0, "max": 560.0}


def to_blender(point: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = point
    return (x, -z, y)


def rotate_z_three(local: tuple[float, float, float], rot: float) -> tuple[float, float, float]:
    c = math.cos(rot)
    s = math.sin(rot)
    return (local[0] * c - local[1] * s, local[0] * s + local[1] * c, local[2])


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def slide_top_y(start_y: float) -> float:
    return start_y + SLIDE["platform_thickness"] + SLIDE["rail_height"]


def slide_deck_angle(start, end) -> float:
    return math.atan2(end[1] - start[1], end[0] - start[0])


def slide_ladder_x(start, end) -> float:
    return start[0] - math.cos(slide_deck_angle(start, end)) * SLIDE["ladder_inset"]


def ladder_rung_ys(top_y: float) -> list[float]:
    count = max(2, int((top_y - LADDER["rung_start"]) / LADDER["step"]) + 1)
    return [LADDER["rung_start"] + i * LADDER["step"] for i in range(count)]


def actor_head_top(root_y: float, scale: float = 1.0) -> float:
    return root_y + (SPEC["head_y"] + SPEC["head_r"]) * scale


def slide_bounds(start, end, scale: float = 1.0) -> dict[str, float]:
    """Bounding box of the slide plus the actor, mirroring setpiece.slideBounds."""
    sx, sy = start[0], start[1]
    ex, ey = end[0], end[1]
    dx = ex - sx
    dy = ey - sy
    length = math.hypot(dx, dy) or 1.0
    cos = dx / length
    sin = dy / length

    mid_x = (sx + ex) / 2
    mid_y = (sy + ey) / 2
    half_x = (length / 2) * abs(cos) + (SLIDE["deck_thickness"] / 2) * abs(sin)
    half_y = (length / 2) * abs(sin) + (SLIDE["deck_thickness"] / 2) * abs(cos)

    min_x = mid_x - half_x
    max_x = mid_x + half_x
    min_y = 0.0
    max_y = max(mid_y + half_y, slide_top_y(sy))

    def add_box(cx: float, cy: float, hx: float, hy: float) -> None:
        nonlocal min_x, max_x, min_y, max_y
        min_x = min(min_x, cx - hx)
        max_x = max(max_x, cx + hx)
        min_y = min(min_y, cy - hy)
        max_y = max(max_y, cy + hy)

    add_box(mid_x, mid_y + SLIDE["rail_lift"], half_x, half_y + SLIDE["rail_height"] / 2)
    add_box(
        sx - cos * SLIDE["platform_inset"],
        sy + SLIDE["platform_thickness"] / 2,
        SLIDE["platform_width"] / 2,
        SLIDE["platform_thickness"] / 2,
    )
    add_box(sx - cos * SLIDE["top_post_inset"], sy / 2, SLIDE["top_post_radius"], sy / 2)
    add_box(
        ex - SLIDE["end_post_inset"],
        ey / 2,
        SLIDE["end_post_radius"],
        max(0.12, ey - SLIDE["end_post_foot"]) / 2,
    )
    add_box(
        sx - cos * SLIDE["ladder_inset"],
        sy / 2,
        LADDER["side_rung_length"] / 2,
        sy / 2,
    )

    seated = actor_head_top(sy + SLIDE_SEAT_LIFT, scale)
    standing = actor_head_top(max(ey, SPEC["stand_hip_y"]), scale)
    max_y = max(max_y, seated, standing)
    stand_x = ex + 0.8
    max_x = max(max_x, stand_x + (SPEC["torso_r"] * scale))
    min_x = min(min_x, stand_x - (SPEC["torso_r"] * scale))
    return {"minX": min_x, "maxX": max_x, "minY": min_y, "maxY": max_y}


def framing_for(bounds: dict[str, float], subject_height: float, shot: str) -> dict[str, float]:
    """Camera framing that matches stage-layout.framingFor pixel for pixel."""
    content_h = max(0.2, bounds["maxY"] - bounds["minY"])
    subject = max(0.2, subject_height)
    width = max(0.4, bounds["maxX"] - bounds["minX"])
    ppu_fit_width = (STAGE["width"] - 2 * STAGE["safe_x"]) / width
    fill = SHOT_FILL[shot]
    ppu = clamp(
        min(
            (SUBJECT_BAND * fill) / subject,
            SUBJECT_BAND / content_h,
            ppu_fit_width,
        ),
        PPU_LIMIT["min"],
        PPU_LIMIT["max"],
    )
    center_x = (bounds["minX"] + bounds["maxX"]) / 2
    tan_half = math.tan(math.radians(CAMERA_FOV) / 2)
    return {
        "shot": shot,
        "ppu": ppu,
        "groundY": STAGE["ground_y"],
        "originX": STAGE["center_x"] - center_x * ppu,
        "worldCenterX": center_x,
        "cameraZ": STAGE["height"] / (2 * ppu * tan_half),
        "lookY": (STAGE["ground_y"] - STAGE["height"] / 2) / ppu,
        "lookX": center_x,
        "fov": CAMERA_FOV,
    }
