"""
Local registry of deployed case definitions.

The MCP server has no "list definitions" tool, so after the Planning Admin
Agent deploys a definition we store key/id/description/domain/plan_item_ids
locally in registry.json for the Planning Agent to reference.

Each entry is tagged with a domain string (e.g. "insurance", "it-support")
so that domain-scoped agents only see and operate on their own definitions.
"""

import json
import os

REGISTRY_FILE = os.path.join(os.path.dirname(__file__), "registry.json")


def _load():
    if not os.path.exists(REGISTRY_FILE):
        return {}
    with open(REGISTRY_FILE) as f:
        return json.load(f)


def _save(data):
    with open(REGISTRY_FILE, "w") as f:
        json.dump(data, f, indent=2)


def register(key, definition_id, description, plan_item_ids, domain="general"):
    """Called by Planning Admin Agent after a successful deploy_case_definition."""
    data = _load()
    data[key] = {
        "id": definition_id,
        "description": description,
        "domain": domain,
        "plan_item_ids": plan_item_ids,
    }
    _save(data)


def list_definitions(domain=None):
    """
    Return registered definitions, optionally filtered to a specific domain.
    Pass domain=None to return all definitions regardless of domain.
    """
    data = _load()
    results = []
    for k, v in data.items():
        if domain is not None and v.get("domain", "general") != domain:
            continue
        results.append({
            "key": k,
            "id": v["id"],
            "description": v["description"],
            "domain": v.get("domain", "general"),
            "plan_item_ids": v["plan_item_ids"],
        })
    return results


def get(key):
    return _load().get(key)


def get_by_instance_id(instance_id):
    """Look up a registry entry by its deployed definition id (not the case instance id)."""
    for entry in list_definitions():
        if entry["id"] == instance_id:
            return entry
    return None
