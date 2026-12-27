"""P0-F F2 验证：把 Forma 导出的 GLB 导入 Blender 5.3，检查坐标/尺寸/材质稳定性，
并尝试导入现有模板副本 magnet-attract.blend。运行：
  blender -b --python docs/design/forma-poc/blender_import_check.py
"""
import bpy
import json
import os
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
TEMPLATE = os.path.normpath(os.path.join(HERE, "..", "..", "..", "src", "blender-renderer", "templates", "magnet-attract.blend"))


def mesh_bbox(objects):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for obj in objects:
        if obj.type != "MESH":
            continue
        for v in obj.data.vertices:
            w = obj.matrix_world @ v.co
            for i in range(3):
                mn[i] = min(mn[i], w[i])
                mx[i] = max(mx[i], w[i])
    return mn, mx


def describe(objects):
    out = []
    for obj in objects:
        mats = []
        for slot in obj.material_slots:
            mat = slot.material
            if not mat:
                continue
            info = {"name": mat.name}
            if mat.use_nodes:
                bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    color = bsdf.inputs["Base Color"].default_value
                    info.update(
                        {
                            "baseColor": [round(float(c), 4) for c in color[:3]],
                            "metallic": round(float(bsdf.inputs["Metallic"].default_value), 3),
                            "roughness": round(float(bsdf.inputs["Roughness"].default_value), 3),
                        }
                    )
            mats.append(info)
        out.append(
            {
                "name": obj.name,
                "type": obj.type,
                "dimensions": [round(float(v), 4) for v in obj.dimensions],
                "location": [round(float(v), 4) for v in obj.location],
                "rotation": [round(float(v), 4) for v in obj.rotation_euler],
                "materials": mats,
            }
        )
    return out


def import_into(path, template=None):
    if template:
        bpy.ops.wm.open_mainfile(filepath=template)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [o for o in bpy.data.objects if o not in before]
    mn, mx = mesh_bbox(imported)
    return imported, mn, mx


result = {"blenderVersion": bpy.app.version_string, "assets": {}}

for name, expected in [
    ("slider-frame", [0.55, 0.62, 0.99]),
    ("ramp", [0.42, 1.6821, 0.8695]),
    ("magnet", [0.184, 0.044, 0.129]),
]:
    glb = os.path.join(OUT, f"{name}.glb")
    objs, mn, mx = import_into(glb)
    size = [round(float(mx[i] - mn[i]), 4) for i in range(3)]
    result["assets"][name] = {
        "expectedSizeZup": expected,
        "sizeZup": size,
        "minZup": [round(float(v), 4) for v in mn],
        "objects": describe(objs),
    }

# F2: 导入现有模板副本，确认模板对象保留且 GLB 坐标/材质稳定
if os.path.exists(TEMPLATE):
    objs, mn, mx = import_into(os.path.join(OUT, "magnet.glb"), template=TEMPLATE)
    result["template"] = {
        "templatePath": TEMPLATE,
        "totalObjects": len(bpy.data.objects),
        "importedObjects": describe(objs),
        "importedSizeZup": [round(float(mx[i] - mn[i]), 4) for i in range(3)],
        "importedMinZup": [round(float(v), 4) for v in mn],
        "templateObjectNames": sorted(o.name for o in bpy.data.objects if o not in objs),
    }
    saved = os.path.join(OUT, "magnet-attract-with-forma.blend")
    bpy.ops.wm.save_as_mainfile(filepath=saved)
    result["template"]["savedBlend"] = saved

with open(os.path.join(OUT, "blender-import-report.json"), "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False, indent=2)
print("FORMA_BLENDER_CHECK_OK")
