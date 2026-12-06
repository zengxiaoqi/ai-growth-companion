"""Standalone job validator (no bpy required).

    python3 blender/validate_scene.py job.json [--templates-dir templates]

Exit codes: 0 valid, 2 invalid job, 3 missing template.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from scene_registry import TEMPLATES, validate_job  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("job")
    parser.add_argument("--templates-dir", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "templates"))
    args = parser.parse_args()

    with open(args.job, "r", encoding="utf-8") as handle:
        job = json.load(handle)
    errors = validate_job(job)
    if errors:
        for error in errors:
            print(f"INVALID: {error}", file=sys.stderr)
        return 2

    template = TEMPLATES[job["templateId"]]
    path = os.path.join(args.templates_dir, template["blend"])
    if not os.path.isfile(path):
        print(f"MISSING_TEMPLATE: {path}", file=sys.stderr)
        return 3
    print(f"OK {job['jobId']} template={job['templateId']} frames={job['output']['durationFrames']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
