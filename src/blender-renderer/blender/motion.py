"""Deterministic motion for the two P0 Bear actions.

Ported one-to-one from `src/video-remotion/src/character/pose.ts`
(`slidePose`, `dribblePose`) so the Blender sample exercises exactly the same
choreography as the existing Three.js stage. No physics, no randomness, no
wall clock: frame in, joint targets out.
"""

from __future__ import annotations

import math

from stage import (
    BALL_RADIUS,
    MAGNET,
    PLANT,
    SLIDE_SEAT_LIFT,
    SLIDE_STAND_AHEAD,
    SPEC,
    WATER,
    actor_head_top,
    magnet_contact_point,
    magnet_start_point,
    water_land_y,
)


def smooth(t: float) -> float:
    return t * t * (3 - 2 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def mix3(a, b, t: float):
    return (lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t))


STAND_POSE = {
    "handL": (-0.36, -0.02, 0.06),
    "handR": (0.36, -0.02, 0.06),
    "footL": (-0.16, -0.62, 0.02),
    "footR": (0.16, -0.62, 0.02),
}


def slide_pose(start, end, frame: int, duration_frames: int) -> dict:
    dur = max(24, duration_frames)
    u = min(1.0, max(0.0, frame / dur))
    travel = u ** 1.5

    sx, sy = start[0], start[1]
    ex, ey = end[0], end[1]
    dx = ex - sx
    dy = ey - sy
    length = math.hypot(dx, dy) or 1.0
    nx = -dy / length
    ny = dx / length
    angle = math.atan2(dy, dx)

    p = lerp(0.04, 0.96, travel)
    px = sx + dx * p
    py = sy + dy * p
    slide_root = (px + nx * SLIDE_SEAT_LIFT, py + ny * SLIDE_SEAT_LIFT, 0.0)

    swing = math.sin(frame / 5) * 0.06
    sitting = {
        "rotZ": angle + 0.1,
        "handL": (-0.4, 0.74 + swing, 0.2),
        "handR": (0.4, 0.74 - swing, 0.2),
        "footL": (0.5, 0.12 + swing * 0.5, -0.14),
        "footR": (0.5, 0.12 - swing * 0.5, 0.14),
        "tailSwing": math.sin(frame / 8) * 0.5,
    }

    stand_t = smooth(min(1.0, max(0.0, (u - 0.9) / 0.1)))
    stand_root = (ex + (1 if dx >= 0 else -1) * SLIDE_STAND_AHEAD, SPEC["stand_hip_y"], 0.0)
    root = (
        lerp(slide_root[0], stand_root[0], stand_t),
        lerp(slide_root[1], stand_root[1], stand_t),
        lerp(slide_root[2], stand_root[2], stand_t),
    )

    return {
        "root": root,
        "rotZ": lerp(sitting["rotZ"], 0.0, stand_t),
        "handL": mix3(sitting["handL"], STAND_POSE["handL"], stand_t),
        "handR": mix3(sitting["handR"], STAND_POSE["handR"], stand_t),
        "footL": mix3(sitting["footL"], STAND_POSE["footL"], stand_t),
        "footR": mix3(sitting["footR"], STAND_POSE["footR"], stand_t),
        "tailSwing": lerp(sitting["tailSwing"], 0.0, stand_t),
        "headTilt": lerp(-0.12, 0.0, stand_t),
        "squash": 1.0,
    }


def dribble_pose(bounce: dict, ball_rest_y: float, frame: int) -> dict:
    period = int(bounce["periodFrames"])
    height = float(bounce["height"])
    rest = float(ball_rest_y)
    radius = BALL_RADIUS

    cycle_phase = (((frame % period) + period) % period) / period
    lift = abs(math.sin(math.pi * cycle_phase))
    ball_y = rest + height * lift

    ball = (0.72, ball_y, 0.15)
    contact = min(1.0, max(0.0, 1 - (ball_y - rest) / 0.14))
    squash = 1 - 0.12 * contact
    spin = frame * 0.1

    hip_y = SPEC["stand_hip_y"] - 0.07 * (1 - lift)
    root = (0.0, hip_y, 0.0)

    ball_top = ball_y + radius
    hand_hover = 0.02 + 0.26 * (1 - lift)
    hand_r = (0.72, ball_top + hand_hover - hip_y, 0.26)
    hand_l = (-0.38, -0.02 + math.sin(frame / 7) * 0.05, 0.08)
    knee_drop = 0.07 * (1 - lift)

    return {
        "pose": {
            "root": root,
            "rotZ": 0.0,
            "handL": hand_l,
            "handR": hand_r,
            "footL": (-0.16, -0.62 + knee_drop, 0.02),
            "footR": (0.16, -0.62 + knee_drop, 0.02),
            "tailSwing": math.sin(frame / 9) * 0.35,
            "headTilt": 0.18 + lift * 0.05,
            "squash": 1.0,
        },
        "ball": ball,
        "squash": squash,
        "spin": spin,
    }


