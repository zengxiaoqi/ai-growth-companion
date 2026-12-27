"""Builds the two versioned P0 Blender templates from scratch.

Run inside Blender:
    blender -b --factory-startup -P blender/build_templates.py -- --out-dir templates

Everything is procedural and self-owned: no downloaded models, textures or
fonts. The geometry, colours and motion numbers mirror the existing Three.js
stage, so the A/B comparison measures renderer quality rather than a different
art direction.
"""

from __future__ import annotations

import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from anim import bake_action  # noqa: E402
from motion import dribble_bounds  # noqa: E402
from scene_registry import TEMPLATES, default_action, default_job  # noqa: E402
from stage import (  # noqa: E402
    LADDER,
    MAGNET,
    PLANT,
    SLIDE,
    SPEC,
    WATER,
    framing_for,
    ladder_rung_ys,
    magnet_arm_center_y,
    magnet_bounds,
    magnet_top_y,
    plant_bounds,
    slide_bounds,
    slide_deck_angle,
    slide_ladder_x,
    slide_top_y,
    to_blender,
    water_bounds,
)


def srgb(hex_color: str) -> tuple[float, float, float, float]:
    value = hex_color.lstrip("#")
    channels = [int(value[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return (linear[0], linear[1], linear[2], 1.0)


def reset_scene() -> bpy.types.Scene:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for datablocks in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.lights,
        bpy.data.cameras,
        bpy.data.curves,
    ):
        for block in list(datablocks):
            if block.users == 0:
                datablocks.remove(block)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    return scene


def material(name: str, hex_color: str, roughness: float = 0.85, metallic: float = 0.0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = srgb(hex_color)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


def emission_material(name: str, hex_color: str, strength: float = 1.0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    emission = nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = srgb(hex_color)
    emission.inputs["Strength"].default_value = strength
    mat.node_tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
    return mat


def gradient_material(name: str, bottom: str, top: str):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    coord = nodes.new("ShaderNodeTexCoord")
    separate = nodes.new("ShaderNodeSeparateXYZ")
    ramp = nodes.new("ShaderNodeValToRGB")
    emission = nodes.new("ShaderNodeEmission")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = srgb(bottom)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = srgb(top)
    mid = ramp.color_ramp.elements.new(0.55)
    mid.color = srgb(top)
    link = mat.node_tree.links.new
    link(coord.outputs["Generated"], separate.inputs["Vector"])
    link(separate.outputs["Y"], ramp.inputs["Fac"])
    link(ramp.outputs["Color"], emission.inputs["Color"])
    link(emission.outputs["Emission"], output.inputs["Surface"])
    return mat


def shade_smooth(obj) -> None:
    for polygon in obj.data.polygons:
        polygon.use_smooth = True


def add_sphere(name: str, radius: float, location, scale=(1.0, 1.0, 1.0), mat=None, segments=32, rings=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=radius, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    shade_smooth(obj)
    if mat:
        obj.data.materials.append(mat)
    return obj


def add_cylinder(name: str, radius: float, depth: float, location, rotation=(0.0, 0.0, 0.0), mat=None, vertices=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    shade_smooth(obj)
    if mat:
        obj.data.materials.append(mat)
    return obj


def add_box(name: str, center_three, size_three, rotation_z: float = 0.0, mat=None):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=to_blender(center_three))
    obj = bpy.context.object
    obj.name = name
    obj.scale = (size_three[0], size_three[2], size_three[1])
    obj.rotation_mode = "XYZ"
    obj.rotation_euler = (0.0, -rotation_z, 0.0)
    if mat:
        obj.data.materials.append(mat)
    return obj


def add_prism(name: str, profile_three, half_z: float, mat=None):
    """Extrudes a three-space x/y polygon along z, for shapes a box cannot express."""
    count = len(profile_three)
    verts = [to_blender((x, y, half_z)) for x, y in profile_three]
    verts += [to_blender((x, y, -half_z)) for x, y in profile_three]
    faces = [list(range(count)), list(range(2 * count - 1, count - 1, -1))]
    for index in range(count):
        following = (index + 1) % count
        faces.append([index, following, count + following, count + index])

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        mesh.materials.append(mat)
    return obj


def add_torus(name: str, major: float, minor: float, location, rotation=(0.0, 0.0, 0.0), mat=None):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major,
        minor_radius=minor,
        major_segments=48,
        minor_segments=8,
        location=location,
        rotation=rotation,
    )
    obj = bpy.context.object
    obj.name = name
    shade_smooth(obj)
    if mat:
        obj.data.materials.append(mat)
    return obj


def check(name, obj):
    assert obj is not None, name
    return obj


def join(active, other):
    """Merges `other` into `active` so one object carries the whole shape."""
    bpy.ops.object.select_all(action="DESELECT")
    active.select_set(True)
    other.select_set(True)
    bpy.context.view_layer.objects.active = active
    bpy.ops.object.join()
    return active


def freeze(obj):
    """Bakes the modelling rotation and scale into the mesh.

    Animated parts are placed per frame with an identity rotation, so a rest
    rotation left on the object would be silently overwritten by the baker.
    """
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return obj


def build_bear():
    fur = material("Fur", "#a9744f", 0.9)
    belly = material("Belly", "#f0d3b2", 0.92)
    dark = material("Nose", "#3b2a20", 0.6)
    eye = material("Eye", "#241812", 0.35)

    parts = {}
    parts["torso"] = add_sphere("Bear_Torso", 1.0, to_blender((0, 0.16, 0)), (0.3, 0.315, 0.255), fur)
    parts["belly"] = add_sphere("Bear_Belly", 1.0, to_blender((0, 0.1, 0.2)), (0.216, 0.246, 0.12), belly)
    parts["head"] = add_sphere("Bear_Head", 0.29, to_blender((0, SPEC["head_y"], 0.02)), (1, 1, 1), fur, 40, 24)
    parts["muzzle"] = add_sphere(
        "Bear_Muzzle", 1.0, to_blender((0, SPEC["head_y"] - 0.07, SPEC["head_r"] * 0.82)), (0.135, 0.1148, 0.1053), belly
    )
    parts["nose"] = add_sphere("Bear_Nose", 0.058, to_blender((0, SPEC["head_y"] - 0.03, SPEC["head_r"] * 1.12)), (1, 1, 1), dark, 20, 12)
    parts["eyeL"] = add_sphere("Bear_EyeL", 0.036, to_blender((-0.108, SPEC["head_y"] + 0.075, SPEC["head_r"] * 0.9)), (1, 1, 1), eye, 16, 10)
    parts["eyeR"] = add_sphere("Bear_EyeR", 0.036, to_blender((0.108, SPEC["head_y"] + 0.075, SPEC["head_r"] * 0.9)), (1, 1, 1), eye, 16, 10)
    parts["earL"] = add_sphere("Bear_EarL", 0.115, to_blender((-0.18, SPEC["head_y"] + 0.209, 0)), (1, 0.6, 1), fur, 20, 12)
    parts["earR"] = add_sphere("Bear_EarR", 0.115, to_blender((0.18, SPEC["head_y"] + 0.209, 0)), (1, 0.6, 1), fur, 20, 12)
    parts["tail"] = add_sphere("Bear_Tail", 0.11, to_blender((0, -0.02, -0.28)), (1, 1, 1), belly, 20, 12)

    for side, suffix in ((-1, "L"), (1, "R")):
        arm = add_cylinder(f"Bear_Arm{suffix}", 0.082, 1.0, (0, 0, 0), mat=fur)
        arm_cap = add_sphere(f"Bear_Arm{suffix}_Cap", 1.0, (0, 0, 0), (0.095, 0.095, 0.095), belly, 20, 12)
        leg = add_cylinder(f"Bear_Leg{suffix}", 0.095, 1.0, (0, 0, 0), mat=fur)
        leg_cap = add_sphere(f"Bear_Leg{suffix}_Cap", 1.0, (0, 0, 0), (0.11, 0.11, 0.11), fur, 20, 12)
        parts[f"arm{suffix}"] = arm
        parts[f"arm{suffix}Cap"] = arm_cap
        parts[f"leg{suffix}"] = leg
        parts[f"leg{suffix}Cap"] = leg_cap

    return parts


def build_slide(start, end):
    deck_mat = material("SlideDeck", "#ffb347", 0.7)
    rail_mat = material("SlideRail", "#ff8f4d", 0.65)
    post_mat = material("SlidePost", "#cf9a63", 0.8)

    sx, sy = start[0], start[1]
    ex, ey = end[0], end[1]
    dx = ex - sx
    dy = ey - sy
    length = math.hypot(dx, dy) or 1.0
    angle = slide_deck_angle(start, end)
    mid = ((sx + ex) / 2, (sy + ey) / 2, 0.0)

    add_box("Slide_Deck", mid, (length, SLIDE["deck_thickness"], SLIDE["deck_width"]), angle, deck_mat)
    for side in (-1, 1):
        add_box(
            f"Slide_Rail_{side}",
            (mid[0], mid[1] + SLIDE["rail_lift"], side * SLIDE["rail_half"]),
            (length, SLIDE["rail_height"], SLIDE["rail_thickness"]),
            angle,
            rail_mat,
        )
    add_box(
        "Slide_Platform",
        (sx - math.cos(angle) * SLIDE["platform_inset"], sy + SLIDE["platform_thickness"] / 2, 0.0),
        (SLIDE["platform_width"], SLIDE["platform_thickness"], SLIDE["deck_width"]),
        0.0,
        deck_mat,
    )
    for side in (-1, 1):
        add_cylinder(
            f"Slide_TopPost_{side}",
            SLIDE["top_post_radius"],
            max(0.3, sy - SLIDE["top_post_foot"]),
            to_blender((sx - math.cos(angle) * SLIDE["top_post_inset"], sy / 2 - SLIDE["post_lift"], side * SLIDE["top_post_half_z"])),
            mat=post_mat,
        )
        add_cylinder(
            f"Slide_EndPost_{side}",
            SLIDE["end_post_radius"],
            max(0.12, ey - SLIDE["end_post_foot"]),
            to_blender((ex - SLIDE["end_post_inset"], ey / 2, side * SLIDE["end_post_half_z"])),
            mat=post_mat,
        )

    ladder_x = slide_ladder_x(start, end)
    for side in (-1, 1):
        add_cylinder(
            f"Slide_LadderPost_{side}",
            LADDER["side_post_radius"],
            max(0.5, sy - SLIDE["ladder_foot"]),
            to_blender((ladder_x + side * LADDER["rail_half"], sy / 2 - SLIDE["post_lift"], 0.0)),
            mat=post_mat,
        )
    for index, height in enumerate(ladder_rung_ys(sy)):
        add_cylinder(
            f"Slide_Rung_{index}",
            LADDER["side_rung_radius"],
            LADDER["side_rung_length"],
            to_blender((ladder_x, height, 0.0)),
            rotation=(0.0, math.pi / 2, 0.0),
            mat=post_mat,
            vertices=16,
        )


def build_ball():
    body = material("BallBody", "#ef5f58", 0.55)
    seam = material("BallSeam", "#b8382f", 0.5)
    center = to_blender((0.72, 0.27, 0.15))
    parts = [add_sphere("Ball", 0.26, center, (1, 1, 1), body, 48, 32)]
    parts.append(add_torus("Ball_SeamA", 0.26 * 0.955, 0.26 * 0.045, center, (math.pi / 2, 0, 0), seam))
    parts.append(add_torus("Ball_SeamB", 0.26 * 0.955, 0.26 * 0.045, center, (math.pi / 2, math.pi / 2, 0), seam))
    return parts


def build_plant():
    """Terracotta pot plus a fully modelled sprout, leaves and flower.

    Animated parts are unit geometry; `anim.apply_plant` scales/places them per
    frame, so the template stores no baked "final pose" that could drift from
    the motion sampler.
    """
    pot_mat = material("PlantPot", "#d2764f", 0.82)
    rim_mat = material("PlantPotRim", "#b95f3e", 0.75)
    soil_mat = material("PlantSoil", "#4d3226", 0.95)
    stem_mat = material("PlantStem", "#4f9d4f", 0.88)
    leaf_a = material("PlantLeafA", "#63b85c", 0.9)
    leaf_b = material("PlantLeafB", "#4f9f4a", 0.88)
    seed_mat = material("PlantSeed", "#6b4a2f", 0.7)
    bud_mat = material("PlantBud", "#8bc34a", 0.85)
    petal_a = material("PlantPetalA", "#ff8fb3", 0.8)
    petal_b = material("PlantPetalB", "#ffb3cc", 0.8)
    center_mat = material("PlantFlowerCenter", "#ffd35c", 0.65)

    bpy.ops.mesh.primitive_cone_add(
        vertices=40,
        radius1=PLANT["pot_radius"] * 0.82,
        radius2=PLANT["pot_top_radius"],
        depth=PLANT["pot_height"],
        location=(0.0, 0.0, PLANT["pot_height"] * 0.5),
    )
    pot = bpy.context.object
    pot.name = "Plant_Pot"
    shade_smooth(pot)
    pot.data.materials.append(pot_mat)
    add_torus("Plant_PotRim", PLANT["pot_top_radius"], 0.06, (0.0, 0.0, PLANT["pot_height"]), mat=rim_mat)
    add_cylinder("Plant_Soil", PLANT["soil_radius"], 0.06, (0.0, 0.0, PLANT["soil_y"]), mat=soil_mat)

    parts = {}
    segments = PLANT["stem_segments"]
    for index in range(segments):
        parts[f"stem{index}"] = add_cylinder(
            f"Plant_Stem_{index}",
            PLANT["stem_radius"],
            1.0,
            (0.0, 0.0, PLANT["stem_base_y"]),
            mat=stem_mat,
            vertices=18,
        )
    for index in range(len(PLANT["leaf_nodes"])):
        leaf = add_sphere(
            f"Plant_Leaf_{index}",
            1.0,
            (0.0, 0.0, 0.0),
            (1.0, 1.0, 1.0),
            leaf_a if index % 2 == 0 else leaf_b,
            24,
            12,
        )
        parts[f"leaf{index}"] = leaf
    parts["seed"] = add_sphere("Plant_Seed", 0.08, (0.0, 0.0, 0.0), (1, 1, 1), seed_mat, 16, 10)
    parts["bud"] = add_sphere("Plant_Bud", 0.16, (0.0, 0.0, 0.0), (1, 1, 1), bud_mat, 20, 12)
    parts["flowerCenter"] = add_sphere(
        "Plant_FlowerCenter",
        PLANT["flower_center_r"],
        (0.0, 0.0, 0.0),
        (1, 1, 1),
        center_mat,
        24,
        14,
    )
    for index in range(PLANT["petal_count"]):
        petal = add_sphere(
            f"Plant_Petal_{index}",
            1.0,
            (0.0, 0.0, 0.0),
            (1.0, 1.0, 1.0),
            petal_a if index % 2 == 0 else petal_b,
            20,
            10,
        )
        parts[f"petal{index}"] = petal
    return parts


def build_magnet_set():
    """Platform plus a horseshoe magnet whose two pole faces point at +x.

    The arch sits on the left, the arms stack vertically and the coloured pole
    tips end at `pole_x`, so a front-on camera reads the U shape, both poles and
    every object approaching them without any part hiding another.
    """
    platform_mat = material("MagnetPlatform", "#a67c52", 0.85)
    body_mat = material("MagnetBody", "#6b7684", 0.5, 0.2)
    north_mat = material("MagnetPoleNorth", "#e04b3f", 0.5)
    south_mat = material("MagnetPoleSouth", "#2f7fd6", 0.5)

    top = MAGNET["platform_top_y"]
    add_box(
        "Magnet_Platform",
        ((MAGNET["platform_min_x"] + MAGNET["platform_max_x"]) / 2, top / 2, 0.0),
        (MAGNET["platform_max_x"] - MAGNET["platform_min_x"], top, MAGNET["platform_half_depth"] * 2),
        0.0,
        platform_mat,
    )

    total = magnet_top_y() - top
    add_box(
        "Magnet_Arch",
        (MAGNET["arch_x"] + MAGNET["bar_thickness"] / 2, top + total / 2, 0.0),
        (MAGNET["bar_thickness"], total, MAGNET["arm_depth"]),
        0.0,
        body_mat,
    )

    arm_start = MAGNET["arch_x"] + MAGNET["bar_thickness"]
    arm_length = MAGNET["pole_x"] - MAGNET["tip_length"] - arm_start
    for pole, pole_mat in enumerate((south_mat, north_mat)):
        center_y = magnet_arm_center_y(pole)
        add_box(
            f"Magnet_Arm_{pole}",
            (arm_start + arm_length / 2, center_y, 0.0),
            (arm_length, MAGNET["arm_height"], MAGNET["arm_depth"]),
            0.0,
            body_mat,
        )
        add_box(
            f"Magnet_Pole_{pole}",
            (MAGNET["pole_x"] - MAGNET["tip_length"] / 2, center_y, 0.0),
            (MAGNET["tip_length"], MAGNET["arm_height"], MAGNET["arm_depth"]),
            0.0,
            pole_mat,
        )


def build_magnet_objects():
    """The three iron objects the template always ships; a job picks how many act.

    Every mesh is built around the origin with its modelling rotation and scale
    baked in, so `anim.apply_attract` only writes a position and a uniform
    scale, and `stage.magnet_*_point` can treat the half extents as constants.
    """
    iron = material("MagnetIron", "#b4bec9", 0.4, 0.3)
    half_x = MAGNET["object_half_x"]
    half_y = MAGNET["object_half_y"]

    ball = add_sphere("Magnet_Object_0", half_x[0], (0.0, 0.0, 0.0), (1, 1, 1), iron, 24, 16)

    nail = add_cylinder(
        "Magnet_Object_1",
        MAGNET["nail_radius"],
        half_x[1] * 2,
        (0.0, 0.0, 0.0),
        rotation=(0.0, math.pi / 2, 0.0),
        mat=iron,
        vertices=16,
    )
    head = add_sphere(
        "Magnet_Object_1_Head",
        half_y[1],
        to_blender((half_x[1] - half_y[1] * MAGNET["nail_head_flatten"], 0.0, 0.0)),
        (MAGNET["nail_head_flatten"], 1.0, 1.0),
        iron,
        16,
        10,
    )
    nail = join(nail, head)

    minor = MAGNET["clip_minor_radius"]
    major = half_y[2] - minor
    clip = add_torus("Magnet_Object_2", major, minor, (0.0, 0.0, 0.0), rotation=(math.pi / 2, 0.0, 0.0), mat=iron)
    clip.scale = ((half_x[2] - minor) / major, 1.0, 1.0)

    return {
        "object0": freeze(ball),
        "object1": freeze(nail),
        "object2": freeze(clip),
    }


def build_water_parts():
    """Cloud puffs and drops, all modelled around the origin.

    Every mesh carries its shape (radius, rain stretch) baked in, so
    `anim.apply_cycle` only writes a position and a uniform scale per frame.
    """
    cloud_mat = emission_material("WaterCloud", "#ffffff", 1.1)
    # Deep and glossy: the drops have to read against both the sea and the pale sky.
    drop_mat = material("WaterDrop", "#0b79d0", 0.2)

    parts = {}
    for index, puff in enumerate(WATER["cloud_puffs"]):
        obj = add_sphere(f"Water_Cloud_{index}", puff[2], (0.0, 0.0, 0.0), (1, 1, 1), cloud_mat, 24, 14)
        parts[f"cloud{index}"] = freeze(obj)
    for index in range(WATER["evap_count"]):
        obj = add_sphere(f"Water_Evap_{index}", WATER["drop_radius"], (0.0, 0.0, 0.0), (1, 1, 1), drop_mat, 16, 10)
        parts[f"evap{index}"] = freeze(obj)
    for index in range(WATER["rain_count"]):
        obj = add_sphere(
            f"Water_Rain_{index}",
            WATER["drop_radius"],
            (0.0, 0.0, 0.0),
            (0.75, 0.75, WATER["rain_drop_stretch"]),
            drop_mat,
            16,
            10,
        )
        parts[f"rain{index}"] = freeze(obj)
    return parts


def build_water_set():
    """Sea to the horizon, the shore slope with the river running down it, and a hill."""
    sea_mat = material("WaterSea", "#2f9be6", 0.25)
    land_mat = material("WaterLand", "#7fce74", 0.95)
    river_mat = material("WaterRiver", "#7fd4ff", 0.3)
    hill_mat = material("WaterHill", "#5fae62", 0.95)

    bpy.ops.mesh.primitive_plane_add(size=WATER["sea_size"], location=(0.0, 0.0, 0.0))
    sea = bpy.context.object
    sea.name = "Water_Sea"
    sea.data.materials.append(sea_mat)

    span = WATER["land_end_x"] - WATER["land_start_x"]
    angle = math.atan2(WATER["land_top_y"], span)
    length = math.hypot(span, WATER["land_top_y"])
    mid_x = (WATER["land_start_x"] + WATER["land_end_x"]) / 2
    mid_y = WATER["land_top_y"] / 2
    normal_x = -math.sin(angle)
    normal_y = math.cos(angle)

    add_prism(
        "Water_Land",
        [
            (WATER["land_start_x"] + WATER["land_base_y"] * span / WATER["land_top_y"], WATER["land_base_y"]),
            (WATER["land_end_x"] + WATER["land_plateau"], WATER["land_base_y"]),
            (WATER["land_end_x"] + WATER["land_plateau"], WATER["land_top_y"]),
            (WATER["land_end_x"], WATER["land_top_y"]),
        ],
        WATER["land_half_z"],
        land_mat,
    )
    add_box(
        "Water_River",
        (
            mid_x + normal_x * WATER["river_lift"],
            mid_y + normal_y * WATER["river_lift"],
            0.0,
        ),
        (length, WATER["river_thickness"], WATER["river_half_z"] * 2),
        angle,
        river_mat,
    )

    bpy.ops.mesh.primitive_cone_add(
        vertices=40,
        radius1=WATER["hill_radius"],
        radius2=0.0,
        depth=WATER["hill_height"],
        location=(WATER["hill_x"], -WATER["hill_z"], WATER["hill_height"] / 2),
    )
    hill = bpy.context.object
    hill.name = "Water_Hill"
    shade_smooth(hill)
    hill.data.materials.append(hill_mat)


def build_water_environment():
    """Sky backdrop, sun disc, world light and the same three-point rig as the other templates."""
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0.0, 9.0, 12.0), rotation=(math.pi / 2, 0, 0))
    backdrop = bpy.context.object
    backdrop.name = "Water_Backdrop"
    backdrop.scale = (80, 24, 1)
    backdrop.data.materials.append(gradient_material("WaterSky", "#e3f6ff", "#7cc8f5"))

    sun_mat = emission_material("WaterSun", "#ffd35c", 2.2)
    add_sphere(
        "Water_Sun",
        WATER["sun_radius"],
        to_blender((WATER["sun_x"], WATER["sun_y"], WATER["sun_z"])),
        (1, 1, 1),
        sun_mat,
        32,
        16,
    )

    world = bpy.data.worlds.new("WaterWorld")
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value = srgb("#cfefff")
    background.inputs["Strength"].default_value = 0.4
    bpy.context.scene.world = world

    add_area_light("Water_KeyLight", (-3.6, -4.4, 5.4), 4.0, 420.0, "#fff1dd")
    add_area_light("Water_FillLight", (5.6, -3.0, 2.6), 5.0, 130.0, "#dff1ff")
    add_area_light("Water_RimLight", (2.4, 4.6, 4.6), 3.0, 260.0, "#fff6e8")

    sun_data = bpy.data.lights.new("Water_SunLight", type="SUN")
    sun_data.energy = 2.4
    sun_data.angle = math.radians(6)
    sun_obj = bpy.data.objects.new("Water_SunLight", sun_data)
    bpy.context.scene.collection.objects.link(sun_obj)
    direction = Vector((-0.45, 0.55, -0.72))
    sun_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def build_environment():
    ground_mat = material("Grass", "#7fce74", 0.95)
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, 0))
    ground = bpy.context.object
    ground.name = "Ground"
    ground.data.materials.append(ground_mat)

    bpy.ops.mesh.primitive_plane_add(size=1, location=(2.0, 9.0, 12.0), rotation=(math.pi / 2, 0, 0))
    backdrop = bpy.context.object
    backdrop.name = "Backdrop"
    backdrop.scale = (60, 24, 1)
    backdrop.data.materials.append(gradient_material("SkyGradient", "#d8f6e0", "#8fd9ff"))

    trunk_mat = material("TreeTrunk", "#b5854f", 0.9)
    leaf_a = material("LeafA", "#5fae62", 0.9)
    leaf_b = material("LeafB", "#76c46f", 0.9)
    for x, z, scale in ((-4.2, -5.6, 1.15), (6.4, -6.1, 1.35), (8.8, -7.4, 1.0)):
        add_cylinder(f"Tree_{x}", 0.09 * scale, 1.0 * scale, to_blender((x, 0.5 * scale, z)), mat=trunk_mat, vertices=12)
        add_sphere(f"TreeCrown_{x}_a", 0.55 * scale, to_blender((x, 1.25 * scale, z)), (1, 1, 1), leaf_a, 20, 12)
        add_sphere(f"TreeCrown_{x}_b", 0.42 * scale, to_blender((x - 0.32 * scale, 1.62 * scale, z)), (1, 1, 1), leaf_b, 18, 10)
        add_sphere(f"TreeCrown_{x}_c", 0.38 * scale, to_blender((x + 0.34 * scale, 1.66 * scale, z)), (1, 1, 1), leaf_b, 18, 10)
    for x, z, scale in ((5.2, -3.6, 0.5), (8.2, -4.4, 0.38)):
        add_sphere(f"Bush_{x}", scale, to_blender((x, scale * 0.55, z)), (1.2, 1.0, 0.7), leaf_a, 18, 10)

    cloud_mat = emission_material("Cloud", "#ffffff", 1.15)
    for x, y, z, scale in ((-2.2, 5.0, -8.2, 0.75), (2.6, 5.6, -8.8, 0.95), (6.2, 4.6, -7.8, 0.6)):
        add_sphere(f"Cloud_{x}", 0.5 * scale, to_blender((x, y, z)), (1.5, 0.9, 0.55), cloud_mat, 20, 12)

    sun_mat = emission_material("Sun", "#ffd35c", 2.2)
    add_sphere("Sun_Disc", 0.7, to_blender((5.0, 4.2, -7.6)), (1, 0.25, 1), sun_mat, 32, 16)

    world = bpy.data.worlds.new("P0World")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = srgb("#cfefff")
    bg.inputs["Strength"].default_value = 0.35
    bpy.context.scene.world = world

    add_area_light("KeyLight", (-3.6, -4.4, 5.4), 4.0, 420.0, "#fff1dd")
    add_area_light("FillLight", (5.6, -3.0, 2.6), 5.0, 130.0, "#dff1ff")
    add_area_light("RimLight", (2.4, 4.6, 4.6), 3.0, 260.0, "#fff6e8")

    sun_data = bpy.data.lights.new("SunLight", type="SUN")
    sun_data.energy = 2.4
    sun_data.angle = math.radians(6)
    sun_obj = bpy.data.objects.new("SunLight", sun_data)
    bpy.context.scene.collection.objects.link(sun_obj)
    direction = Vector((-0.45, 0.55, -0.72))
    sun_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def add_area_light(name, location_three, size, energy, color):
    data = bpy.data.lights.new(name, type="AREA")
    data.energy = energy
    data.size = size
    data.color = srgb(color)[:3]
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = to_blender(location_three)
    direction = Vector((0, 0, 1.0)) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return obj


