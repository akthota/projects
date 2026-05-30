"""
Planning Agent
==============
Identifies the right case type for a given input and creates a case instance.

Domain-scoped: only sees definitions for its configured domain and refuses
situations that belong to a different domain.

Allowed MCP tools: create_case_instance
"""

from __future__ import annotations
import json
import anthropic
import config
import local_registry
from mcp_bridge import mcp_bridge

client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY)


def _system(domain, definitions):
    if definitions:
        defs_text = "\n".join(
            "  - key=" + d["key"] + " | id=" + d["id"] + " | " + d["description"]
            for d in definitions
        )
    else:
        defs_text = "  (none — run PlanningAdminAgent for this domain first)"

    return (
        "You are the Planning Agent for a CMMN 1.1 case management system.\n"
        "You are configured to operate exclusively within the \"" + domain + "\" domain.\n"
        "\n"
        "DOMAIN ENFORCEMENT:\n"
        "- You may ONLY handle situations that belong to the \"" + domain + "\" domain.\n"
        "- If the input describes a situation from a different domain, refuse and explain.\n"
        "- You may only create instances from the definitions listed below.\n"
        "\n"
        "Available case definitions for domain \"" + domain + "\":\n"
        + defs_text + "\n"
        "\n"
        "When given a situation in your domain:\n"
        "1. Identify which definition best matches.\n"
        "2. Extract relevant facts into caseFileItems (names, dates, amounts, etc.).\n"
        "3. Call create_case_instance with:\n"
        "     tenantId=\"" + config.TENANT_ID + "\"\n"
        "     userId=\"" + config.USER_ID + "\"\n"
        "     caseDefinitionId: the matched definition id\n"
        "     caseFileItems: extracted data object\n"
        "\n"
        "Confirm the case instance ID and which definition was used."
    )


async def run(situation, domain="general"):
    """
    Run the Planning Agent.

    Args:
        situation: Natural-language description of the case to be opened.
        domain:    Domain restriction, e.g. "insurance", "it-support", "healthcare".

    Returns:
        dict with keys: case_instance_id, case_definition_key, domain, summary
    """
    print("\n" + "=" * 60)
    print("[PlanningAgent|domain=" + domain + "] " + situation)
    print("=" * 60)

    definitions = local_registry.list_definitions(domain=domain)
    if not definitions:
        raise RuntimeError(
            "No case definitions found for domain '" + domain + "'. "
            "Run PlanningAdminAgent for this domain first."
        )

    async with mcp_bridge() as bridge:
        tools = bridge.anthropic_tools_subset(["create_case_instance"])
        messages = [{"role": "user", "content": situation}]
        created = None

        while True:
            response = client.messages.create(
                model=config.MODEL,
                max_tokens=4096,
                system=_system(domain, definitions),
                tools=tools,
                messages=messages,
            )

            text_parts = [b.text for b in response.content if hasattr(b, "text")]

            if response.stop_reason == "end_turn":
                print("[PlanningAgent] " + "\n".join(text_parts))
                break

            if response.stop_reason == "tool_use":
                messages.append({"role": "assistant", "content": response.content})
                tool_results = []

                for block in response.content:
                    if block.type != "tool_use":
                        continue
                    print("  -> " + block.name)
                    raw = await bridge.call_tool(block.name, block.input)
                    print("  <- " + raw[:300])

                    if block.name == "create_case_instance":
                        result_data = json.loads(raw)
                        if "id" in result_data:
                            def_id = block.input.get("caseDefinitionId", "")
                            matched_key = next(
                                (d["key"] for d in definitions if d["id"] == def_id),
                                "unknown",
                            )
                            created = {
                                "case_instance_id": result_data["id"],
                                "case_definition_key": matched_key,
                                "domain": domain,
                                "summary": "\n".join(text_parts),
                            }

                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": raw,
                    })

                messages.append({"role": "user", "content": tool_results})
            else:
                break

        if created:
            print("[PlanningAgent|domain=" + domain + "] Created instance: " + created["case_instance_id"])

        return created or {}


if __name__ == "__main__":
    import asyncio, sys
    if len(sys.argv) >= 2:
        _domain = sys.argv[1]
        _situation = " ".join(sys.argv[2:]) if len(sys.argv) > 2 else "A new case has arrived."
    else:
        _domain = "insurance"
        _situation = (
            "Customer Jane Doe is reporting a flood damage claim. "
            "Her property at 45 Maple Avenue suffered water damage on 2024-03-10. "
            "Estimated loss: $12,500."
        )
    asyncio.run(run(_situation, domain=_domain))
