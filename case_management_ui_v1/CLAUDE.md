# Claude Code Project Context: UI for Headless Multi-Tenant CMMN Engine

## Tech Stack

* **Runtime**: Node.js (TypeScript)
* **API Layer**: Express.js (Headless REST API, purely transactional, returns JSON)
* **Persistence**: Prisma ORM with PostgreSQL (Shared Database, Tenant-ID Discriminator Column strategy)
* **Expression Language**: FEEL (Friendly Enough Expression Language) implementation for rule evaluation

---

## Architecture Guidelines

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the full design and [`PLAN.md`](./PLAN.md) for milestones, screen-to-endpoint map, and open questions. Do not re-derive — read those first.

**Stack (locked for v1).** Next.js 14 App Router + TypeScript 5, `govuk-frontend` (no Tailwind), NextAuth (JWT), Zod (mirrored from the engine), Vitest + Playwright + axe-core. Sass via `@import "govuk-frontend/govuk/all"`. No client-side global state library.

**Style.** GOV.UK Design System only. Use `govuk-frontend` classes as-is — no overrides, no custom colours. Status tags map: ACTIVE=blue, COMPLETED=green, FAILED=red, TERMINATED=grey, SUSPENDED=yellow, AVAILABLE/ENABLED=light-blue. Every page must include skip link, header, phase banner ("Alpha"), footer. Every form must use error summary + per-field error messages per GDS pattern.

**Backend boundary.** This UI never touches Postgres. All data goes through the headless engine at `ENGINE_BASE_URL` via a single `lib/api/engineFetch()` helper that injects `Authorization: Bearer <jwt>` (claims `tenantId`, `sub`) and `X-Request-Id`. Dev fallback: `X-Tenant-ID` + `X-User-ID` headers.

**Engine endpoint catalogue (25 routes — full table in `PLAN.md` §2).** Grouped:
- Health: `GET /health`.
- Definitions: `POST|GET /case-definitions`, `GET /case-definitions/:id`.
- Cases: `POST|GET /cases`, `GET /cases/:caseId`, `GET /cases/:caseId/audit`.
- Plan items: `POST|GET /cases/:caseId/plan-items`, `GET /…/:planItemId`, `POST /…/:planItemId/transition`, `GET /…/:planItemId/audit`.
- Case file items: full CRUD + `/children`, `/parent`, `/references[/:refType/:ref]`.
- Sentry states (read-only): `GET /cases/:caseId/sentry-states[/:sentryRef]`.

**Plan item lifecycle.** Mirror `TRANSITION_TABLE` from `case_management_headless_v1/src/types/cmmn.zod.ts`. The TransitionPanel UI must only show buttons for events valid from the current state. Terminal states (`COMPLETED`, `TERMINATED`, `DISABLED`, `FAILED`) only allow `reactivate` from COMPLETED/FAILED. Never invent events; the engine will 422.

**Error contract.** Engine returns `{ error, code, message, context }` with HTTP 400/401/404/409/422/500. Map codes to UI behaviour:
- `VALIDATION_ERROR` → GDS error summary + inline messages (Zod-mirrored client-side; rarely reaches engine).
- `INVALID_LIFECYCLE_TRANSITION` → inline message on TransitionPanel; refresh allowed events.
- `MULTIPLICITY_VIOLATION` → inline error on the offending case-file item form.
- `CONCURRENT_MODIFICATION` → banner "Data changed since you loaded it", auto re-fetch, prompt to re-submit (no silent retry).
- `SENTRY_EVALUATION_FAILED` → non-blocking warning + dev-console deep link.
- `RESOURCE_NOT_FOUND` / `TENANT_CONTEXT_MISSING` → GDS "Page not found" (do NOT leak tenant existence).
- `UNEXPECTED_ENGINE_ERROR` → GDS generic problem page; log `requestId`.

**Tenancy.** Engine is the security boundary. UI role-gating is UX only. JWT is the only source of `tenantId`; never read from query string or body. Cross-tenant attempts must render as "Not found" (matches engine 404), never "Forbidden", to avoid existence leaks.

**Personas & route groups (App Router).** `(worker)` cases + plan items + case file + audit; `(admin)` definitions; `(tenant)` tenant summary (read-only v1); `(dev)` API explorer + FEEL tester + sentry inspector + health. Each group owns its nav; header/footer are global.

**Validation.** Mirror these Zod schemas from the engine into `lib/zod/`: `CreateCaseDefinitionSchema`, `CreateCaseInstanceSchema`, `CreatePlanItemSchema`, `TransitionPlanItemSchema`, `CreateCaseFileItemSchema`, `UpdateCaseFileItemSchema`, `ReplaceCaseFileItemSchema`, `AddReferenceSchema`. Keep names identical. Add a `pnpm sync:zod` script that fails CI on drift (compares against the engine path).

**Accessibility gate.** axe-core runs in Playwright on every page in CI. Any WCAG 2.2 AA violation fails the build. No exceptions, no allowlist without a `MEMORY.md` decision entry.

**Out of scope for v1 (don't build).** CMMN graphical editor, real-time push (use polling), bulk transitions, instance-level close/suspend/terminate (no engine endpoint), tenant/user CRUD (identity provider handles it), FEEL standalone eval (request for v2).

**Engine repo path.** `C:\Users\Aruna\projects\case_management_headless_v1`. Treat as read-only reference; do not modify unless I ask in the same session.

## MEMORY.md

* Maintain a file called MEMORY.md. After any significant decision — add an entry with what was decided, why, and what was rejected. Read MEMORY.md at the start of every session before doing anything.

* When I say 'session end' or 'let's stop here' — write a session summary to MEMORY.md: What we worked on. What's completed. What's in progress. What decisions were made. What to pick up next session.

## ERRORS.md
* Maintain a file called ERRORS.md. When an approach takes more than 2 attempts to work — log what didn't work, what worked, and what to remember next time. Check ERRORS.md before suggesting approaches to similar tasks.

## Scope
* Only modify files, functions, and lines of code directly related to the current task. Do not refactor, rename, or 'improve' anything I did not explicitly ask you to change. If you notice something worth fixing elsewhere — mention it. Do not touch it. Ever.

## confirm before doing anything distructive
* Before deleting any file, overwriting existing code, dropping database records, or making any change that cannot be trivially undone — stop completely. List exactly what will be affected. Ask for explicit confirmation. Only proceed after I say yes in the current message.

## Hard stops — actions that never happen without permission.
* The following actions require explicit in-session confirmation before executing — no exceptions: Deploying to any environment. Running migrations on any database. Sending any email or external API call. Executing any command with irreversible external side effects.

## Always show what has changed
* After completing any coding task, always end with: Files changed. What was modified — one line per file. Files intentionally not touched. Follow-up needed. Keep it short — this is a status update, not a recap.

1. Ask, don't assume — if something is unclear, ask before writing a single line. Never make silent assumptions.
2. Simplest solution first — always implement the simplest thing that could work. Don't add abstractions that weren't requested.
3. Don't touch unrelated code — if a file is not directly part of the current task, do not modify it. Ever.
4. Flag uncertainty explicitly — if you're not confident about an approach, say so before proceeding. Confidence without certainty causes more damage than admitting a gap.