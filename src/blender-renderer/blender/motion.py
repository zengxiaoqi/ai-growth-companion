"""Deterministic motion for the two P0 Bear actions.

Ported one-to-one from `src/video-remotion/src/character/pose.ts`
(`slidePose`, `dribblePose`) so the Blender sample exercises exactly the same
choreography as the existing Three.js stage. No physics, no randomness, no
wall clock: frame in, joint targets out.
"""

from __future__ import annotations

import math

from stage import BALL_RADIUS, PLANT, SLIDE_SEAT_LIFT, SLIDE_STAND_AHEAD, SPEC, actor_head_top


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


def dribble_pose(bounce: dict | None, ball_rest_y: float, frame: int) -> dict:
    bounce = bounce or {}
    period = max(6, int(bounce.get("periodFrames", 18)))
    height = max(0.2, float(bounce.get("height", 0.62)))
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


def dribble_bounds(bounce: dict | None, ball_rest_y: float, duration_frames: int, scale: float = 1.0) -> dict[str, float]:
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
    params: dict | None = None,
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

    bloom_enabled = True
    if isinstance(params, dict) and "bloom" in params:
        bloom_enabled = bool(params.get("bloom"))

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
