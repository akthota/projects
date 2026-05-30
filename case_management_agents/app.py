"""
Case Management Agents — Gradio Web Interface
GDS (Government Digital Service) Design System compliant
"""

import asyncio
import datetime
import json
import queue
import sys
import threading

import gradio as gr

import case_log
import local_registry
import planning_admin_agent
import planning_agent
import specialist_agent


# ── Async runner with stdout capture ─────────────────────────────────────────

class _QueueWriter:
    def __init__(self, q):
        self._q = q
    def write(self, text):
        if text:
            self._q.put(text)
    def flush(self):
        pass

_DONE = object()

def _stream_agent(coro_factory):
    q = queue.Queue()
    result_holder = [None]
    error_holder  = [None]

    def _thread():
        writer = _QueueWriter(q)
        old = sys.stdout
        sys.stdout = writer
        try:
            result_holder[0] = asyncio.run(coro_factory())
        except Exception as exc:
            error_holder[0] = exc
            q.put("\n[ERROR] " + str(exc) + "\n")
        finally:
            sys.stdout = old
            q.put(_DONE)

    threading.Thread(target=_thread, daemon=True).start()
    accumulated = ""
    while True:
        item = q.get()
        if item is _DONE:
            break
        accumulated += item
        yield accumulated, None
    yield accumulated, result_holder[0]


# ── Gradio 6 chat helpers ─────────────────────────────────────────────────────

def _msg(role, content):
    return {"role": role, "content": content}

def _append(history, user_text, assistant_text):
    return history + [_msg("user", user_text), _msg("assistant", assistant_text)]

def _update_last(history, new_content):
    for i in range(len(history) - 1, -1, -1):
        if history[i]["role"] == "assistant":
            history = list(history)
            history[i] = _msg("assistant", new_content)
            return history
    return history


# ── Domain helpers ────────────────────────────────────────────────────────────

def _known_domains():
    domains = sorted({e["domain"] for e in local_registry.list_definitions()})
    return domains or ["nsip", "insurance", "it-support"]


# ── Tab 1: Planning Admin Agent ───────────────────────────────────────────────

def run_admin(domain, instruction, history):
    if not domain.strip():
        yield _append(history, "", "Enter a domain before deploying."), gr.update(), ""
        return
    if not instruction.strip():
        yield _append(history, "", "Enter an instruction describing the case type."), gr.update(), ""
        return

    history = _append(history, instruction, "Processing — deploying case definition...")
    yield history, gr.update(interactive=False), ""

    accumulated_log = ""
    result = None
    for accumulated_log, result in _stream_agent(
        lambda: planning_admin_agent.run(instruction, domain=domain)
    ):
        pass

    if result and result.get("key"):
        reply = (
            "**Definition deployed**\n\n"
            "Key: `" + result["key"] + "`\n"
            "ID: `" + result["definition_id"] + "`\n"
            "Stages: " + " → ".join(result.get("plan_item_ids", [])) + "\n\n"
            "```\n" + accumulated_log + "```"
        )
    else:
        reply = "```\n" + accumulated_log + "```"

    history = _update_last(history, reply)
    yield history, gr.update(interactive=True), accumulated_log


# ── Tab 2: Planning Agent ─────────────────────────────────────────────────────

def run_planning(domain, situation, history):
    if not domain.strip():
        yield _append(history, "", "Enter a domain before opening a case."), gr.update(), "", ""
        return
    if not situation.strip():
        yield _append(history, "", "Describe the situation to open a case."), gr.update(), "", ""
        return

    history = _append(history, situation, "Processing — identifying case type and creating instance...")
    yield history, gr.update(interactive=False), "", ""

    accumulated_log = ""
    result = None
    for accumulated_log, result in _stream_agent(
        lambda: planning_agent.run(situation, domain=domain)
    ):
        pass

    case_id = ""
    if result and result.get("case_instance_id"):
        case_id = result["case_instance_id"]
        case_log.log_case(
            case_instance_id=case_id,
            domain=result.get("domain", domain),
            definition_key=result.get("case_definition_key", ""),
            situation=situation,
        )
        reply = (
            "**Case instance created**\n\n"
            "Case ID: `" + case_id + "`\n"
            "Definition: `" + result.get("case_definition_key", "") + "`\n"
            "Domain: `" + result.get("domain", domain) + "`\n\n"
            "Copy the case ID and paste it into the Specialist tab to progress this case.\n\n"
            "```\n" + accumulated_log + "```"
        )
    else:
        reply = "```\n" + accumulated_log + "```"

    history = _update_last(history, reply)
    yield history, gr.update(interactive=True), accumulated_log, case_id


