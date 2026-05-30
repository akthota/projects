"""
MCP Bridge
==========
Async context manager that:
  1. Starts the case_management_headless MCP server as a stdio subprocess
  2. Initialises an MCP ClientSession
  3. Converts MCP tool schemas to Anthropic tool_use format
  4. Provides call_tool() for dispatching tool calls from Claude

Usage:
    async with MCPBridge() as bridge:
        tools = bridge.anthropic_tools()          # pass to client.messages.create()
        result = await bridge.call_tool(name, input)
"""

from __future__ import annotations

import json
import os
import sys
from contextlib import asynccontextmanager
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

import config


class MCPBridge:
    """Wraps a live MCP ClientSession and exposes helpers for Claude agents."""

    def __init__(self, session: ClientSession, tools: list) -> None:
        self._session = session
        self._tools = tools  # raw mcp Tool objects

    # ── Tool schema conversion ────────────────────────────────────────────────

    def anthropic_tools(self) -> list[dict]:
        """Return MCP tools converted to Anthropic tool_use schema format."""
        result = []
        for t in self._tools:
            result.append({
                "name": t.name,
                "description": t.description or "",
                "input_schema": t.inputSchema,
            })
        return result

    def anthropic_tools_subset(self, names: list[str]) -> list[dict]:
        """Return only the named subset of tools."""
        allowed = set(names)
        return [t for t in self.anthropic_tools() if t["name"] in allowed]

    # ── Tool dispatch ─────────────────────────────────────────────────────────

    async def call_tool(self, name: str, tool_input: dict) -> str:
        """Call an MCP tool and return the text result as a string."""
        result = await self._session.call_tool(name, tool_input)
        # MCP result.content is a list of content blocks
        parts = []
        for block in result.content:
            if hasattr(block, "text"):
                parts.append(block.text)
        return "\n".join(parts) if parts else "{}"


@asynccontextmanager
async def mcp_bridge():
    """Async context manager that yields a ready MCPBridge."""
    server_params = StdioServerParameters(
        command="node",
        args=[config.MCP_SERVER_SCRIPT],
        env={
            **os.environ,
            "DATABASE_URL": config.DATABASE_URL,
        },
    )

    async with stdio_client(server_params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools_response = await session.list_tools()
            bridge = MCPBridge(session, tools_response.tools)
            yield bridge
