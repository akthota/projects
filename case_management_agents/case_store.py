"""
Shared persistence layer — all state lives in JSON files under:
  ./case_definitions/   ← case type templates (Planning Admin Agent writes these)
  ./cases/              ← live case instances (Planning Agent creates, Specialist updates)
"""

import json
import os
import uuid
from datetime import datetime, timezone
from typing import Any

DEFINITIONS_DIR = "case_definitions"
CASES_DIR = "cases"


def _ensure_dirs() -> None:
    os.makedirs(DEFINITIONS_DIR, exist_ok=True)
    os.makedirs(CASES_DIR, exist_ok=True)


# ── Case Definitions ────────────────────────────────────────────────────────

def save_definition(definition: dict) -> str:
    """Persist a case type definition. Returns the case_type id."""
    _ensure_dirs()
    case_type = definition["case_type"]
    path = os.path.join(DEFINITIONS_DIR, f"{case_type}.json")
    with open(path, "w") as f:
        json.dump(definition, f, indent=2)
    return case_type


def load_definition(case_type: str) -> dict | None:
    path = os.path.join(DEFINITIONS_DIR, f"{case_type}.json")
    if not os.path.exists(path):
        return None
    with open(path) as f:
        return json.load(f)


def list_definitions() -> list[dict]:
    _ensure_dirs()
    result = []
    for fname in os.listdir(DEFINITIONS_DIR):
        if fname.endswith(".json"):
            with open(os.path.join(DEFINITIONS_DIR, fname)) as f:
                result.append(json.load(f))
    return result


# ── Case Instances ───────────────────────────────────────────────────────────

def create_case(case_type: str, title: str, initial_data: dict) -> dict:
    """Create and persist a new case instance. Returns the case dict."""
    _ensure_dirs()
    definition = load_definition(case_type)
    if not definition:
        raise ValueError(f"No definition found for case_type '{case_type}'")

    case = {
        "case_id": str(uuid.uuid4())[:8].upper(),
        "case_type": case_type,
        "title": title,
        "status": "open",
        "current_stage": definition["stages"][0]["name"],
        "stage_index": 0,
        "data": initial_data,
        "history": [],
        "created_at": _now(),
        "updated_at": _now(),
    }
    _save_case(case)
    return case


def load_case(case_id: str) -> dict | None:
    path = os.path.join(CASES_DIR, f"{case_id}.json")
    if not os.path.exists(path):
        return None
    with open(path) as f:
        return json.load(f)


def list_cases(status: str | None = None) -> list[dict]:
    _ensure_dirs()
    result = []
    for fname in os.listdir(CASES_DIR):
        if fname.endswith(".json"):
            with open(os.path.join(CASES_DIR, fname)) as f:
                c = json.load(f)
            if status is None or c.get("status") == status:
                result.append(c)
    return result


def update_case(case: dict) -> dict:
    """Persist updated case state. Caller mutates the dict, then calls this."""
    case["updated_at"] = _now()
    _save_case(case)
    return case


def advance_stage(case: dict) -> dict:
    """Move the case to the next stage. Raises if already at last stage."""
    definition = load_definition(case["case_type"])
    stages = definition["stages"]
    idx = case["stage_index"]
    if idx + 1 >= len(stages):
        raise ValueError("Case is already at the final stage.")
    case["stage_index"] = idx + 1
    case["current_stage"] = stages[idx + 1]["name"]
    case["history"].append({
        "event": "stage_advanced",
        "from": stages[idx]["name"],
        "to": stages[idx + 1]["name"],
        "timestamp": _now(),
    })
    return update_case(case)


def close_case(case: dict, resolution: str) -> dict:
    case["status"] = "closed"
    case["resolution"] = resolution
    case["history"].append({
        "event": "case_closed",
        "resolution": resolution,
        "timestamp": _now(),
    })
    return update_case(case)


def add_note(case: dict, note: str, author: str = "specialist") -> dict:
    case.setdefault("notes", []).append({
        "author": author,
        "text": note,
        "timestamp": _now(),
    })
    return update_case(case)


# ── Helpers ──────────────────────────────────────────────────────────────────

def _save_case(case: dict) -> None:
    path = os.path.join(CASES_DIR, f"{case['case_id']}.json")
    with open(path, "w") as f:
        json.dump(case, f, indent=2)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()
