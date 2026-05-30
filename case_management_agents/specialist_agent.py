"""
Specialist Agent
================
Progresses an open case instance through all its CMMN lifecycle stages.

Domain-scoped: verifies the case belongs to its configured domain before
processing, and refuses cases from other domains.

CMMN lifecycle:  AVAILABLE -enable-> ENABLED -start-> ACTIVE -complete-> COMPLETED

Allowed MCP tools: get_case_instance, transition_task, get_case_history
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
        "You are the Specialist Agent for a CMMN 1.1 case management system.\n"
        "You are configured to operate exclusively within the \"" + domain + "\" domain.\n"
        "\n"
        "DOMAIN ENFORCEMENT:\n"
        "- You may ONLY process case instances that belong to the \"" + domain + "\" domain.\n"
        "- If the case belongs to a different domain, refuse and explain the restriction.\n"
        "\n"
        "Your job is to progress a case through all plan item stages to completion.\n"
        "\n"
        "CMMN lifecycle:  AVAILABLE -> ENABLED -> ACTIVE -> COMPLETED\n"
        "Actions: enable (AVAILABLE->ENABLED), start (ENABLED->ACTIVE), complete (ACTIVE->COMPLETED)\n"
        "Completing a task triggers backend sentry evaluation which auto-enables the next task.\n"
        "\n"
        "Strategy:\n"
        "1. Call get_case_instance to see all planItems and their current states.\n"
        "2. Find the first planItem that is AVAILABLE or ENABLED.\n"
        "3. Drive it to COMPLETED:\n"
        "   - AVAILABLE: call enable, then start, then complete\n"
        "   - ENABLED:   call start, then complete\n"
        "   - ACTIVE:    call complete\n"
        "4. Call get_case_instance again to see updated states (next task may now be ENABLED).\n"
        "5. Repeat until ALL planItems are COMPLETED.\n"
        "6. Call get_case_history for the audit trail.\n"
        "7. Summarise the outcome.\n"
        "\n"
        "Always pass tenantId=\"" + config.TENANT_ID + "\" and userId=\"" + config.USER_ID + "\" to every tool call.\n"
        "Do not skip tasks — complete each one before moving to the next."
    )


async def run(case_instance_id, domain="general"):
    """
    Run the Specialist Agent on an existing case instance.

    Args:
        case_instance_id: The ID returned by create_case_instance.
        domain:           Domain restriction, e.g. "insurance", "it-support", "healthcare".

    Returns:
        dict with keys: case_instance_id, domain, final_states, history_count, summary
    """
    print("\n" + "=" * 60)
    print("[SpecialistAgent|domain=" + domain + "] Processing case: " + case_instance_id)
    print("=" * 60)

    # Domain guard: check the case definition's domain in the local registry
    registry_entry = local_registry.get_by_instance_id(case_instance_id)
    if registry_entry is None:
        print("  [WARNING] case not found in local registry; domain check skipped.")
    elif registry_entry.get("domain") != domain:
        raise ValueError(
            "Domain mismatch: case '" + case_instance_id + "' belongs to domain '"
            + str(registry_entry.get("domain")) + "' but this agent handles '"
            + domain + "' only."
        )

    async with mcp_bridge() as bridge:
        tools = bridge.anthropic_tools_subset([
            "get_case_instance",
            "transition_task",
            "get_case_history",
        ])

        initial_message = (
            "Progress case instance " + case_instance_id + " through all stages to completion. "
            "Domain: " + domain + ". "
            "Tenant: " + config.TENANT_ID + ", User: " + config.USER_ID + "."
        )
        messages = [{"role": "user", "content": initial_message}]
        final_result = {"case_instance_id": case_instance_id, "domain": domain}

        while True:
            response = client.messages.create(
                model=config.MODEL,
                max_tokens=8192,
                system=_system(domain),
                tools=tools,
                messages=messages,
            )

            text_parts = [b.text for b in response.content if hasattr(b, "text")]

            if response.stop_reason == "end_turn":
                summary = "\n".join(text_parts)
                print("[SpecialistAgent|domain=" + domain + "] " + summary)
                final_result["summary"] = summary
                break

            if response.stop_reason == "tool_use":
                messages.append({"role": "assistant", "content": response.content})
                tool_results = []

                for block in response.content:
                    if block.type != "tool_use":
                        continue
                    print("  [" + domain + "] -> " + block.name + " " + json.dumps(block.input))
                    raw = await bridge.call_tool(block.name, block.input)
                    print("  <- " + raw[:400])

                    if block.name == "get_case_instance":
                        data = json.loads(raw)
                        if "planItems" in data:
                            final_result["final_states"] = {
                                item["elementId"]: item["state"]
                                for item in data["planItems"]
                            }

                    if block.name == "get_case_history":
                        history = json.loads(raw)
                        if isinstance(history, list):
                            final_result["history_count"] = len(history)

                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": raw,
                    })

                messages.append({"role": "user", "content": tool_results})
            else:
                break

        return final_result


if __name__ == "__main__":
    import asyncio, sys
    if len(sys.argv) < 2:
        print("Usage: python specialist_agent.py <case_instance_id> [domain]")
        raise SystemExit(1)
    _case_id = sys.argv[1]
    _domain = sys.argv[2] if len(sys.argv) > 2 else "general"
    result = asyncio.run(run(_case_id, domain=_domain))
    print("\nFinal result: " + json.dumps(result, indent=2))
