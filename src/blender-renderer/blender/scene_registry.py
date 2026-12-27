"""Template registry and job validation for the Blender render worker.

This module is deliberately free of `bpy` so it can run with a plain Python 3
interpreter. The worker uses it to reject a job before Blender is started; the
same rules are enforced again inside Blender (`render_scene.py`) because the
worker must not assume its own validator is the only line of defence.

`registry.json` is the single source of truth for templates, their action
contract and their parameter ranges. The worker (`worker/registry.ts`) and the
backend (`blender-job.ts`, checked against this file by
`blender-registry.spec.ts`) derive from the same data, so a new template is one
declaration instead of one edit per layer.
"""

from __future__ import annotations

import copy
import json
import math
import os
import re
from typing import Any

SCHEMA_VERSION = 1
MANIFEST_SCHEMA_VERSION = 1
FRAME_PATTERN = "frame-%04d.png"
FPS = 30
MAX_DURATION_FRAMES = 240
MIN_DURATION_FRAMES = 24
MAX_SCENE_ID_LENGTH = 120

JOB_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")

QUALITY_PRESETS = {
    "draft": {"samples": 16},
    "standard": {"samples": 32},
    "hero": {"samples": 96},
}

TOP_KEYS = {"schemaVersion", "jobId", "sceneId", "templateId", "assetSetVersion", "action", "output", "render"}
ACTION_KEYS = {"kind", "actorId", "propId", "startFrame", "endFrame", "params"}
OUTPUT_KEYS = {"width", "height", "fps", "durationFrames", "format", "bitDepth", "framePattern", "colorSpace"}
RENDER_KEYS = {"quality", "engine", "seed", "samples"}

PARAM_TYPES = {"vec3", "number", "integer", "boolean", "object"}
CONSTRAINT_TYPES = {"minAxisDistance"}
TEMPLATE_KEYS = (
    "id",
    "blend",
    "assetSetVersion",
    "motion",
    "actorId",
    "propId",
    "camera",
    "defaultDurationFrames",
    "partGroups",
    "params",
    "constraints",
)

REGISTRY_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "registry.json")


def _check_param_spec(spec: Any, where: str) -> None:
    if not isinstance(spec, dict) or spec.get("type") not in PARAM_TYPES:
        raise RuntimeError(f"registry {where} must declare one of: {', '.join(sorted(PARAM_TYPES))}")
    kind = spec["type"]
    if kind == "object":
        fields = spec.get("fields")
        if not isinstance(fields, dict) or not fields:
            raise RuntimeError(f"registry {where} must declare non-empty fields")
        for name, field_spec in fields.items():
            _check_param_spec(field_spec, f"{where}.{name}")
        return
    if kind == "boolean":
        return
    if kind == "vec3":
        for key in ("min", "max"):
            bounds = spec.get(key)
            if not (isinstance(bounds, list) and len(bounds) == 3):
                raise RuntimeError(f"registry {where}.{key} must be an array of 3 numbers")
        return
    for key in ("min", "max"):
        if not _is_number(spec.get(key)):
            raise RuntimeError(f"registry {where}.{key} must be a finite number")


def _load_registry() -> dict:
    with open(REGISTRY_PATH, "r", encoding="utf-8") as handle:
        registry = json.load(handle)
    templates = registry.get("templates") if isinstance(registry, dict) else None
    if not isinstance(templates, list) or not templates:
        raise RuntimeError("registry.json must declare a non-empty templates list")
    seen: set[str] = set()
    for template in templates:
        if not isinstance(template, dict):
            raise RuntimeError("registry.json templates must be objects")
        for key in TEMPLATE_KEYS:
            if key not in template:
                raise RuntimeError(f"registry template {template.get('id')!r} is missing {key}")
        if template["id"] in seen:
            raise RuntimeError(f"registry declares template {template['id']!r} twice")
        seen.add(template["id"])
        if not isinstance(template["params"], dict):
            raise RuntimeError(f"registry template {template['id']!r} params must be an object")
        for name, spec in template["params"].items():
            _check_param_spec(spec, f"{template['id']}.{name}")
        for constraint in template["constraints"]:
            if not isinstance(constraint, dict) or constraint.get("type") not in CONSTRAINT_TYPES:
                raise RuntimeError(
                    f"registry template {template['id']!r} declares an unknown constraint: {constraint!r}"
                )
    return registry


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


REGISTRY = _load_registry()
TEMPLATES = {template["id"]: template for template in REGISTRY["templates"]}


