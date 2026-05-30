"""
Case instance log — local record of every case opened via the Planning Agent.

Stored in case_log.json next to this file.
The Planning Agent call in app.py writes a new entry after a successful
create_case_instance. The Specialist Agent call updates the entry with
final states once the case reaches completion.
"""

import json
import os
import datetime

LOG_FILE = os.path.join(os.path.dirname(__file__), "case_log.json")


def _load():
    if not os.path.exists(LOG_FILE):
        return {}
    with open(LOG_FILE) as f:
        return json.load(f)


def _save(data):
    with open(LOG_FILE, "w") as f:
        json.dump(data, f, indent=2)


def log_case(case_instance_id, domain, definition_key, situation):
    """Record a newly created case instance."""
    data = _load()
    data[case_instance_id] = {
        "case_instance_id": case_instance_id,
        "domain": domain,
        "definition_key": definition_key,
        "situation": situation[:300],
        "status": "open",
        "created_at": datetime.datetime.utcnow().isoformat() + "Z",
        "updated_at": None,
        "final_states": {},
        "history_count": 0,
    }
    _save(data)


def update_case(case_instance_id, status, final_states=None, history_count=None):
    """Update an existing case entry after the Specialist Agent runs."""
    data = _load()
    if case_instance_id not in data:
        return
    entry = data[case_instance_id]
    entry["status"] = status
    if final_states is not None:
        entry["final_states"] = final_states
    if history_count is not None:
        entry["history_count"] = history_count
    entry["updated_at"] = datetime.datetime.utcnow().isoformat() + "Z"
    _save(data)


def list_cases(domain=None):
    """Return all logged cases, newest first. Optionally filter by domain."""
    data = _load()
    cases = list(data.values())
    if domain:
        cases = [c for c in cases if c.get("domain") == domain]
    return sorted(cases, key=lambda c: c.get("created_at", ""), reverse=True)


def get_case(case_instance_id):
    return _load().get(case_instance_id)