def dribble_bounds(bounce: dict, ball_rest_y: float, duration_frames: int, scale: float = 1.0) -> dict[str, float]:
    half = SPEC["torso_r"] * scale
    min_x = math.inf
    max_x = -math.inf
    max_y = -math.inf
    for i in range(0, 25):
        sample = dribble_pose(bounce, ball_rest_y, int(duration_frames * i / 24))
        root = sample["pose"]["root"]
        ball = sample["ball"]
        min_x = min(min_x, root[0] - half, ball[0] - BALL_RADIUS)
        max_x = max(max_x, root[0] + half, ball[0] + BALL_RADIUS)
        max_y = max(max_y, actor_head_top(root[1], scale), ball[1] + BALL_RADIUS)
    return {"minX": min_x, "maxX": max_x, "minY": 0.0, "maxY": max_y}


def plant_growth_pose(
    frame: int,
    duration_frames: int,
    params: dict,
) -> dict:
    """Deterministic seed-to-bloom timeline.

    The stem height is the single clock: leaves unfold once the tip passes their
    node, the bud forms near the top, and the flower opens at the end. Nothing
    here reads the wall clock or uses randomness, so re-baking the same job
    window always produces identical frames.
    """
    dur = max(24, int(duration_frames))
    u = min(1.0, max(0.0, frame / dur))

    def stage(start: float, end: float) -> float:
        return smooth(min(1.0, max(0.0, (u - start) / (end - start))))

    bloom_enabled = bool(params["bloom"])

    stem_progress = stage(0.06, 0.72)
    stem_height = PLANT["stem_base_y"] + (PLANT["stem_top_y"] - PLANT["stem_base_y"]) * stem_progress
    seed_scale = 1.0 - stage(0.0, 0.1)

    leaves = []
    for node_y in PLANT["leaf_nodes"]:
        # 0 before the tip reaches the node, then a short smooth unfurl.
        reach = min(1.0, max(0.0, (stem_height - node_y + 0.2) / 0.32))
        leaves.append(smooth(reach))

    bud_scale = stage(0.6, 0.76)
    bloom_scale = stage(0.78, 0.94) if bloom_enabled else 0.0
    if bloom_scale > 0:
        bud_scale *= 1.0 - 0.85 * bloom_scale

    return {
        "stem_height": stem_height,
        "leaves": leaves,
        "seed": seed_scale,
        "bud": bud_scale,
        "bloom": bloom_scale,
        "flower_y": max(stem_height, PLANT["stem_base_y"]),
    }


# Objects a job does not use stay in the file but must not be visible; a
# negligible scale keeps them out of the frame without deleting template parts.
HIDDEN_SCALE = 0.0001


def _attract_timeline(objects: int, stagger_frames: int, duration_frames: int) -> tuple[list[int], int]:
    """Per-object start frames plus the shared travel length.

    Stagger only delays the start: every object travels the same number of
    frames and lands inside the window, leaving `hold_frames` of attached state
    at the end. A short window collapses the stagger instead of pushing an
    arrival past the last frame.
    """
    window = max(1, int(duration_frames))
    count = max(1, min(MAGNET["object_count"], int(objects)))
    hold = min(MAGNET["hold_frames"], max(0, window - 1))
    latest = window - 1 - hold
    min_travel = min(MAGNET["min_travel_frames"], max(1, latest))
    stagger = max(0, int(stagger_frames))
    starts = [max(0, min(index * stagger, latest - min_travel)) for index in range(count)]
    travel = max(1, latest - starts[-1])
    return starts, travel