def _validate_param(spec: dict, value: Any, path: str, errors: list[str]) -> None:
    kind = spec["type"]
    if kind == "vec3":
        vec = _vec3(value, path, errors)
        if vec is None:
            return
        for axis in range(3):
            low = float(spec["min"][axis])
            high = float(spec["max"][axis])
            if not (low <= vec[axis] <= high):
                errors.append(f"{path}[{axis}] must be within [{low}, {high}]")
        return
    if kind == "number":
        if not _is_number(value):
            errors.append(f"{path} must be a finite number")
            return
        low = float(spec["min"])
        high = float(spec["max"])
        if not (low <= float(value) <= high):
            errors.append(f"{path} must be within [{low}, {high}]")
        return
    if kind == "integer":
        low = int(spec["min"])
        high = int(spec["max"])
        if not _is_int(value):
            errors.append(f"{path} must be an integer within [{low}, {high}]")
            return
        if not (low <= value <= high):
            errors.append(f"{path} must be an integer within [{low}, {high}]")
        return
    if kind == "boolean":
        if not isinstance(value, bool):
            errors.append(f"{path} must be a boolean")
        return
    if kind == "object":
        if not isinstance(value, dict):
            errors.append(f"{path} must be an object")
            return
        _check_keys(value, set(spec["fields"]), path, errors)
        for name, field_spec in spec["fields"].items():
            field_path = f"{path}.{name}"
            if name not in value:
                errors.append(f"{field_path} is required")
            else:
                _validate_param(field_spec, value[name], field_path, errors)
        return
    raise RuntimeError(f"unknown param type: {kind}")


def _default_params(template: dict) -> dict:
    return {
        name: copy.deepcopy(spec["default"])
        for name, spec in template["params"].items()
        if "default" in spec
    }


def resolve_params(template: dict, params: Any) -> dict:
    """Template defaults with the job's overrides applied on top."""
    resolved = _default_params(template)
    if isinstance(params, dict):
        for name, value in params.items():
            if name in template["params"]:
                resolved[name] = copy.deepcopy(value)
    return resolved


def _validate_constraints(template: dict, params: dict, errors: list[str]) -> None:
    for constraint in template["constraints"]:
        if constraint["type"] != "minAxisDistance":
            raise RuntimeError(f"unknown constraint type: {constraint['type']}")
        left_name, right_name = constraint["params"]
        axis = int(constraint["axis"])
        minimum = float(constraint["min"])
        left = params.get(left_name)
        right = params.get(right_name)
        if (
            isinstance(left, (list, tuple))
            and isinstance(right, (list, tuple))
            and len(left) > axis
            and len(right) > axis
            and _is_number(left[axis])
            and _is_number(right[axis])
            and abs(float(right[axis]) - float(left[axis])) < minimum
        ):
            errors.append(
                f"action.params.{left_name}/{right_name} must be at least {minimum} apart on axis {axis}"
            )


def default_action(template_id: str, start_frame: int, end_frame: int) -> dict:
    template = TEMPLATES[template_id]
    return {
        "kind": template["motion"],
        "actorId": template["actorId"],
        "propId": template["propId"],
        "startFrame": start_frame,
        "endFrame": end_frame,
        "params": _default_params(template),
    }


def default_job(template_id: str, job_id: str, quality: str = "draft", duration_frames: int | None = None) -> dict:
    """Fixture helper used by tests and the sample render script."""
    template = TEMPLATES[template_id]
    duration = duration_frames or int(template["defaultDurationFrames"])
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
    scene_id = job.get("sceneId")
    if not isinstance(scene_id, str) or not scene_id:
        errors.append("sceneId must be a non-empty string")
    elif len(scene_id) > MAX_SCENE_ID_LENGTH:
        errors.append(f"sceneId must be at most {MAX_SCENE_ID_LENGTH} characters")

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
        if action.get("kind") != template["motion"]:
            errors.append(f"action.kind must be {template['motion']} for {template_id}")
        if action.get("actorId") != template["actorId"]:
            errors.append(f"action.actorId must be {template['actorId']} for {template_id}")
        if action.get("propId") != template["propId"]:
            errors.append(f"action.propId must be {template['propId']} for {template_id}")
        start_frame = action.get("startFrame")
        end_frame = action.get("endFrame")
        if not _is_int(start_frame) or start_frame < 1:
            errors.append("action.startFrame must be an integer >= 1")
        if not _is_int(end_frame) or end_frame < 1:
            errors.append("action.endFrame must be an integer >= 1")
        if _is_int(start_frame) and _is_int(end_frame) and end_frame <= start_frame:
            errors.append("action.endFrame must be greater than action.startFrame")
        params = action.get("params", {})
        _check_keys(params, set(template["params"]), "action.params", errors)
        if isinstance(params, dict):
            for name, spec in template["params"].items():
                path = f"action.params.{name}"
                if name not in params:
                    if "default" not in spec:
                        errors.append(f"{path} is required")
                    continue
                _validate_param(spec, params[name], path, errors)
            _validate_constraints(template, resolve_params(template, params), errors)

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
    template = TEMPLATES[template_id]
    return {
        "kind": template["motion"],
        "startFrame": int(action["startFrame"]),
        "endFrame": int(action["endFrame"]),
        "params": resolve_params(template, action.get("params")),
    }