# ── Tab 3: Specialist Agent ───────────────────────────────────────────────────

def run_specialist(case_id, domain, history):
    if not case_id.strip():
        yield _append(history, "", "Enter a case instance ID."), gr.update()
        return
    if not domain.strip():
        yield _append(history, "", "Enter the domain for this case."), gr.update()
        return

    msg = "Progress case `" + case_id + "` in domain `" + domain + "`"
    history = _append(history, msg, "Processing — progressing case through all stages...")
    yield history, gr.update(interactive=False)

    accumulated_log = ""
    result = None
    for accumulated_log, result in _stream_agent(
        lambda: specialist_agent.run(case_id.strip(), domain=domain)
    ):
        pass

    if result and result.get("final_states"):
        states = result["final_states"]
        all_done = all(s == "COMPLETED" for s in states.values())
        status_str = "\n".join(
            ("✓ " if s == "COMPLETED" else "○ ") + k + ": " + s
            for k, s in states.items()
        )
        overall = "completed" if all_done else "in-progress"
        case_log.update_case(
            case_id.strip(),
            status=overall,
            final_states=states,
            history_count=result.get("history_count"),
        )
        reply = (
            "**Case " + ("completed" if all_done else "progressed") + "**\n\n"
            + status_str + "\n\n"
            "Audit log entries: " + str(result.get("history_count", "N/A")) + "\n\n"
            "```\n" + accumulated_log + "```"
        )
    else:
        reply = "```\n" + accumulated_log + "```"

    history = _update_last(history, reply)
    yield history, gr.update(interactive=True)


# ── Tab 4: Dashboard ──────────────────────────────────────────────────────────

GDS_TAG = {
    "open":        '<strong class="govuk-tag govuk-tag--grey">Open</strong>',
    "in-progress": '<strong class="govuk-tag govuk-tag--blue">In progress</strong>',
    "completed":   '<strong class="govuk-tag govuk-tag--green">Completed</strong>',
}


def _cases_html(domain_filter):
    cases = case_log.list_cases(domain=domain_filter if domain_filter != "All" else None)
    if not cases:
        return (
            "<p class='govuk-body govuk-!-colour-secondary' style='padding:16px'>"
            "No cases found. Use the Open a case tab to create one.</p>"
        )

    rows = ""
    for c in cases:
        states = c.get("final_states", {})
        total  = len(states)
        done   = sum(1 for s in states.values() if s == "COMPLETED")
        progress = (str(done) + " of " + str(total) + " stages") if total else "—"
        tag    = GDS_TAG.get(c.get("status", "open"), GDS_TAG["open"])
        created = c.get("created_at", "")[:19].replace("T", " ") if c.get("created_at") else "—"
        rows += (
            "<tr class='govuk-table__row'>"
            "<td class='govuk-table__cell govuk-!-font-size-16' style='font-family:monospace'>" + c["case_instance_id"] + "</td>"
            "<td class='govuk-table__cell'>" + c.get("domain", "") + "</td>"
            "<td class='govuk-table__cell'>" + c.get("definition_key", "") + "</td>"
            "<td class='govuk-table__cell'>" + tag + "</td>"
            "<td class='govuk-table__cell'>" + progress + "</td>"
            "<td class='govuk-table__cell govuk-!-colour-secondary govuk-!-font-size-16'>" + created + "</td>"
            "<td class='govuk-table__cell govuk-!-colour-secondary govuk-!-font-size-16' style='max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'>" + c.get("situation", "")[:100] + "</td>"
            "</tr>"
        )

    return (
        "<table class='govuk-table' style='width:100%'>"
        "<thead class='govuk-table__head'><tr class='govuk-table__row'>"
        "<th class='govuk-table__header'>Case ID</th>"
        "<th class='govuk-table__header'>Domain</th>"
        "<th class='govuk-table__header'>Definition</th>"
        "<th class='govuk-table__header'>Status</th>"
        "<th class='govuk-table__header'>Progress</th>"
        "<th class='govuk-table__header'>Created</th>"
        "<th class='govuk-table__header'>Situation</th>"
        "</tr></thead>"
        "<tbody class='govuk-table__body'>" + rows + "</tbody>"
        "</table>"
        "<p class='govuk-body-s govuk-!-colour-secondary'>"
        + str(len(cases)) + " case(s) — refreshed " + datetime.datetime.utcnow().strftime("%H:%M:%S UTC")
        + "</p>"
    )