def attract_arrival_frames(objects: int, stagger_frames: int, duration_frames: int) -> list[int]:
    """Frame inside the action window at which each object reaches its pole."""
    starts, travel = _attract_timeline(objects, stagger_frames, duration_frames)
    return [start + travel for start in starts]


def attract_pose(
    objects: int,
    distance: float,
    stagger_frames: int,
    frame: int,
    duration_frames: int,
) -> dict:
    """Deterministic attraction timeline for one frame.

    Each object accelerates (u**2) along a straight line from its resting spot
    to its contact slot and stays attached from then on. Objects the job does
    not use stay parked at their start with a negligible scale.
    """
    starts, travel = _attract_timeline(objects, stagger_frames, duration_frames)
    items = []
    for index in range(MAGNET["object_count"]):
        start = magnet_start_point(index, float(distance))
        if index >= len(starts):
            items.append({"index": index, "position": start, "scale": HIDDEN_SCALE, "progress": 0.0})
            continue
        u = min(1.0, max(0.0, (frame - starts[index]) / travel))
        progress = u * u
        items.append(
            {
                "index": index,
                "position": mix3(start, magnet_contact_point(index), progress),
                "scale": 1.0,
                "progress": progress,
            }
        )
    return {"items": items}


def water_cycle_pose(frame: int, duration_frames: int, params: dict) -> dict:
    """Deterministic evaporation -> condensation -> precipitation timeline.

    The phase clock is the only input. Vapour rises from the sea during the
    first phase, the cloud grows and drifts from the sea to the land during the
    second, and rain exists only once the cloud is over the slope, so the drops
    always land on the ground instead of falling through it. Nothing here reads
    the wall clock or uses randomness, so re-baking the same window is identical.
    """
    dur = max(24, int(duration_frames))
    u = min(1.0, max(0.0, frame / dur))
    phase = u * WATER["phase_count"]
    index = min(WATER["phase_count"] - 1, int(phase))
    local = min(1.0, max(0.0, phase - index))

    growth = smooth(local) if index == 1 else (0.0 if index == 0 else 1.0)
    cloud = {
        "position": (
            lerp(WATER["cloud_start_x"], WATER["cloud_end_x"], growth),
            WATER["cloud_y"],
            WATER["cloud_z"],
        ),
        "scale": lerp(WATER["cloud_min_scale"], 1.0, growth),
    }

    evap_count = max(1, min(WATER["evap_count"], int(params["drops"])))
    rain_count = max(1, min(WATER["rain_count"], int(params["rain"])))
    evap_scale = 1.0 if index == 0 else WATER["idle_drop_scale"]

    evap = []
    for item in range(WATER["evap_count"]):
        if item >= evap_count:
            evap.append({"index": item, "position": (0.0, WATER["evap_start_y"], 0.0), "scale": HIDDEN_SCALE})
            continue
        cycle = WATER["evap_cycle_frames"]
        progress = ((frame + item * cycle / evap_count) % cycle) / cycle
        x = lerp(WATER["evap_x_min"], WATER["evap_x_max"], (item + 0.5) / evap_count)
        x += math.sin(frame / 6 + item) * 0.08
        fade = min(1.0, progress / 0.1, (1.0 - progress) / 0.1)
        evap.append(
            {
                "index": item,
                "position": (x, lerp(WATER["evap_start_y"], WATER["evap_end_y"], progress), 0.0),
                "scale": max(HIDDEN_SCALE, evap_scale * fade),
            }
        )

    rain = []
    for item in range(WATER["rain_count"]):
        if index < 2 or item >= rain_count:
            rain.append({"index": item, "position": (0.0, WATER["rain_start_y"], 0.0), "scale": HIDDEN_SCALE})
            continue
        cycle = WATER["rain_cycle_frames"]
        progress = ((frame + item * cycle / rain_count) % cycle) / cycle
        x = lerp(WATER["rain_x_min"], WATER["rain_x_max"], (item + 0.5) / rain_count)
        fade = min(1.0, progress / 0.1, (1.0 - progress) / 0.1)
        rain.append(
            {
                "index": item,
                "position": (x, lerp(WATER["rain_start_y"], water_land_y(x) + 0.1, progress), 0.0),
                "scale": max(HIDDEN_SCALE, fade),
            }
        )

    return {"phase": index, "cloud": cloud, "evap": evap, "rain": rain}
