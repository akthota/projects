"""
Shared configuration for all case management agents.

Load order:
  1. tenant_config.json  — tenant_id (UUID) and user_id
  2. .env file           — secrets: ANTHROPIC_API_KEY, DATABASE_URL
  3. Environment vars    — override anything above

tenant_config.json lives next to this file and is safe to commit (no secrets).
"""

import json
import os
from dotenv import load_dotenv

load_dotenv()

# ── Tenant config (from JSON file) ────────────────────────────────────────────

_TENANT_CONFIG_PATH = os.path.join(os.path.dirname(__file__), "tenant_config.json")

def _load_tenant_config():
    if not os.path.exists(_TENANT_CONFIG_PATH):
        return {}
    with open(_TENANT_CONFIG_PATH) as f:
        return json.load(f)

_tenant_cfg = _load_tenant_config()

# tenant_id must be a UUID — loaded from tenant_config.json, overridable by env var
TENANT_ID: str = os.getenv("TENANT_ID") or _tenant_cfg.get("tenant_id", "")
if not TENANT_ID:
    raise RuntimeError(
        "tenant_id is not set. Add it to tenant_config.json or set the TENANT_ID env var."
    )

USER_ID: str = os.getenv("USER_ID") or _tenant_cfg.get("user_id", "agent-system")

# ── Secrets (from .env) ───────────────────────────────────────────────────────

ANTHROPIC_API_KEY: str = os.environ["ANTHROPIC_API_KEY"]
DATABASE_URL: str = os.environ["DATABASE_URL"]

# ── MCP server path ───────────────────────────────────────────────────────────

MCP_SERVER_CWD: str = os.getenv(
    "MCP_SERVER_CWD",
    r"C:\Users\Aruna\projects\case_management_headless",
)
MCP_SERVER_SCRIPT: str = os.path.join(MCP_SERVER_CWD, "dist", "mcp-server.js")

# ── Model ─────────────────────────────────────────────────────────────────────

MODEL: str = os.getenv("ANTHROPIC_MODEL", "claude-opus-4-6")