def _definitions_html():
    defs = local_registry.list_definitions()
    if not defs:
        return (
            "<p class='govuk-body govuk-!-colour-secondary' style='padding:16px'>"
            "No definitions deployed. Use the Define case types tab to deploy one.</p>"
        )

    rows = ""
    for d in defs:
        stages = " → ".join(d.get("plan_item_ids", []))
        rows += (
            "<tr class='govuk-table__row'>"
            "<td class='govuk-table__cell' style='font-family:monospace'>" + d["key"] + "</td>"
            "<td class='govuk-table__cell'>" + d["domain"] + "</td>"
            "<td class='govuk-table__cell govuk-!-colour-secondary govuk-!-font-size-16'>" + d.get("description", "")[:100] + "</td>"
            "<td class='govuk-table__cell govuk-!-font-size-16' style='color:#1d70b8'>" + stages + "</td>"
            "</tr>"
        )

    return (
        "<table class='govuk-table' style='width:100%'>"
        "<thead class='govuk-table__head'><tr class='govuk-table__row'>"
        "<th class='govuk-table__header'>Key</th>"
        "<th class='govuk-table__header'>Domain</th>"
        "<th class='govuk-table__header'>Description</th>"
        "<th class='govuk-table__header'>Stages</th>"
        "</tr></thead>"
        "<tbody class='govuk-table__body'>" + rows + "</tbody>"
        "</table>"
    )


# ── GDS CSS ───────────────────────────────────────────────────────────────────

