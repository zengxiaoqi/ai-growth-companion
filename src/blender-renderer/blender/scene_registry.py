"""Template registry and job validation for the Blender render worker.

This module is deliberately free of `bpy` so it can run with a plain Python 3
interpreter. The worker uses it to reject a job before Blender is started; the
same rules are enforced again inside Blender (`render_scene.py`) because the
worker must not assume its own validator is the only line of defence.
"""

from __future__ import annotations

import math
import re
from typing import Any

SCHEMA_VERSION = 1
MANIFEST_SCHEMA_VERSION = 1
FRAME_PATTERN = "frame-%04d.png"
FPS = 30
MAX_DURATION_FRAMES = 240
MIN_DURATION_FRAMES = 24

JOB_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")

QUALITY_PRESETS = {
    "draft": {"samples": 16},
    "standard": {"samples": 32},
    "hero": {"samples": 96},
}

TEMPLATES = {
    "bear-slide": {
        "assetSetVersion": "bear-v1",
        "blend": "bear-slide.blend",
        "action": {
            "kind": "slide",
            "actorId": "bear",
            "propId": "slide",
            "defaultStart": [0.66, 2.6, 0.0],
            "defaultEnd": [4.26, 0.3, 0.0],
        },
        "camera": "wide",
    },
    "bear-dribble": {
        "assetSetVersion": "bear-v1",
        "blend": "bear-dribble.blend",
        "action": {
            "kind": "dribble",
            "actorId": "bear",
            "propId": "ball",
            "defaultBounce": {"periodFrames": 18, "height": 0.62},
            "defaultBallRestY": 0.27,
        },
        "camera": "medium",
    },
    "plant-growth": {
        "assetSetVersion": "plant-v1",
        "blend": "plant-growth.blend",
        "action": {
            "kind": "grow",
            "actorId": "plant",
            "propId": "pot",
            "defaultBloom": True,
        },
        "camera": "medium",
    },
}

TOP_KEYS = {"schemaVersion", "jobId", "sceneId", "templateId", "assetSetVersion", "action", "output", "render"}
ACTION_KEYS = {"kind", "actorId", "propId", "startFrame", "endFrame", "params"}
OUTPUT_KEYS = {"width", "height", "fps", "durationFrames", "format", "bitDepth", "framePattern", "colorSpace"}
RENDER_KEYS = {"quality", "engine", "seed", "samples"}
SLIDE_PARAM_KEYS = {"start", "end"}
DRIBBLE_PARAM_KEYS = {"bounce", "ballRestY"}
GROW_PARAM_KEYS = {"bloom"}
BOUNCE_KEYS = {"periodFrames", "height"}


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _vec3(value: Any, name: str, errors: list[str]) -> tuple[float, float, float] | None:
    if not (isinstance(value, (list, tuple)) and len(value) == 3):
        errors.append(f"{name} must be an array of 3 numbers")
        return None
    if not all(_is_number(item) for item in value):
        errors.append(f"{name} must contain finite numbers")
        return None
    return (float(value[0]), float(value[1]), float(value[2]))


def _check_keys(obj: Any, allowed: set[str], name: str, errors: list[str]) -> None:
    if not isinstance(obj, dict):
        errors.append(f"{name} must be an object")
        return
    unknown = sorted(set(obj.keys()) - allowed)
    if unknown:
        errors.append(f"{name} has unknown field(s): {', '.join(unknown)}")


def default_action(template_id: str, start_frame: int, end_frame: int) -> dict:
    template = TEMPLATES[template_id]
    spec = template["action"]
    if spec["kind"] == "slide":
        params = {"start": list(spec["defaultStart"]), "end": list(spec["defaultEnd"])}
    elif spec["kind"] == "dribble":
        params = {"bounce": dict(spec["defaultBounce"]), "ballRestY": spec["defaultBallRestY"]}
    else:
        params = {"bloom": spec["defaultBloom"]}
    return {
        "kind": spec["kind"],
        "actorId": spec["actorId"],
        "propId": spec["propId"],
        "startFrame": start_frame,
        "endFrame": end_frame,
        "params": params,
    }


