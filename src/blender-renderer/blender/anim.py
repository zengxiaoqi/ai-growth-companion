"""Bakes the deterministic bear pose onto the template objects.

The template ships a baked default action; `render_scene.py` re-bakes the same
objects from the job's action window, so a job can request a different frame
range or bounce without touching the .blend. Every frame is keyed explicitly
(no procedural drivers), which keeps the result reproducible and easy to hash.
"""

from __future__ import annotations

import math

import bpy
from mathutils import Vector

from motion import attract_pose, dribble_pose, plant_growth_pose, slide_pose, water_cycle_pose
from stage import MAGNET, PLANT, SPEC, WATER, rotate_z_three, to_blender


def _world_three(root, rot_z, local):
    rotated = rotate_z_three(local, rot_z)
    return (root[0] + rotated[0], root[1] + rotated[1], root[2] + rotated[2])


def _place(obj, point_three, rot_y=0.0):
    obj.location = to_blender(point_three)
    if rot_y:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, -rot_y, 0.0)
    else:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, 0.0, 0.0)


def _place_limb(segment, cap, start_three, end_three, max_length, cap_radius):
    dx = end_three[0] - start_three[0]
    dy = end_three[1] - start_three[1]
    dz = end_three[2] - start_three[2]
    length = math.sqrt(dx * dx + dy * dy + dz * dz) or 1e-4
    if length > max_length:
        k = max_length / length
        end_three = (
            start_three[0] + dx * k,
            start_three[1] + dy * k,
            start_three[2] + dz * k,
        )
        length = max_length
    start_b = to_blender(start_three)
    end_b = to_blender(end_three)
    direction = Vector(end_b) - Vector(start_b)
    length_b = direction.length or 1e-4
    segment.location = tuple((start_b[i] + end_b[i]) / 2 for i in range(3))
    segment.rotation_mode = "QUATERNION"
    segment.rotation_quaternion = direction.normalized().to_track_quat("Z", "Y")
    segment.scale = (1.0, 1.0, length_b)
    cap.location = end_b
    cap.scale = (cap_radius, cap_radius, cap_radius)


def apply_pose(parts, pose):
    root = pose["root"]
    rot = pose["rotZ"]

    _place(parts["torso"], _world_three(root, rot, (0.0, 0.16, 0.0)), rot)
    _place(parts["belly"], _world_three(root, rot, (0.0, 0.1, 0.2)), rot)
    _place(parts["head"], _world_three(root, rot, (0.0, SPEC["head_y"], 0.02)), rot)
    _place(parts["muzzle"], _world_three(root, rot, (0.0, SPEC["head_y"] - 0.07, SPEC["head_r"] * 0.82)), rot)
    _place(parts["nose"], _world_three(root, rot, (0.0, SPEC["head_y"] - 0.03, SPEC["head_r"] * 1.12)), rot)
    _place(parts["eyeL"], _world_three(root, rot, (-0.108, SPEC["head_y"] + 0.075, SPEC["head_r"] * 0.9)), rot)
    _place(parts["eyeR"], _world_three(root, rot, (0.108, SPEC["head_y"] + 0.075, SPEC["head_r"] * 0.9)), rot)
    _place(parts["earL"], _world_three(root, rot, (-SPEC["head_r"] * 0.62, SPEC["head_y"] + SPEC["head_r"] * 0.72, 0.0)), rot)
    _place(parts["earR"], _world_three(root, rot, (SPEC["head_r"] * 0.62, SPEC["head_y"] + SPEC["head_r"] * 0.72, 0.0)), rot)
    _place(parts["tail"], _world_three(root, rot, (0.0, -0.02, -0.28)), rot)

    shoulder_l = _world_three(root, rot, (-SPEC["shoulder"][0], SPEC["shoulder"][1], SPEC["shoulder"][2]))
    shoulder_r = _world_three(root, rot, (SPEC["shoulder"][0], SPEC["shoulder"][1], SPEC["shoulder"][2]))
    hand_l = _world_three(root, rot, pose["handL"])
    hand_r = _world_three(root, rot, pose["handR"])
    hip_l = _world_three(root, rot, (-SPEC["hip_joint"][0], SPEC["hip_joint"][1], SPEC["hip_joint"][2]))
    hip_r = _world_three(root, rot, (SPEC["hip_joint"][0], SPEC["hip_joint"][1], SPEC["hip_joint"][2]))
    foot_l = _world_three(root, rot, pose["footL"])
    foot_r = _world_three(root, rot, pose["footR"])

    _place_limb(parts["armL"], parts["armLCap"], shoulder_l, hand_l, SPEC["arm_len"], 0.095)
    _place_limb(parts["armR"], parts["armRCap"], shoulder_r, hand_r, SPEC["arm_len"], 0.095)
    _place_limb(parts["legL"], parts["legLCap"], hip_l, foot_l, SPEC["leg_len"], 0.11)
    _place_limb(parts["legR"], parts["legRCap"], hip_r, foot_r, SPEC["leg_len"], 0.11)


