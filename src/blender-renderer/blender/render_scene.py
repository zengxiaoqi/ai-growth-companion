"""Restricted CLI renderer for one Blender job.

Usage (normally invoked by the worker, never by the model):
    blender -b --disable-autoexec templates/bear-slide.blend \
        -P blender/render_scene.py -- --job job.json --output-dir out

The script validates the job again, re-bakes the deterministic action, applies
the job's render settings and writes a numbered PNG sequence plus `render.json`.
It never accepts output paths, Python code or asset paths from the job.
"""

from __future__ import annotations

import glob
import hashlib
import json
import math
import os
import sys
import time
import traceback

import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from anim import bake_action  # noqa: E402
from motion import dribble_bounds  # noqa: E402
from scene_registry import TEMPLATES, resolve_action, validate_job  # noqa: E402
from stage import (  # noqa: E402
    MAGNET,
    PLANT,
    SPEC,
    WATER,
    framing_for,
    magnet_bounds,
    magnet_top_y,
    plant_bounds,
    slide_bounds,
    water_bounds,
)

ENGINE_CANDIDATES = {"cycles": ("CYCLES",), "eevee": ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")}


def resolve_engine(name: str) -> str:
    """First candidate this Blender build accepts; the EEVEE id was renamed in 5.0."""
    candidates = ENGINE_CANDIDATES.get(name)
    if candidates is None:
        raise RuntimeError(f"unsupported render engine: {name}")
    scene = bpy.context.scene
    for candidate in candidates:
        try:
            scene.render.engine = candidate
        except TypeError:
            continue
        return candidate
    raise RuntimeError(f"no {name} engine available in Blender {bpy.app.version_string}")


def parse_blender_version(text: str) -> tuple[int, int] | None:
    parts = str(text).split(".")
    try:
        return int(parts[0]), int(parts[1])
    except (IndexError, ValueError):
        return None


def require_template_blender_version(scene) -> str:
    """Reject a template this runtime cannot faithfully render.

    Older .blend files open fine in a newer Blender; the reverse silently rewrites
    the file's data, so the only safe rule is template <= runtime.
    """
    raw = scene.get("p0_blender_version")
    built = parse_blender_version(raw) if isinstance(raw, str) else None
    if built is None:
        print(f"TEMPLATE_METADATA_INVALID: p0_blender_version missing or malformed ({raw!r})", file=sys.stderr)
        raise SystemExit(3)
    if built > (bpy.app.version[0], bpy.app.version[1]):
        print(
            f"TEMPLATE_TOO_NEW: template built by Blender {raw}, runtime is {bpy.app.version_string}",
            file=sys.stderr,
        )
        raise SystemExit(3)
    return raw


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    args = {
        "job": None,
        "output_dir": None,
        "templates_dir": None,
        "progress": None,
        "max_frames": None,
        "still_frames": None,
    }
    index = 0
    while index < len(argv):
        key = argv[index]
        if key in ("--job", "--output-dir", "--templates-dir", "--progress", "--max-frames", "--still-frames"):
            if index + 1 >= len(argv):
                raise SystemExit(f"missing value for {key}")
            args[key[2:].replace("-", "_")] = argv[index + 1]
            index += 2
        else:
            raise SystemExit(f"unknown argument: {key}")
    if not args["job"] or not args["output_dir"]:
        raise SystemExit("--job and --output-dir are required")
    if not args["templates_dir"]:
        args["templates_dir"] = os.path.join(SCRIPT_DIR, "..", "templates")
    if args["max_frames"] is not None:
        try:
            args["max_frames"] = int(args["max_frames"])
        except ValueError:
            raise SystemExit("--max-frames must be an integer")
        if args["max_frames"] < 1:
            raise SystemExit("--max-frames must be >= 1")
    if args["still_frames"] is not None:
        if args["max_frames"] is not None:
            raise SystemExit("--max-frames and --still-frames are mutually exclusive")
        try:
            args["still_frames"] = sorted({int(item) for item in args["still_frames"].split(",") if item.strip()})
        except ValueError:
            raise SystemExit("--still-frames must be a comma-separated list of integers")
        if not args["still_frames"] or args["still_frames"][0] < 1:
            raise SystemExit("--still-frames values must be >= 1")
    return args


def write_json(path: str, payload: dict) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def cleanup_frames(output_dir: str) -> None:
    for name in glob.glob(os.path.join(output_dir, "frame-*.png")):
        os.remove(name)


BEAR_PART_NAMES = {
    "Bear_Torso": "torso",
    "Bear_Belly": "belly",
    "Bear_Head": "head",
    "Bear_Muzzle": "muzzle",
    "Bear_Nose": "nose",
    "Bear_EyeL": "eyeL",
    "Bear_EyeR": "eyeR",
    "Bear_EarL": "earL",
    "Bear_EarR": "earR",
    "Bear_Tail": "tail",
    "Bear_ArmL": "armL",
    "Bear_ArmL_Cap": "armLCap",
    "Bear_ArmR": "armR",
    "Bear_ArmR_Cap": "armRCap",
    "Bear_LegL": "legL",
    "Bear_LegL_Cap": "legLCap",
    "Bear_LegR": "legR",
    "Bear_LegR_Cap": "legRCap",
}
BEAR_REQUIRED_PARTS = {"torso", "belly", "head", "muzzle", "nose", "eyeL", "eyeR", "earL", "earR", "tail"}
BALL_PART_NAMES = ("Ball", "Ball_SeamA", "Ball_SeamB")
MAGNET_OBJECT_NAMES = tuple(f"Magnet_Object_{index}" for index in range(MAGNET["object_count"]))


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(3)


def require_object(name: str):
    obj = bpy.data.objects.get(name)
    if obj is None:
        fail(f"TEMPLATE_INCOMPLETE: missing {name}")
    return obj


def collect_bear_parts(scene) -> dict:
    parts = {}
    for obj in scene.objects:
        key = BEAR_PART_NAMES.get(obj.name)
        if key:
            parts[key] = obj
    missing = BEAR_REQUIRED_PARTS - set(parts)
    if missing:
        fail(f"TEMPLATE_INCOMPLETE: missing bear parts {sorted(missing)}")
    return parts


def collect_ball_parts(scene) -> dict:
    return {"ball": [require_object(name) for name in BALL_PART_NAMES]}


def collect_plant_parts(scene) -> dict:
    parts = {}
    for index in range(PLANT["stem_segments"]):
        parts[f"stem{index}"] = require_object(f"Plant_Stem_{index}")
    for index in range(len(PLANT["leaf_nodes"])):
        parts[f"leaf{index}"] = require_object(f"Plant_Leaf_{index}")
    for index in range(PLANT["petal_count"]):
        parts[f"petal{index}"] = require_object(f"Plant_Petal_{index}")
    for name, key in (
        ("Plant_Seed", "seed"),
        ("Plant_Bud", "bud"),
        ("Plant_FlowerCenter", "flowerCenter"),
    ):
        parts[key] = require_object(name)
    return parts


def collect_magnet_parts(scene) -> dict:
    return {f"object{index}": require_object(name) for index, name in enumerate(MAGNET_OBJECT_NAMES)}


def collect_water_parts(scene) -> dict:
    parts = {}
    for index in range(len(WATER["cloud_puffs"])):
        parts[f"cloud{index}"] = require_object(f"Water_Cloud_{index}")
    for index in range(WATER["evap_count"]):
        parts[f"evap{index}"] = require_object(f"Water_Evap_{index}")
    for index in range(WATER["rain_count"]):
        parts[f"rain{index}"] = require_object(f"Water_Rain_{index}")
    return parts


PART_COLLECTORS = {
    "bear": collect_bear_parts,
    "ball": collect_ball_parts,
    "plant": collect_plant_parts,
    "magnet": collect_magnet_parts,
    "water": collect_water_parts,
}


def collect_parts(scene, template: dict) -> dict:
    """Collects the animated objects the template declares, group by group."""
    parts: dict = {}
    for group in template["partGroups"]:
        collector = PART_COLLECTORS.get(group)
        if collector is None:
            raise RuntimeError(f"no part collector for group {group!r}")
        parts.update(collector(scene))
    return parts


def frame_slide(params: dict, duration_frames: int):
    bounds = slide_bounds(params["start"], params["end"], 1.0)
    return bounds, SPEC["stand_hip_y"] + SPEC["head_y"] + SPEC["head_r"]


def frame_dribble(params: dict, duration_frames: int):
    bounds = dribble_bounds(params["bounce"], params["ballRestY"], duration_frames, 1.0)
    return bounds, SPEC["stand_hip_y"] + SPEC["head_y"] + SPEC["head_r"]


def frame_grow(params: dict, duration_frames: int):
    bounds = plant_bounds()
    return bounds, bounds["maxY"]


def frame_attract(params: dict, duration_frames: int):
    # The platform is the fixed stage and every registry-legal start position
    # lies on it, so the framing never depends on the job's parameters.
    return magnet_bounds(), magnet_top_y()


def frame_cycle(params: dict, duration_frames: int):
    # Sea, slope, sun and cloud are fixed stage pieces; drops never leave them.
    return water_bounds(), water_bounds()["maxY"]


CAMERA_FRAMERS = {
    "slide": frame_slide,
    "dribble": frame_dribble,
    "grow": frame_grow,
    "attract": frame_attract,
    "cycle": frame_cycle,
}


def apply_camera(scene, template: dict, action: dict, duration_frames: int) -> None:
    framer = CAMERA_FRAMERS.get(action["kind"])
    if framer is None:
        raise RuntimeError(f"no camera framing for action kind {action['kind']!r}")
    bounds, subject_height = framer(action["params"], duration_frames)
    framing = framing_for(bounds, subject_height, template["camera"])
    camera = scene.camera
    if camera is None:
        raise RuntimeError("template has no camera")
    camera.location = (framing["lookX"], -framing["cameraZ"], framing["lookY"])
    camera.rotation_mode = "XYZ"
    camera.rotation_euler = (math.pi / 2, 0.0, 0.0)
    camera.data.sensor_fit = "VERTICAL"
    camera.data.angle = math.radians(framing["fov"])
    scene["p0_render_framing"] = [framing["ppu"], framing["lookX"], framing["lookY"], framing["cameraZ"]]


def configure_render(scene, job, output_dir: str) -> None:
    output = job["output"]
    render = job["render"]
    scene.render.engine = resolve_engine(render["engine"])
    scene.render.resolution_x = int(output["width"])
    scene.render.resolution_y = int(output["height"])
    scene.render.resolution_percentage = 100
    scene.render.fps = 30
    scene.render.fps_base = 1.0
    scene.frame_start = 1
    scene.frame_end = int(output["durationFrames"])
    scene.render.filepath = os.path.join(output_dir, "frame-")
    scene.render.use_file_extension = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 15
    scene.render.film_transparent = False

    if render["engine"] == "cycles":
        scene.cycles.device = "CPU"
        scene.cycles.samples = int(render["samples"])
        scene.cycles.seed = int(render["seed"])
        scene.cycles.use_animated_seed = False
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.use_adaptive_sampling = render["quality"] != "hero"
        scene.cycles.adaptive_threshold = 0.02
        scene.cycles.max_bounces = 6
        scene.cycles.diffuse_bounces = 3
        scene.cycles.glossy_bounces = 3
        scene.cycles.transmission_bounces = 2
        scene.cycles.volume_bounces = 0
        scene.cycles.transparent_max_bounces = 2
        scene.render.use_persistent_data = True
    else:
        scene.eevee.taa_render_samples = int(render["samples"])

    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_manifest(
    output_dir: str,
    job: dict,
    frame_total: int,
    rendered_frames: int,
    elapsed: float,
    scene,
    job_path: str,
    template_path: str,
) -> dict:
    frames = []
    hashes = []
    total_bytes = 0
    for number in range(1, rendered_frames + 1):
        name = f"frame-{number:04d}.png"
        path = os.path.join(output_dir, name)
        if not os.path.isfile(path):
            raise RuntimeError(f"missing rendered frame: {name}")
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        size = os.path.getsize(path)
        total_bytes += size
        hashes.append(digest.hexdigest())
        frames.append({"frame": number, "file": name, "bytes": size, "sha256": digest.hexdigest()})
    sequence_digest = hashlib.sha256("\n".join(hashes).encode("ascii")).hexdigest()
    key_frames = {
        "first": frames[0]["sha256"] if frames else None,
        "middle": frames[rendered_frames // 2]["sha256"] if frames else None,
        "last": frames[-1]["sha256"] if frames else None,
    }
    manifest = {
        "schemaVersion": 1,
        "jobId": job["jobId"],
        "templateId": job["templateId"],
        "assetSetVersion": job["assetSetVersion"],
        "jobSha256": sha256_file(job_path),
        "templateSha256": sha256_file(template_path),
        "blenderVersion": bpy.app.version_string,
        "templateBlenderVersion": str(scene.get("p0_blender_version")),
        "engine": scene.render.engine,
        "samples": int(job["render"]["samples"]),
        "seed": int(job["render"]["seed"]),
        "width": int(job["output"]["width"]),
        "height": int(job["output"]["height"]),
        "fps": 30,
        "framePattern": "frame-%04d.png",
        "frameCount": rendered_frames,
        "durationFrames": frame_total,
        "partial": rendered_frames != frame_total,
        "totalBytes": total_bytes,
        "sequenceSha256": sequence_digest,
        "keyFrames": key_frames,
        "frames": frames,
        "elapsedSec": round(elapsed, 3),
        "secondsPerFrame": round(elapsed / max(1, rendered_frames), 3),
        "renderedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    write_json(os.path.join(output_dir, "manifest.json"), manifest)
    return manifest


def main():
    args = parse_args()
    with open(args["job"], "r", encoding="utf-8") as handle:
        job = json.load(handle)
    errors = validate_job(job)
    if errors:
        print("INVALID_JOB: " + "; ".join(errors), file=sys.stderr)
        raise SystemExit(2)

    template_id = job["templateId"]
    template_path = os.path.join(args["templates_dir"], TEMPLATES[template_id]["blend"])
    if not os.path.isfile(template_path):
        print(f"TEMPLATE_MISSING: {template_path}", file=sys.stderr)
        raise SystemExit(3)

    os.makedirs(args["output_dir"], exist_ok=True)
    cleanup_frames(args["output_dir"])
    frame_total = int(job["output"]["durationFrames"])
    rendered_frames = frame_total if args["max_frames"] is None else min(frame_total, args["max_frames"])
    progress_path = args["progress"] or os.path.join(args["output_dir"], "_progress.json")
    write_json(progress_path, {"frame": 0, "total": rendered_frames, "status": "loading"})

    bpy.ops.wm.open_mainfile(filepath=template_path)
    scene = bpy.context.scene
    if scene.get("p0_template_id") != template_id:
        print("TEMPLATE_MISMATCH: scene metadata does not match job.templateId", file=sys.stderr)
        raise SystemExit(3)
    require_template_blender_version(scene)

    action = resolve_action(template_id, job["action"])
    apply_camera(scene, TEMPLATES[template_id], action, int(job["output"]["durationFrames"]))

    parts = collect_parts(scene, TEMPLATES[template_id])

    bake_action(scene, template_id, parts, action)
    configure_render(scene, job, args["output_dir"])

    if args["still_frames"]:
        stills = [frame for frame in args["still_frames"] if frame <= frame_total]
        if not stills:
            print("STILLS_OUT_OF_RANGE: no requested frame is within durationFrames", file=sys.stderr)
            raise SystemExit(2)
        scene.render.use_file_extension = False
        started = time.time()
        for index, frame in enumerate(stills):
            scene.frame_set(frame)
            scene.render.filepath = os.path.join(args["output_dir"], f"frame-{frame:04d}.png")
            bpy.ops.render.render(write_still=True)
            write_json(
                progress_path,
                {
                    "frame": index + 1,
                    "total": len(stills),
                    "renderedFrame": frame,
                    "status": "rendering",
                    "elapsedSec": round(time.time() - started, 3),
                },
            )
        elapsed = time.time() - started
        write_json(progress_path, {"frame": len(stills), "total": len(stills), "status": "done"})
        write_json(
            os.path.join(args["output_dir"], "render.json"),
            {
                "jobId": job["jobId"],
                "templateId": template_id,
                "blenderVersion": bpy.app.version_string,
                "templateBlenderVersion": str(scene.get("p0_blender_version")),
                "engine": scene.render.engine,
                "samples": int(job["render"]["samples"]),
                "seed": int(job["render"]["seed"]),
                "width": int(job["output"]["width"]),
                "height": int(job["output"]["height"]),
                "fps": 30,
                "stills": stills,
                "durationFrames": frame_total,
                "partial": True,
                "elapsedSec": round(elapsed, 3),
                "renderedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            },
        )
        print(f"STILLS_DONE {job['jobId']} frames={stills} elapsed={elapsed:.1f}s")
        return

    scene.frame_end = rendered_frames

    total = rendered_frames
    started = time.time()

    def on_render_post(scene, *_):
        write_json(
            progress_path,
            {
                "frame": int(scene.frame_current),
                "total": total,
                "status": "rendering",
                "elapsedSec": round(time.time() - started, 3),
            },
        )

    bpy.app.handlers.render_post.append(on_render_post)
    try:
        bpy.ops.render.render(animation=True)
    finally:
        bpy.app.handlers.render_post.remove(on_render_post)

    elapsed = time.time() - started
    write_json(progress_path, {"frame": total, "total": total, "status": "done", "elapsedSec": round(elapsed, 3)})
    manifest = write_manifest(
        args["output_dir"],
        job,
        frame_total,
        rendered_frames,
        elapsed,
        scene,
        args["job"],
        template_path,
    )
    write_json(
        os.path.join(args["output_dir"], "render.json"),
        {
            "jobId": job["jobId"],
            "templateId": template_id,
            "blenderVersion": bpy.app.version_string,
            "templateBlenderVersion": str(scene.get("p0_blender_version")),
            "engine": scene.render.engine,
            "samples": int(job["render"]["samples"]),
            "seed": int(job["render"]["seed"]),
            "width": int(job["output"]["width"]),
            "height": int(job["output"]["height"]),
            "fps": 30,
            "frames": total,
            "frameStart": 1,
            "frameEnd": total,
            "durationFrames": frame_total,
            "partial": rendered_frames != frame_total,
            "sequenceSha256": manifest["sequenceSha256"],
            "keyFrames": manifest["keyFrames"],
            "elapsedSec": round(elapsed, 3),
            "secondsPerFrame": round(elapsed / max(1, total), 3),
            "renderedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
    )
    print(f"RENDER_DONE {job['jobId']} frames={total} elapsed={elapsed:.1f}s")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        traceback.print_exc()
        raise SystemExit(1)