GDS_CSS = """
/* ── GDS font & base ─────────────────────────────────── */
* { box-sizing: border-box; }

body, .gradio-container, .svelte-1b8vqlw {
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    background-color: #f3f2f1 !important;
    color: #0b0c0c !important;
}

/* ── Remove Gradio chrome ────────────────────────────── */
footer { display: none !important; }
.gr-prose h1, .prose h1 { display: none; }
.gradio-container { max-width: 1200px !important; margin: 0 auto; padding: 0 !important; }

/* ── GDS Crown header bar ────────────────────────────── */
.gds-header {
    background: #0b0c0c;
    color: #fff;
    padding: 10px 30px;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0;
    margin-bottom: 0;
}
.gds-header span { color: #fff; font-size: 30px; font-weight: 700; }

/* ── Page wrapper ────────────────────────────────────── */
.gds-page { background: #fff; padding: 30px; border-bottom: 1px solid #b1b4b6; }
.gds-caption { font-size: 18px; color: #505a5f; font-weight: 400; margin-bottom: 4px; }
.gds-heading { font-size: 36px; font-weight: 700; color: #0b0c0c; margin: 0 0 20px 0; border-bottom: 2px solid #1d70b8; padding-bottom: 12px; }

/* ── Tabs ────────────────────────────────────────────── */
.tabs { background: #fff !important; border: none !important; }
.tab-nav button {
    background: #f3f2f1 !important;
    border: 1px solid #b1b4b6 !important;
    border-bottom: none !important;
    border-radius: 0 !important;
    color: #0b0c0c !important;
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 16px !important;
    font-weight: 400 !important;
    padding: 10px 20px !important;
    margin-right: 4px !important;
}
.tab-nav button.selected {
    background: #fff !important;
    font-weight: 700 !important;
    border-top: 4px solid #1d70b8 !important;
    color: #0b0c0c !important;
}
.tab-nav button:hover:not(.selected) {
    background: #e8f1fb !important;
    color: #003078 !important;
}
.tabitem { background: #fff !important; padding: 24px 0 !important; border: 1px solid #b1b4b6 !important; border-top: none !important; }

/* ── Labels ──────────────────────────────────────────── */
label span, .block label span {
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 16px !important;
    font-weight: 700 !important;
    color: #0b0c0c !important;
    margin-bottom: 4px !important;
    display: block;
}

/* ── Inputs & Textareas ──────────────────────────────── */
textarea, input[type="text"], .gr-text-input input {
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 16px !important;
    color: #0b0c0c !important;
    border: 2px solid #0b0c0c !important;
    border-radius: 0 !important;
    padding: 8px !important;
    background: #fff !important;
    box-shadow: none !important;
}
textarea:focus, input[type="text"]:focus {
    outline: 3px solid #ffdd00 !important;
    outline-offset: 0 !important;
    box-shadow: inset 0 0 0 2px #0b0c0c !important;
}

/* ── Buttons ─────────────────────────────────────────── */
button.primary, .gr-button-primary {
    background: #00703c !important;
    color: #fff !important;
    border: 2px solid transparent !important;
    border-radius: 0 !important;
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 18px !important;
    font-weight: 700 !important;
    padding: 8px 16px !important;
    box-shadow: 0 2px 0 #002d18 !important;
    cursor: pointer !important;
}
button.primary:hover { background: #005a30 !important; }
button.primary:focus {
    outline: 3px solid #ffdd00 !important;
    outline-offset: 0 !important;
    background: #ffdd00 !important;
    color: #0b0c0c !important;
    box-shadow: 0 2px 0 #0b0c0c !important;
}
button.secondary, .gr-button-secondary {
    background: #f3f2f1 !important;
    color: #0b0c0c !important;
    border: 2px solid #0b0c0c !important;
    border-radius: 0 !important;
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 16px !important;
    font-weight: 700 !important;
    padding: 6px 14px !important;
    box-shadow: 0 2px 0 #0b0c0c !important;
    cursor: pointer !important;
}
button.secondary:hover { background: #e8e8e8 !important; }

/* ── Chatbot ─────────────────────────────────────────── */
.chatbot {
    border: 1px solid #b1b4b6 !important;
    border-radius: 0 !important;
    background: #f3f2f1 !important;
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
}
.chatbot .message.user {
    background: #d2e2f1 !important;
    color: #0b0c0c !important;
    border-radius: 0 !important;
    border-left: 4px solid #1d70b8 !important;
    font-size: 16px !important;
}
.chatbot .message.bot {
    background: #fff !important;
    color: #0b0c0c !important;
    border-radius: 0 !important;
    border-left: 4px solid #00703c !important;
    font-size: 16px !important;
}

/* ── Case ID output box ──────────────────────────────── */
.case-id-box textarea {
    font-family: monospace !important;
    font-size: 16px !important;
    font-weight: 700 !important;
    color: #1d70b8 !important;
    background: #e8f1fb !important;
    border: 2px solid #1d70b8 !important;
}

/* ── GDS Table ───────────────────────────────────────── */
.govuk-table { font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif; font-size: 16px; width: 100%; border-collapse: collapse; }
.govuk-table__header { font-weight: 700; padding: 10px 20px 10px 0; border-bottom: 1px solid #b1b4b6; text-align: left; color: #0b0c0c; vertical-align: bottom; }
.govuk-table__cell { padding: 10px 20px 10px 0; border-bottom: 1px solid #b1b4b6; vertical-align: top; color: #0b0c0c; }
.govuk-table__row:last-child .govuk-table__cell { border-bottom: none; }
.govuk-!-colour-secondary { color: #505a5f !important; }
.govuk-!-font-size-16 { font-size: 14px !important; }
.govuk-body { font-size: 16px; line-height: 1.5; color: #0b0c0c; }
.govuk-body-s { font-size: 14px; color: #505a5f; margin-top: 8px; }

/* ── GDS Tags ────────────────────────────────────────── */
.govuk-tag {
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif;
    font-size: 14px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase;
    padding: 2px 8px; display: inline-block;
}
.govuk-tag--grey   { color: #454f52; background: #dde0e2; }
.govuk-tag--blue   { color: #144e81; background: #d2e2f1; }
.govuk-tag--green  { color: #005a30; background: #cce2d8; }
.govuk-tag--red    { color: #6f0811; background: #f6d7d2; }

/* ── Section labels ──────────────────────────────────── */
.gds-section-header {
    font-size: 24px; font-weight: 700; color: #0b0c0c;
    border-bottom: 1px solid #b1b4b6; padding-bottom: 8px; margin: 24px 0 16px 0;
}
.gds-hint { font-size: 16px; color: #505a5f; margin-top: -8px; margin-bottom: 12px; }

/* ── Dropdown ────────────────────────────────────────── */
select, .gr-dropdown select {
    font-family: "GDS Transport", "Helvetica Neue", Arial, sans-serif !important;
    font-size: 16px !important; border: 2px solid #0b0c0c !important;
    border-radius: 0 !important; padding: 6px !important;
}

/* ── Inset panel ─────────────────────────────────────── */
.gds-inset {
    border-left: 10px solid #b1b4b6; padding: 12px 16px;
    margin: 16px 0; background: #fff;
}
"""


