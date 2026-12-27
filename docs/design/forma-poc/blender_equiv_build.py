"""同几何的 Blender 程序化建模基线：用 bpy 复现 slider-frame.forma 的 10 个倒角零件，
仅用于建模耗时对照（不含渲染）。运行：
  blender -b --factory-startup --python docs/design/forma-poc/blender_equiv_build.py
"""
import bpy
import json
import os
import time

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")

PARTS = [
    ("base_l", (0.07, 0.62, 0.04), (-0.24, 0.0, 0.02), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("base_r", (0.07, 0.62, 0.04), (0.24, 0.0, 0.02), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("post_fl", (0.05, 0.05, 0.76), (-0.24, 0.18, 0.38), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("post_fr", (0.05, 0.05, 0.76), (0.24, 0.18, 0.38), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("post_bl", (0.05, 0.05, 0.76), (-0.24, -0.18, 0.38), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("post_br", (0.05, 0.05, 0.76), (0.24, -0.18, 0.38), (0.22, 0.55, 0.85), 0.1, 0.45),
    ("platform", (0.54, 0.44, 0.04), (0.0, 0.0, 0.78), (0.95, 0.72, 0.32), 0.0, 0.6),
    ("rail_top", (0.54, 0.04, 0.04), (0.0, -0.20, 0.97), (0.98, 0.80, 0.20), 0.0, 0.5),
    ("rail_post_l", (0.04, 0.04, 0.18), (-0.25, -0.20, 0.88), (0.98, 0.80, 0.20), 0.0, 0.5),
    ("rail_post_r", (0.04, 0.04, 0.18), (0.25, -0.20, 0.88), (0.98, 0.80, 0.20), 0.0, 0.5),
]

bpy.ops.wm.read_factory_settings(use_empty=True)
t0 = time.perf_counter()
for name, size, loc, color, metallic, roughness in PARTS:
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = 0.008
    mod.segments = 2
    bpy.ops.object.modifier_apply(modifier=mod.name)
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    obj.data.materials.append(mat)
build_s = time.perf_counter() - t0
report = {"blenderVersion": bpy.app.version_string, "buildSeconds": round(build_s, 4), "parts": len(PARTS)}
with open(os.path.join(OUT, "blender-equiv-timing.json"), "w", encoding="utf-8") as f:
    json.dump(report, f, indent=2)
print("BLENDER_EQUIV_OK", report)
