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
# Magnet setpiece. One deterministic attract action: iron objects resting on a
# platform accelerate along a straight line to the pole faces of a horseshoe
# magnet and stay attached. The magnet stands on the platform with its opening
# towards +x, so a front-on camera reads the U shape and both poles at once.
# Every dimension here is shared by the builder, the motion sampler and the
# camera framing, exactly like the slide and plant constants.
# ---------------------------------------------------------------------------

MAGNET = {
    # Platform: wide enough for the widest registry-legal start position
    # (objects=3, distance=2.5 -> x 3.5), so no object ever starts off the edge.
    "platform_top_y": 0.2,
    "platform_min_x": -2.8,
    "platform_max_x": 3.9,
    "platform_half_depth": 1.3,
    # Horseshoe magnet: arch on the left, two arms stacked vertically, pole
    # faces at x = pole_x. Everything the objects touch stays at x > pole_x.
    "arch_x": -2.4,
    "bar_thickness": 0.5,
    "arm_height": 0.56,
    "arm_gap": 0.44,
    "arm_depth": 0.6,
    "pole_x": -0.3,
    "tip_length": 0.42,
    # Iron objects. The template always ships three; a job picks how many act.
    "object_count": 3,
    "object_half_x": (0.1, 0.17, 0.15),
    "object_half_y": (0.1, 0.055, 0.112),
    "nail_radius": 0.032,
    "nail_head_flatten": 0.55,
    "clip_minor_radius": 0.022,
    # Contact slots: which pole an object sticks to and how far it sits from
    # that arm's centre line. Three slots fit inside one arm without touching.
    "lane_poles": (0, 1, 0),
    "lane_offsets": (-0.14, 0.0, 0.14),
    # Extra rest distance per object, so the starting row reads as "scattered".
    "scatter": 0.5,
    # Timeline: every object travels the same number of frames, stagger only
    # delays the start, and the last frames hold the attached state.
    "min_travel_frames": 12,
    "hold_frames": 6,
}


def magnet_top_y() -> float:
    return MAGNET["platform_top_y"] + MAGNET["arm_height"] * 2 + MAGNET["arm_gap"]


def magnet_arm_center_y(pole: int) -> float:
    """Height of one arm's centre line (0 = lower arm, 1 = upper arm)."""
    base = MAGNET["platform_top_y"]
    if pole == 0:
        return base + MAGNET["arm_height"] / 2
    return base + MAGNET["arm_height"] * 1.5 + MAGNET["arm_gap"]


def magnet_contact_point(index: int) -> tuple[float, float, float]:
    """Slot on the pole face where object `index` ends up, near edge at pole_x."""
    half_x = MAGNET["object_half_x"][index]
    center_y = magnet_arm_center_y(MAGNET["lane_poles"][index]) + MAGNET["lane_offsets"][index]
    return (MAGNET["pole_x"] + half_x, center_y, 0.0)


def magnet_start_point(index: int, distance: float) -> tuple[float, float, float]:
    """Resting spot on the platform, `distance` in front of the pole face."""
    half_x = MAGNET["object_half_x"][index]
    half_y = MAGNET["object_half_y"][index]
    x = MAGNET["pole_x"] + half_x + distance + index * MAGNET["scatter"]
    return (x, MAGNET["platform_top_y"] + half_y, 0.0)


def magnet_bounds() -> dict[str, float]:
    """Bounding box of the platform and the magnet; objects never leave it."""
    return {
        "minX": MAGNET["platform_min_x"],
        "maxX": MAGNET["platform_max_x"],
        "minY": 0.0,
        "maxY": magnet_top_y(),
    }


# ---------------------------------------------------------------------------
# Water-cycle setpiece. One deterministic cycle action: evaporation ->
# condensation -> precipitation. The cloud starts over the sea (where the
# vapour comes from) and drifts over the land while it grows, so the rain
# falls on the slope the river runs down and the picture closes the loop.
# Every dimension here is shared by the builder, the motion sampler and the
# camera framing, exactly like the slide, plant and magnet constants.
# ---------------------------------------------------------------------------

WATER = {
    # Sea surface is the ground line (y = 0) and runs to the horizon.
    "sea_size": 200.0,
    # Land slope rising from the shore; the river runs down the same line.
    "land_start_x": 1.2,
    "land_end_x": 5.0,
    "land_top_y": 2.6,
    "land_half_z": 3.0,
    # Flat top behind the slope and how far the landmass is sunk below the sea,
    # so the slope reads as solid ground instead of a floating slab.
    "land_plateau": 0.6,
    "land_base_y": -0.3,
    "river_half_z": 0.35,
    "river_thickness": 0.06,
    "river_lift": 0.03,
    # Hill behind the slope: depth cue that never hides the slope itself.
    "hill_x": 4.6,
    "hill_z": -3.2,
    "hill_radius": 2.2,
    "hill_height": 3.4,
    # Sun over the sea: it is what drives the evaporation.
    "sun_x": -4.6,
    "sun_y": 4.3,
    "sun_z": -3.4,
    "sun_radius": 0.6,
    # Cloud: over the sea during evaporation, over the land while it rains.
    "cloud_start_x": -1.8,
    "cloud_end_x": 2.6,
    "cloud_y": 3.5,
    "cloud_z": -0.4,
    "cloud_min_scale": 0.35,
    # (x, y, radius) of each puff, relative to the cloud centre at scale 1.
    "cloud_puffs": (
        (0.0, 0.0, 0.62),
        (-0.62, -0.06, 0.46),
        (0.66, -0.04, 0.5),
        (-0.28, 0.24, 0.42),
        (0.3, 0.22, 0.44),
    ),
    # Drops the template always ships; a job picks how many act.
    "evap_count": 8,
    "rain_count": 12,
    "drop_radius": 0.11,
    "evap_x_min": -3.4,
    "evap_x_max": -0.2,
    # Rain falls under the cloud once it has reached the land.
    "rain_x_min": 1.8,
    "rain_x_max": 3.4,
    "evap_start_y": 0.12,
    "evap_end_y": 3.0,
    "rain_start_y": 3.1,
    "rain_drop_stretch": 1.7,
    # Timeline: three equal phases (evaporation / condensation / precipitation).
    "phase_count": 3,
    "evap_cycle_frames": 40,
    "rain_cycle_frames": 26,
    # Drops keep rising after their phase, at this scale, so the loop stays readable.
    "idle_drop_scale": 0.5,
}


def water_land_y(x: float) -> float:
    """Height of the slope surface at `x`; the sea (and anything left of the shore) is 0."""
    if x <= WATER["land_start_x"]:
        return 0.0
    span = WATER["land_end_x"] - WATER["land_start_x"]
    return min(WATER["land_top_y"], (x - WATER["land_start_x"]) * WATER["land_top_y"] / span)


def water_bounds() -> dict[str, float]:
    """Bounding box of the sun, the slope and the fully grown cloud."""
    puff_top = max(puff[1] + puff[2] for puff in WATER["cloud_puffs"])
    return {
        "minX": WATER["sun_x"] - WATER["sun_radius"],
        "maxX": WATER["land_end_x"] + WATER["land_plateau"],
        "minY": 0.0,
        "maxY": max(WATER["sun_y"] + WATER["sun_radius"], WATER["cloud_y"] + puff_top),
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