def default_job(template_id: str, job_id: str, quality: str = "draft", duration_frames: int | None = None) -> dict:
    """Fixture helper used by tests and the sample render script."""
    template = TEMPLATES[template_id]
    duration = duration_frames or (
        90 if template_id == "bear-slide" else 120 if template_id == "plant-growth" else 96
    )
    width, height = (1280, 720) if quality == "draft" else (1920, 1080)
    return {
        "schemaVersion": SCHEMA_VERSION,
        "jobId": job_id,
        "sceneId": "scene-2",
        "templateId": template_id,
        "assetSetVersion": template["assetSetVersion"],
        "action": default_action(template_id, 1, duration),
        "output": {
            "width": width,
            "height": height,
            "fps": FPS,
            "durationFrames": duration,
            "format": "png",
            "bitDepth": 8,
            "framePattern": FRAME_PATTERN,
            "colorSpace": "srgb",
        },
        "render": {
            "quality": quality,
            "engine": "cycles",
            "seed": 20261128,
            "samples": QUALITY_PRESETS.get(quality, QUALITY_PRESETS["draft"])["samples"],
        },
    }


def validate_job(job: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(job, dict):
        return ["job must be an object"]
    _check_keys(job, TOP_KEYS, "job", errors)

    if job.get("schemaVersion") != SCHEMA_VERSION:
        errors.append(f"schemaVersion must be {SCHEMA_VERSION}")
    job_id = job.get("jobId")
    if not isinstance(job_id, str) or not JOB_ID_RE.match(job_id):
        errors.append("jobId must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")
    if not isinstance(job.get("sceneId"), str) or not job["sceneId"].strip():
        errors.append("sceneId must be a non-empty string")

    template_id = job.get("templateId")
    template = TEMPLATES.get(template_id) if isinstance(template_id, str) else None
    if template is None:
        errors.append(f"templateId must be one of: {', '.join(sorted(TEMPLATES))}")
        return errors
    if job.get("assetSetVersion") != template["assetSetVersion"]:
        errors.append(f"assetSetVersion must be {template['assetSetVersion']} for {template_id}")

    action = job.get("action")
    _check_keys(action, ACTION_KEYS, "action", errors)
    if isinstance(action, dict):
        spec = template["action"]
        if action.get("kind") != spec["kind"]:
            errors.append(f"action.kind must be {spec['kind']} for {template_id}")
        if action.get("actorId") != spec["actorId"]:
            errors.append(f"action.actorId must be {spec['actorId']}")
        if action.get("propId") != spec["propId"]:
            errors.append(f"action.propId must be {spec['propId']}")
        start_frame = action.get("startFrame")
        end_frame = action.get("endFrame")
        if not _is_int(start_frame) or start_frame < 1:
            errors.append("action.startFrame must be an integer >= 1")
        if not _is_int(end_frame) or end_frame < 1:
            errors.append("action.endFrame must be an integer >= 1")
        if _is_int(start_frame) and _is_int(end_frame) and end_frame <= start_frame:
            errors.append("action.endFrame must be greater than action.startFrame")
        params = action.get("params", {})
        param_keys = (
            SLIDE_PARAM_KEYS
            if spec["kind"] == "slide"
            else DRIBBLE_PARAM_KEYS
            if spec["kind"] == "dribble"
            else GROW_PARAM_KEYS
        )
        _check_keys(params, param_keys, "action.params", errors)
        if isinstance(params, dict):
            if spec["kind"] == "slide":
                for key in ("start", "end"):
                    if key in params:
                        vec = _vec3(params[key], f"action.params.{key}", errors)
                        if vec is not None:
                            if not (-2.0 <= vec[0] <= 6.0):
                                errors.append(f"action.params.{key}[0] must be within [-2, 6]")
                            if not (0.2 <= vec[1] <= 3.5):
                                errors.append(f"action.params.{key}[1] must be within [0.2, 3.5]")
                            if not (-0.5 <= vec[2] <= 0.5):
                                errors.append(f"action.params.{key}[2] must be within [-0.5, 0.5]")
                start = params.get("start", spec["defaultStart"])
                end = params.get("end", spec["defaultEnd"])
                if (
                    isinstance(start, (list, tuple))
                    and isinstance(end, (list, tuple))
                    and len(start) == 3
                    and len(end) == 3
                    and _is_number(start[0])
                    and _is_number(end[0])
                    and abs(float(end[0]) - float(start[0])) < 1.0
                ):
                    errors.append("slide start/end must be at least 1 world unit apart horizontally")
            elif spec["kind"] == "dribble":
                if "bounce" in params:
                    bounce = params["bounce"]
                    _check_keys(bounce, BOUNCE_KEYS, "action.params.bounce", errors)
                    if isinstance(bounce, dict):
                        period = bounce.get("periodFrames")
                        if not _is_int(period) or not (6 <= period <= 48):
                            errors.append("action.params.bounce.periodFrames must be an integer within [6, 48]")
                        height = bounce.get("height")
                        if not _is_number(height) or not (0.2 <= float(height) <= 1.0):
                            errors.append("action.params.bounce.height must be within [0.2, 1.0]")
                if "ballRestY" in params:
                    rest = params["ballRestY"]
                    if not _is_number(rest) or not (0.1 <= float(rest) <= 0.45):
                        errors.append("action.params.ballRestY must be within [0.1, 0.45]")
            else:
                if "bloom" in params and not isinstance(params["bloom"], bool):
                    errors.append("action.params.bloom must be a boolean")

    output = job.get("output")
    _check_keys(output, OUTPUT_KEYS, "output", errors)
    if isinstance(output, dict):
        width = output.get("width")
        height = output.get("height")
        if not _is_int(width) or not _is_int(height):
            errors.append("output.width/height must be integers")
        else:
            if width % 2 or height % 2:
                errors.append("output.width/height must be even")
            if not (320 <= width <= 1920) or not (180 <= height <= 1080):
                errors.append("output dimensions must be within 320x180 .. 1920x1080")
            if abs(width / height - 16 / 9) > 0.01:
                errors.append("output aspect ratio must be 16:9")
        if output.get("fps") != FPS:
            errors.append(f"output.fps must be {FPS}")
        duration = output.get("durationFrames")
        if not _is_int(duration) or not (MIN_DURATION_FRAMES <= duration <= MAX_DURATION_FRAMES):
            errors.append(f"output.durationFrames must be an integer within [{MIN_DURATION_FRAMES}, {MAX_DURATION_FRAMES}]")
        if output.get("format") != "png":
            errors.append("output.format must be png")
        if output.get("bitDepth") != 8:
            errors.append("output.bitDepth must be 8")
        if output.get("framePattern") != FRAME_PATTERN:
            errors.append(f"output.framePattern must be {FRAME_PATTERN}")
        if output.get("colorSpace") != "srgb":
            errors.append("output.colorSpace must be srgb")

    render = job.get("render")
    _check_keys(render, RENDER_KEYS, "render", errors)
    if isinstance(render, dict):
        if render.get("quality") not in QUALITY_PRESETS:
            errors.append(f"render.quality must be one of: {', '.join(sorted(QUALITY_PRESETS))}")
        if render.get("engine") not in ("cycles", "eevee"):
            errors.append("render.engine must be cycles or eevee")
        seed = render.get("seed")
        if not _is_int(seed) or not (0 <= seed <= 2147483647):
            errors.append("render.seed must be an integer within [0, 2147483647]")
        samples = render.get("samples")
        if not _is_int(samples) or not (1 <= samples <= 256):
            errors.append("render.samples must be an integer within [1, 256]")

    if isinstance(action, dict) and isinstance(output, dict):
        start_frame = action.get("startFrame")
        end_frame = action.get("endFrame")
        duration = output.get("durationFrames")
        if _is_int(start_frame) and _is_int(end_frame) and _is_int(duration):
            if start_frame > duration:
                errors.append("action.startFrame must not exceed output.durationFrames")
            if end_frame > duration:
                errors.append("action.endFrame must not exceed output.durationFrames")

    return errors


def resolve_action(template_id: str, action: dict) -> dict:
    """Merge job overrides with template defaults."""
    spec = TEMPLATES[template_id]["action"]
    params = dict(action.get("params") or {})
    if spec["kind"] == "slide":
        params.setdefault("start", list(spec["defaultStart"]))
        params.setdefault("end", list(spec["defaultEnd"]))
    elif spec["kind"] == "dribble":
        params.setdefault("bounce", dict(spec["defaultBounce"]))
        params.setdefault("ballRestY", spec["defaultBallRestY"])
    else:
        params.setdefault("bloom", spec["defaultBloom"])
    return {
        "kind": spec["kind"],
        "startFrame": int(action["startFrame"]),
        "endFrame": int(action["endFrame"]),
        "params": params,
    }