def apply_ball(ball_parts, ball_three, squash, spin):
    location = to_blender(ball_three)
    for obj in ball_parts:
        obj.location = location
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (spin, 0.0, 0.0)
        obj.scale = (1.0 / squash, 1.0 / squash, squash)


def _all_plant_objects(parts):
    keys = ["seed", "bud", "flowerCenter"]
    keys += [f"stem{i}" for i in range(PLANT["stem_segments"])]
    keys += [f"leaf{i}" for i in range(len(PLANT["leaf_nodes"]))]
    keys += [f"petal{i}" for i in range(PLANT["petal_count"])]
    return [parts[key] for key in keys]


def apply_plant(parts, state):
    """Places every plant part for one frame.

    Stem segments are unit-height cylinders; each one shows only the fraction
    of its length already grown, so the tip rises continuously instead of the
    whole stem popping in at once. Leaves and the flower are scaled around the
    point where they attach to the plant.
    """
    base = PLANT["stem_base_y"]
    full = PLANT["stem_top_y"] - base
    seg_len = full / PLANT["stem_segments"]
    grown = max(0.0, state["stem_height"] - base)

    for index in range(PLANT["stem_segments"]):
        visible = min(1.0, max(0.0, (grown - index * seg_len) / seg_len))
        segment = parts[f"stem{index}"]
        segment.rotation_mode = "XYZ"
        segment.rotation_euler = (0.0, 0.0, 0.0)
        if visible <= 0.0:
            # Fully hidden segments sit at the base with a negligible scale;
            # leaving them at their final height would draw a dotted stem.
            segment.location = (0.0, 0.0, base)
            segment.scale = (0.0001, 0.0001, 0.0001)
        else:
            segment.location = (0.0, 0.0, base + index * seg_len + seg_len * visible * 0.5)
            segment.scale = (1.0, 1.0, visible)

    for index, node_y in enumerate(PLANT["leaf_nodes"]):
        side = 1.0 if index % 2 == 0 else -1.0
        scale = state["leaves"][index]
        leaf = parts[f"leaf{index}"]
        half = PLANT["leaf_len"] * 0.5 * scale
        leaf.location = (side * (0.05 + half * 0.92), 0.0, node_y + 0.03)
        leaf.rotation_mode = "XYZ"
        leaf.rotation_euler = (0.0, side * 0.2, 0.0)
        leaf.scale = (
            max(0.0001, PLANT["leaf_len"] * 0.5 * scale),
            0.035,
            max(0.0001, PLANT["leaf_width"] * 0.5 * scale),
        )

    flower_y = state["flower_y"]
    seed = parts["seed"]
    seed.location = (0.0, -0.02, PLANT["soil_y"] + 0.03)
    seed.scale = (max(0.0001, state["seed"]), max(0.0001, state["seed"] * 0.75), max(0.0001, state["seed"] * 0.6))

    bud = parts["bud"]
    bud.location = (0.0, 0.0, flower_y)
    bud.scale = (max(0.0001, state["bud"]), max(0.0001, state["bud"]), max(0.0001, state["bud"] * 1.35))

    center = parts["flowerCenter"]
    bloom = state["bloom"]
    center.location = (0.0, -0.01, flower_y)
    center.scale = (max(0.0001, bloom), max(0.0001, bloom), max(0.0001, bloom))

    for index in range(PLANT["petal_count"]):
        angle = (index / PLANT["petal_count"]) * math.pi * 2
        petal = parts[f"petal{index}"]
        orbit = PLANT["petal_orbit"] * bloom
        petal.location = (math.cos(angle) * orbit, 0.0, flower_y + math.sin(angle) * orbit)
        petal.rotation_mode = "XYZ"
        petal.rotation_euler = (0.0, -angle, 0.0)
        petal.scale = (
            max(0.0001, PLANT["petal_len"] * 0.5 * bloom),
            0.04,
            max(0.0001, PLANT["petal_width"] * 0.5 * bloom),
        )