# ── Gradio layout ─────────────────────────────────────────────────────────────

def build_app():
    with gr.Blocks(title="Case Management - PoC — DEFRA.GOV.UK") as app:

        # Crown header
        gr.HTML("""
        <div class="gds-header">
            <span>Case Management PoC - DEFRA.GOV.UK</span>
        </div>
        <div class="gds-page">
            <p class="gds-caption">Planning Inspectorate</p>
            <h1 class="gds-heading">Case Management</h1>
            <p class="govuk-body">AI agents for managing nationally significant infrastructure project cases.
            Each agent operates within a configured domain only.</p>
        </div>
        """)

        with gr.Tabs():

            # ── Tab 1: Admin ──────────────────────────────────────────────────
            with gr.Tab("Define case types"):
                gr.HTML("""
                <div style="padding:0 0 16px 0">
                    <h2 class="gds-section-header">Deploy a case type definition</h2>
                    <p class="govuk-body">The Planning Admin Agent will design a CMMN 1.1 compliant definition
                    with sequential plan items and sentry wiring, then deploy it to the backend.</p>
                </div>
                """)
                with gr.Row():
                    admin_domain = gr.Textbox(
                        label="Domain",
                        placeholder="e.g. nsip",
                        scale=1,
                    )
                    admin_run_btn = gr.Button("Deploy definition", variant="primary", scale=1)

                admin_instruction = gr.Textbox(
                    label="Instruction",
                    placeholder="Describe the case type and its stages in plain English",
                    lines=4,
                )
                gr.HTML('<p class="gds-hint">The agent will convert this into a structured CMMN JSON definition.</p>')
                admin_chat = gr.Chatbot(label="Agent response", height=400)
                admin_log  = gr.Textbox(label="Agent log", lines=5, visible=False)
                admin_clear = gr.Button("Clear", variant="secondary", size="sm")

                admin_run_btn.click(
                    fn=run_admin,
                    inputs=[admin_domain, admin_instruction, admin_chat],
                    outputs=[admin_chat, admin_run_btn, admin_log],
                )
                admin_clear.click(lambda: ([], ""), outputs=[admin_chat, admin_instruction])

            # ── Tab 2: Planning ───────────────────────────────────────────────
            with gr.Tab("Open a case"):
                gr.HTML("""
                <div style="padding:0 0 16px 0">
                    <h2 class="gds-section-header">Open a new case</h2>
                    <p class="govuk-body">The Planning Agent will identify the correct case type from your
                    description and create a case instance in the system.</p>
                </div>
                """)
                with gr.Row():
                    plan_domain = gr.Textbox(
                        label="Domain",
                        placeholder="e.g. nsip",
                        scale=1,
                    )
                    plan_run_btn = gr.Button("Open case", variant="primary", scale=1)

                plan_situation = gr.Textbox(
                    label="Situation",
                    placeholder="Describe the case in plain English — include promoter name, project type, location, and key dates",
                    lines=5,
                )
                plan_chat = gr.Chatbot(label="Agent response", height=360)
                with gr.Row():
                    plan_log = gr.Textbox(label="Agent log", lines=4, visible=False)
                    plan_case_id = gr.Textbox(
                        label="Case reference (copy this for the Progress a case tab)",
                        interactive=False,
                        scale=1,
                        elem_classes=["case-id-box"],
                    )
                plan_clear = gr.Button("Clear", variant="secondary", size="sm")

                plan_run_btn.click(
                    fn=run_planning,
                    inputs=[plan_domain, plan_situation, plan_chat],
                    outputs=[plan_chat, plan_run_btn, plan_log, plan_case_id],
                )
                plan_clear.click(lambda: ([], "", ""), outputs=[plan_chat, plan_situation, plan_case_id])

            # ── Tab 3: Specialist ─────────────────────────────────────────────
            with gr.Tab("Progress a case"):
                gr.HTML("""
                <div style="padding:0 0 16px 0">
                    <h2 class="gds-section-header">Progress an open case</h2>
                    <p class="govuk-body">The Specialist Agent will advance the case through each stage
                    of its lifecycle — from Available through to Completed.</p>
                    <div class="gds-inset">
                        <p class="govuk-body" style="margin:0">
                        CMMN lifecycle: <strong>Available → Enabled → Active → Completed</strong>
                        </p>
                    </div>
                </div>
                """)
                with gr.Row():
                    spec_case_id  = gr.Textbox(label="Case reference", placeholder="Paste the case ID from the Open a case tab", scale=2)
                    spec_domain   = gr.Textbox(label="Domain", placeholder="e.g. nsip", scale=1)
                    spec_run_btn  = gr.Button("Progress case", variant="primary", scale=1)

                spec_chat  = gr.Chatbot(label="Agent response", height=480)
                spec_clear = gr.Button("Clear", variant="secondary", size="sm")

                spec_run_btn.click(
                    fn=run_specialist,
                    inputs=[spec_case_id, spec_domain, spec_chat],
                    outputs=[spec_chat, spec_run_btn],
                )
                spec_clear.click(lambda: [], outputs=[spec_chat])

            # ── Tab 4: Dashboard ──────────────────────────────────────────────
            with gr.Tab("Dashboard"):
                gr.HTML("""
                <div style="padding:0 0 16px 0">
                    <h2 class="gds-section-header">Case overview</h2>
                    <p class="govuk-body">Live status of all case instances and deployed case type definitions.</p>
                </div>
                """)
                with gr.Row():
                    dash_domain = gr.Dropdown(
                        label="Filter by domain",
                        choices=["All"] + _known_domains(),
                        value="All",
                        scale=1,
                    )
                    dash_refresh_btn = gr.Button("Refresh", variant="secondary", scale=1)

                gr.HTML('<h3 class="gds-section-header" style="font-size:19px;margin-top:24px">Case instances</h3>')
                dash_cases_html = gr.HTML(value=_cases_html("All"))

                gr.HTML('<h3 class="gds-section-header" style="font-size:19px;margin-top:32px">Deployed case type definitions</h3>')
                dash_defs_html  = gr.HTML(value=_definitions_html())

                def _refresh(domain_filter):
                    domains = ["All"] + sorted({e["domain"] for e in local_registry.list_definitions()})
                    return (
                        _cases_html(domain_filter),
                        _definitions_html(),
                        gr.update(choices=domains),
                    )

                dash_refresh_btn.click(
                    fn=_refresh,
                    inputs=[dash_domain],
                    outputs=[dash_cases_html, dash_defs_html, dash_domain],
                )
                dash_domain.change(
                    fn=_refresh,
                    inputs=[dash_domain],
                    outputs=[dash_cases_html, dash_defs_html, dash_domain],
                )

    return app


if __name__ == "__main__":
    app = build_app()
    app.launch(
        server_name="0.0.0.0",
        server_port=7860,
        share=False,
        css=GDS_CSS,
    )