def setup_camera(scene, framing):
    camera_data = bpy.data.cameras.new("P0Camera")
    camera_data.sensor_fit = "VERTICAL"
    camera_data.angle = math.radians(framing["fov"])
    camera_data.lens_unit = "FOV"
    camera = bpy.data.objects.new("P0Camera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.location = (framing["lookX"], -framing["cameraZ"], framing["lookY"])
    camera.rotation_mode = "XYZ"
    camera.rotation_euler = (math.pi / 2, 0, 0)
    return camera


def setup_render(scene):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 3
    scene.cycles.transmission_bounces = 2
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 2
    scene.cycles.use_animated_seed = False
    scene.render.film_transparent = False
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 15
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.render.resolution_percentage = 100
    scene.render.fps = 30
    scene.render.fps_base = 1.0
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.render.threads_mode = "AUTO"


def build_bear_slide(action, job):
    parts = build_bear()
    build_slide(action["params"]["start"], action["params"]["end"])
    build_environment()
    bounds = slide_bounds(action["params"]["start"], action["params"]["end"], 1.0)
    return parts, bounds, SPEC["stand_hip_y"] + SPEC["head_y"] + SPEC["head_r"]


def build_bear_dribble(action, job):
    parts = build_bear()
    parts["ball"] = build_ball()
    build_environment()
    bounds = dribble_bounds(
        action["params"]["bounce"],
        action["params"]["ballRestY"],
        job["output"]["durationFrames"],
        1.0,
    )
    return parts, bounds, SPEC["stand_hip_y"] + SPEC["head_y"] + SPEC["head_r"]


def build_plant_growth(action, job):
    parts = build_plant()
    build_environment()
    bounds = plant_bounds()
    return parts, bounds, bounds["maxY"]


def build_magnet_attract(action, job):
    parts = build_magnet_objects()
    build_magnet_set()
    build_environment()
    return parts, magnet_bounds(), magnet_top_y()


def build_water_cycle(action, job):
    parts = build_water_parts()
    build_water_set()
    build_water_environment()
    bounds = water_bounds()
    return parts, bounds, bounds["maxY"]


BUILDERS = {
    "bear-slide": build_bear_slide,
    "bear-dribble": build_bear_dribble,
    "plant-growth": build_plant_growth,
    "magnet-attract": build_magnet_attract,
    "water-cycle": build_water_cycle,
}


def build_template(template_id, out_dir):
    builder = BUILDERS.get(template_id)
    if builder is None:
        raise SystemExit(f"no template builder for {template_id}")
    scene = reset_scene()
    spec = TEMPLATES[template_id]
    job = default_job(template_id, f"build-{template_id}", quality="standard")
    action = default_action(template_id, 1, job["output"]["durationFrames"])
    parts, bounds, subject_height = builder(action, job)

    framing = framing_for(bounds, subject_height, spec["camera"])
    setup_camera(scene, framing)
    setup_render(scene)

    bake_action(scene, template_id, parts, action)
    scene.frame_end = job["output"]["durationFrames"]
    scene["p0_template_id"] = template_id
    scene["p0_asset_set_version"] = spec["assetSetVersion"]
    scene["p0_blender_version"] = bpy.app.version_string
    scene["p0_schema_version"] = 1
    scene["p0_built_by"] = "src/blender-renderer/blender/build_templates.py"
    scene["p0_bounds"] = [bounds["minX"], bounds["maxX"], bounds["minY"], bounds["maxY"]]
    scene["p0_framing"] = [framing["ppu"], framing["lookX"], framing["lookY"], framing["cameraZ"]]

    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, spec["blend"])
    bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False)
    print(f"BUILT {template_id} -> {path}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out_dir = "templates"
    if "--out-dir" in argv:
        out_dir = argv[argv.index("--out-dir") + 1]
    template_ids = list(TEMPLATES)
    if "--template" in argv:
        requested = argv[argv.index("--template") + 1]
        if requested not in TEMPLATES:
            raise SystemExit(f"unknown template: {requested}")
        template_ids = [requested]
    for template_id in template_ids:
        build_template(template_id, out_dir)


if __name__ == "__main__":
    main()