def _keyframe(obj, frame, scale=True):
    obj.keyframe_insert("location", frame=frame)
    if obj.rotation_mode == "QUATERNION":
        obj.keyframe_insert("rotation_quaternion", frame=frame)
    else:
        obj.keyframe_insert("rotation_euler", frame=frame)
    if scale:
        obj.keyframe_insert("scale", frame=frame)


def _iter_fcurves(obj):
    """F-curves of the object's active action across the 4.2 → 5.x layered-action break."""
    data = obj.animation_data
    action = data.action if data else None
    if not action:
        return []
    legacy = getattr(action, "fcurves", None)
    if legacy is not None:
        return list(legacy)
    from bpy_extras import anim_utils

    slot = getattr(data, "action_slot", None)
    channelbag = anim_utils.action_get_channelbag_for_slot(action, slot) if slot is not None else None
    if channelbag is None:
        raise RuntimeError(f"cannot reach f-curves of {obj.name}: action has no channelbag for its slot")
    return list(channelbag.fcurves)


def _linearize(obj):
    for fcurve in _iter_fcurves(obj):
        for point in fcurve.keyframe_points:
            point.interpolation = "LINEAR"


def _all_objects(parts):
    keys = (
        "torso",
        "belly",
        "head",
        "muzzle",
        "nose",
        "eyeL",
        "eyeR",
        "earL",
        "earR",
        "tail",
        "armL",
        "armLCap",
        "armR",
        "armRCap",
        "legL",
        "legLCap",
        "legR",
        "legRCap",
    )
    return [parts[key] for key in keys]


def clear_animation(objects):
    for obj in objects:
        obj.animation_data_clear()


def bake_slide(scene, parts, params, start, end, duration):
    animated = _all_objects(parts)
    clear_animation(animated)
    for frame in range(start, end + 1):
        pose = slide_pose(params["start"], params["end"], frame - start, duration)
        apply_pose(parts, pose)
        for obj in animated:
            _keyframe(obj, frame)
    for obj in animated:
        _linearize(obj)


def bake_dribble(scene, parts, params, start, end, duration):
    ball_parts = parts.get("ball")
    if not ball_parts:
        raise RuntimeError("dribble action requires the template's ball parts")
    animated = _all_objects(parts) + list(ball_parts)
    clear_animation(animated)
    for frame in range(start, end + 1):
        sample = dribble_pose(params["bounce"], params["ballRestY"], frame - start)
        apply_pose(parts, sample["pose"])
        apply_ball(ball_parts, sample["ball"], sample["squash"], sample["spin"])
        for obj in animated:
            _keyframe(obj, frame)
    for obj in animated:
        _linearize(obj)


