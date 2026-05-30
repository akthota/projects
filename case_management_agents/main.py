"""
Case Management Agents — End-to-End Orchestrator
=================================================

Demonstrates domain-scoped agents: each agent is configured for a specific
domain and will refuse requests that fall outside it.

Runs two independent workflows in sequence:
  A. Insurance domain  — flood damage claim
  B. IT-Support domain — production server outage

Each workflow:
  1. PlanningAdminAgent  — deploys a domain-specific case definition
  2. PlanningAgent       — classifies input and creates a case instance (domain-filtered)
  3. SpecialistAgent     — progresses the case through all stages (domain-guarded)

Run:
    python main.py

Requires:
    - .env file with ANTHROPIC_API_KEY, DATABASE_URL, MCP_SERVER_CWD
    - case_management_headless built:  cd ../case_management_headless && npm run build
    - Database migrated:               npx prisma migrate deploy
"""

import asyncio
import json

import planning_admin_agent
import planning_agent
import specialist_agent


# ── Scenario A: Insurance ─────────────────────────────────────────────────────

INSURANCE_DOMAIN = "insurance"

INSURANCE_DEFINITION = (
    "Create an insurance claim case type with four sequential stages: "
    "1) Intake — collect claimant details and incident information. "
    "2) Investigation — assess damage, gather evidence and third-party reports. "
    "3) Decision — review findings and determine claim approval or rejection. "
    "4) Payout — process approved payment or issue denial letter."
)

INSURANCE_SITUATION = (
    "Customer Jane Doe (policy #INS-2024-9982) is reporting a flood damage claim. "
    "Her property at 45 Maple Avenue, Austin TX suffered water damage on 2024-03-10 "
    "after a burst pipe. Estimated loss: $12,500. Contact: jane.doe@email.com, "
    "phone 512-555-0198."
)

# ── Scenario B: IT Support ────────────────────────────────────────────────────

IT_DOMAIN = "it-support"

IT_DEFINITION = (
    "Create an IT incident case type with four sequential stages: "
    "1) Triage — log the incident, assess severity and assign priority. "
    "2) Investigation — diagnose root cause, gather logs and metrics. "
    "3) Resolution — apply fix, patch or workaround and verify service restored. "
    "4) Post-Mortem — document findings, update runbooks and close ticket."
)

IT_SITUATION = (
    "Production API server prod-api-03 went down at 02:14 UTC on 2024-03-15. "
    "Error rate spiked to 100%, affecting approximately 2,000 active users. "
    "On-call engineer: Bob Smith (bob@company.com). "
    "Initial hypothesis: memory leak following the v3.2.1 deploy at 01:50 UTC."
)


# ── Workflow runner ───────────────────────────────────────────────────────────

async def run_workflow(domain: str, definition_instruction: str, situation: str) -> None:
    bar = "█" * 60
    print(f"\n\n{bar}")
    print(f"  DOMAIN: {domain.upper()}")
    print(bar)

    # Step 1: Admin Agent — deploy definition
    print(f"\n▶ [1/3] Planning Admin Agent deploying '{domain}' definition...")
    admin_result = await planning_admin_agent.run(definition_instruction, domain=domain)
    if not admin_result:
        print(f"ERROR: Planning Admin Agent returned no result for domain '{domain}'.")
        return
    print(f"  ✓ key='{admin_result['key']}' | id={admin_result['definition_id']}")
    print(f"  ✓ stages: {admin_result['plan_item_ids']}")

    # Step 2: Planning Agent — create case instance
    print(f"\n▶ [2/3] Planning Agent creating case instance for domain '{domain}'...")
    planning_result = await planning_agent.run(situation, domain=domain)
    if not planning_result:
        print(f"ERROR: Planning Agent returned no result for domain '{domain}'.")
        return
    case_id = planning_result["case_instance_id"]
    print(f"  ✓ case_instance_id={case_id} | definition='{planning_result['case_definition_key']}'")

    # Step 3: Specialist Agent — progress case
    print(f"\n▶ [3/3] Specialist Agent progressing case {case_id} (domain='{domain}')...")
    specialist_result = await specialist_agent.run(case_id, domain=domain)

    # Summary
    print(f"\n  ── Summary ({domain}) ──────────────────────────────────")
    print(f"  Case ID          : {case_id}")
    print(f"  Audit log entries: {specialist_result.get('history_count', 'N/A')}")
    if "final_states" in specialist_result:
        for element_id, state in specialist_result["final_states"].items():
            icon = "✓" if state == "COMPLETED" else "○"
            print(f"  {icon} {element_id}: {state}")


# ── Main ──────────────────────────────────────────────────────────────────────

async def main() -> None:
    print("\n" + "█"*60)
    print("  CASE MANAGEMENT AGENTS — DOMAIN-SCOPED WORKFLOW DEMO")
    print("█"*60)

    await run_workflow(INSURANCE_DOMAIN, INSURANCE_DEFINITION, INSURANCE_SITUATION)
    await run_workflow(IT_DOMAIN, IT_DEFINITION, IT_SITUATION)

    print("\n\n" + "█"*60)
    print("  ALL WORKFLOWS COMPLETE")
    print("█"*60 + "\n")


if __name__ == "__main__":
    asyncio.run(main())
