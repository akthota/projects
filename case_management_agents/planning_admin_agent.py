"""
Planning Admin Agent
====================
Designs and deploys case type definitions to the MCP backend.

Domain-scoped: only deploys definitions belonging to its configured domain.
Refuses requests for other domains.

Allowed MCP tools: deploy_case_definition
"""

from __future__ import annotations
import json
import anthropic
import config
import local_registry
from mcp_bridge import mcp_bridge

client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY)


def _system(domain):
    return (
        "You are the Planning Admin Agent for a CMMN 1.1 case management system.\n"
        "You are configured to operate exclusively within the \"" + domain + "\" domain.\n"
        "\n"
        "DOMAIN ENFORCEMENT:\n"
        "- You may ONLY create case definitions for the \"" + domain + "\" domain.\n"
        "- Refuse any request for a different domain and explain the restriction.\n"
        "- Every definition key MUST be prefixed with \"" + domain + "_\" (e.g. \"" + domain + "_claim\").\n"
        "\n"
        "When asked to create a definition:\n"
        "1. Design sequential stages as planItems. Each stage id and elementId must be identical\n"
        "   (e.g. \"task-intake\"). elementType is always \"TASK\".\n"
        "2. Wire sequential stages with entryCriteria sentries: each stage (except the first)\n"
        "   auto-enables when the previous one reaches COMPLETED state.\n"
        "3. Call deploy_case_definition with:\n"
        "     tenantId=\"" + config.TENANT_ID + "\"\n"
        "     userId=\"" + config.USER_ID + "\"\n"
        "     key: snake_case, prefixed with \"" + domain + "_\"\n"
        "     jsonDefinition: {\"planItems\": [...]}\n"
        "\n"
        "planItem JSON structure:\n"
        "{\n"
        "  \"id\": \"task-<name>\",\n"
        "  \"elementId\": \"task-<name>\",\n"
        "  \"elementType\": \"TASK\",\n"
        "  \"name\": \"Human readable stage name\",\n"
        "  \"description\": \"What happens here\",\n"
        "  \"entryCriteria\": [\n"
        "    {\"entryId\": \"sentry-<name>\", \"ifPart\": {\"sourceElementId\": \"task-<prev>\", \"standardEvent\": \"COMPLETED\"}}\n"
        "  ]\n"
        "}\n"
        "(Omit entryCriteria on the first stage.)\n"
        "\n"
        "After deploying, confirm the key, id, and ordered stage list."
    )


async def run(instruction, domain="general"):
    """
    Run the Planning Admin Agent.

    Args:
        instruction: Natural-language description of the case type to create.
        domain:      Domain restriction, e.g. "insurance", "it-support", "healthcare".

    Returns:
        dict with keys: key, definition_id, plan_item_ids, domain
    """
    print("\n" + "=" * 60)
    print("[PlanningAdminAgent|domain=" + domain + "] " + instruction)
    print("=" * 60)

    async with mcp_bridge() as bridge:
        tools = bridge.anthropic_tools_subset(["deploy_case_definition"])
        messages = [{"role": "user", "content": instruction}]
        deployed = None

        while True:
            response = client.messages.create(
                model=config.MODEL,
                max_tokens=4096,
                system=_system(domain),
                tools=tools,
                messages=messages,
            )

            text_parts = [b.text for b in response.content if hasattr(b, "text")]

            if response.stop_reason == "end_turn":
                print("[PlanningAdminAgent] " + "\n".join(text_parts))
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

                    if block.name == "deploy_case_definition":
                        result_data = json.loads(raw)
                        if "id" in result_data:
                            plan_item_ids = [
                                pi["id"]
                                for pi in block.input.get("jsonDefinition", {}).get("planItems", [])
                            ]
                            deployed = {
                                "key": result_data.get("key", block.input.get("key")),
                                "definition_id": result_data["id"],
                                "plan_item_ids": plan_item_ids,
                                "domain": domain,
                                "description": instruction,
                            }

                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": raw,
                    })

                messages.append({"role": "user", "content": tool_results})
            else:
                break

        if deployed:
            local_registry.register(
                key=deployed["key"],
                definition_id=deployed["definition_id"],
                description=deployed["description"],
                plan_item_ids=deployed["plan_item_ids"],
                domain=deployed["domain"],
            )
            print("[PlanningAdminAgent|domain=" + domain + "] Registered '" + deployed["key"] + "' -> " + deployed["definition_id"])

        return deployed or {}


if __name__ == "__main__":
    import asyncio, sys
    if len(sys.argv) >= 2:
        _domain = sys.argv[1]
        _instr = " ".join(sys.argv[2:]) if len(sys.argv) > 2 else "Create a standard case for the " + _domain + " domain."
    else:
        _domain = "insurance"
        _instr = "Create an insurance claim case with four stages: Intake, Investigation, Decision, and Payout."
    asyncio.run(run(_instr, domain=_domain))