def bake_grow(scene, parts, params, start, end, duration):
    plant_objects = _all_plant_objects(parts)
    clear_animation(plant_objects)
    for frame in range(start, end + 1):
        state = plant_growth_pose(frame - start, duration, params)
        apply_plant(parts, state)
        for obj in plant_objects:
            _keyframe(obj, frame)
    for obj in plant_objects:
        _linearize(obj)


def _all_magnet_objects(parts):
    return [parts[f"object{index}"] for index in range(MAGNET["object_count"])]


def apply_attract(parts, state):
    """Places every iron object for one frame.

    The template bakes the modelling rotation and scale into the mesh, so the
    animation only writes a position and a uniform scale.
    """
    for item in state["items"]:
        obj = parts[f"object{item['index']}"]
        scale = item["scale"]
        obj.location = to_blender(item["position"])
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, 0.0, 0.0)
        obj.scale = (scale, scale, scale)


def bake_attract(scene, parts, params, start, end, duration):
    animated = _all_magnet_objects(parts)
    clear_animation(animated)
    for frame in range(start, end + 1):
        state = attract_pose(
            params["objects"],
            params["distance"],
            params["staggerFrames"],
            frame - start,
            duration,
        )
        apply_attract(parts, state)
        for obj in animated:
            _keyframe(obj, frame)
    for obj in animated:
        _linearize(obj)


def _all_water_objects(parts):
    objects = [parts[f"cloud{index}"] for index in range(len(WATER["cloud_puffs"]))]
    objects += [parts[f"evap{index}"] for index in range(WATER["evap_count"])]
    objects += [parts[f"rain{index}"] for index in range(WATER["rain_count"])]
    return objects


def apply_cycle(parts, state):
    """Places the cloud puffs and every drop for one frame.

    Puffs and drops are modelled around the origin with their shape baked into
    the mesh, so the animation only writes a position and a uniform scale.
    """
    cloud = state["cloud"]
    for index, puff in enumerate(WATER["cloud_puffs"]):
        obj = parts[f"cloud{index}"]
        obj.location = to_blender(
            (
                cloud["position"][0] + puff[0] * cloud["scale"],
                cloud["position"][1] + puff[1] * cloud["scale"],
                cloud["position"][2],
            )
        )
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, 0.0, 0.0)
        obj.scale = (cloud["scale"], cloud["scale"], cloud["scale"])

    for kind in ("evap", "rain"):
        for item in state[kind]:
            obj = parts[f"{kind}{item['index']}"]
            obj.location = to_blender(item["position"])
            obj.rotation_mode = "XYZ"
            obj.rotation_euler = (0.0, 0.0, 0.0)
            obj.scale = (item["scale"], item["scale"], item["scale"])


def bake_cycle(scene, parts, params, start, end, duration):
    animated = _all_water_objects(parts)
    clear_animation(animated)
    for frame in range(start, end + 1):
        state = water_cycle_pose(frame - start, duration, params)
        apply_cycle(parts, state)
        for obj in animated:
            _keyframe(obj, frame)
    for obj in animated:
        _linearize(obj)


BAKERS = {
    "slide": bake_slide,
    "dribble": bake_dribble,
    "grow": bake_grow,
    "attract": bake_attract,
    "cycle": bake_cycle,
}


def bake_action(scene, template_id, parts, action):
    """Re-bakes the action's motion sampler onto the template objects, frame by frame.

    Dispatch is by action kind and nothing else: an unregistered kind is a bug in
    the registry, not a reason to fall back to some other motion.
    """
    kind = action["kind"]
    baker = BAKERS.get(kind)
    if baker is None:
        raise RuntimeError(f"no animation baker for action kind {kind!r} (template {template_id})")
    start = int(action["startFrame"])
    end = int(action["endFrame"])
    baker(scene, parts, action["params"], start, end, end - start + 1)
    scene.frame_start = start
    scene.frame_end = end
    scene.frame_set(start)
