#!/usr/bin/env python3
"""Runs the shared job-contract corpus through the Python validator.

    python3 tools/check_contract_cases.py

The worker (`tools/check-contract-cases.js`) and the backend
(`blender-registry.spec.ts`) run the same corpus; the three validators must agree
on every verdict, otherwise a job could be accepted by one layer and rejected by
another. Message wording is intentionally not compared.
"""

from __future__ import annotations

import json
import os
import sys

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(TOOLS_DIR)
sys.path.insert(0, os.path.join(ROOT, "blender"))

from scene_registry import validate_job  # noqa: E402

CORPUS = os.path.join(ROOT, "test", "fixtures", "contract-cases.json")


def main() -> int:
    with open(CORPUS, "r", encoding="utf-8") as handle:
        corpus = json.load(handle)
    cases = corpus.get("cases")
    if not isinstance(cases, list) or not cases:
        raise SystemExit("contract-cases.json must declare a non-empty cases list")

    failures = []
    for case in cases:
        name = case.get("name")
        expected = case.get("expectValid")
        errors = validate_job(case.get("job"))
        valid = not errors
        if valid is not expected:
            failures.append({"name": name, "expectValid": expected, "actual": valid, "errors": errors})

    print(json.dumps({"validator": "python", "cases": len(cases), "failures": failures}, ensure_ascii=False, indent=2))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
