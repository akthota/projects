# ARCHITECTURE.md — Case Management UI (v1)

Companion docs: [`PLAN.md`](./PLAN.md), [`CLAUDE.md`](./CLAUDE.md), [`MEMORY.md`](./MEMORY.md), [`ERRORS.md`](./ERRORS.md).

This document describes the architecture of the **UI layer** that sits in front of the headless CMMN 1.1 engine at `C:\Users\Aruna\projects\case_management_headless_v1`. The engine is purely transactional REST/JSON; the UI is the only user-facing surface.

---

## 1. Goals & non-goals

**Goals**
- A GOV.UK Design System (GDS) compliant web UI for four personas: case worker, case admin, tenant admin, developer console (plus hidden platform-admin views).
- Thin presentation layer — no business logic duplication; the engine remains the source of truth.
- Strict multi-tenant isolation enforced end-to-end (UI never lets a user see another tenant's data).
- Server-rendered first, progressively enhanced; works without JS for core flows (per GDS).
- Type-safe API access shared with the engine's Zod schemas where practical.

**Non-goals (v1)**
- No CMMN graphical editor (jsonDefinition is uploaded as JSON, validated, previewed).
- No real-time push (poll on demand; SSE/WS deferred to v2).
- No offline mode, no mobile-native app.
- Authentication remains the IDP's job. Engine stores user *records* (for assignment + audit attribution); UI consumes `/users` and `/users/me` but never holds passwords.

---

## 2. Tech stack

| Layer | Choice | Rationale |
| --- | --- | --- |
| Framework | **Next.js 14 (App Router)** + TypeScript 5 | SSR + server actions, file-based routing, matches engine's TS toolchain. |
| Design System | **govuk-frontend** (npm package) + a thin React wrapper | Official GDS components, accessible by default, WCAG 2.2 AA. |
| Styling | Sass from `govuk-frontend`, no Tailwind | Avoid drifting from GDS visual tokens. |
| Data fetching | Server Components + `fetch` against engine; client mutations via Server Actions | Keeps JWT off the browser where possible. |
| Validation | **Zod** (mirror of `case_management_headless_v1/src/types/cmmn.zod.ts`) | Single source of truth for shapes. |
| Auth | NextAuth.js (JWT strategy) → forwards Bearer to engine | Pluggable provider, dev uses header injection. |
| State | URL state + server cache; no Redux. `useFormState` for forms. | GDS prefers full page reloads; minimal client state. |
| Testing | Vitest (unit) + Playwright (E2E, axe-core for a11y) | Fast feedback + accessibility regression gate. |
| Lint/Format | ESLint + Prettier, `eslint-plugin-jsx-a11y` | Catches a11y violations early. |

---

## 3. High-level diagram

```
┌──────────────┐    HTTPS    ┌─────────────────────┐    HTTPS+JWT   ┌────────────────────┐
│   Browser    │ ──────────▶ │  Next.js (UI app)   │ ─────────────▶ │  Headless Engine   │
│  (GDS HTML)  │ ◀────────── │  RSC + Server Actns │ ◀───────────── │  Express + Prisma  │
└──────────────┘             └─────────────────────┘                └────────────────────┘
                                      │
                                      │ NextAuth (JWT)
                                      ▼
                              ┌──────────────────┐
                              │  Identity Prov.  │  (dev: stub; prod: OIDC)
                              └──────────────────┘
```

The UI process never touches Postgres directly. Every read/write is an HTTP call to the engine, with `Authorization: Bearer <jwt>` (claims `tenantId`, `userId`/`sub`). In dev the same headers `X-Tenant-ID` / `X-User-ID` are accepted by the engine's `tenantMiddleware`.

---

## 4. Folder layout (proposed)

```
case_management_ui_v1/
├── app/
│   ├── (auth)/sign-in/page.tsx
│   ├── (worker)/cases/page.tsx                     # list
│   ├── (worker)/cases/new/page.tsx                 # create
│   ├── (worker)/cases/[caseId]/page.tsx            # overview
│   ├── (worker)/cases/[caseId]/plan-items/[id]/page.tsx
│   ├── (worker)/cases/[caseId]/case-file/page.tsx
│   ├── (worker)/cases/[caseId]/audit/page.tsx
│   ├── (admin)/definitions/page.tsx
│   ├── (admin)/definitions/new/page.tsx
│   ├── (admin)/definitions/[id]/page.tsx
│   ├── (tenant)/tenants/page.tsx
│   ├── (dev)/api-explorer/page.tsx
│   ├── (dev)/feel-tester/page.tsx
│   └── layout.tsx                                  # GDS template, header, phase banner
├── components/govuk/                               # React wrappers: Button, Input, Table, Tag, ...
├── components/domain/                              # CaseSummaryCard, PlanItemTree, TransitionPanel
├── lib/
│   ├── api/                                        # Generated typed client, one file per resource
│   ├── auth.ts                                     # NextAuth config
│   ├── tenant.ts                                   # currentTenant() helper from session
│   ├── errors.ts                                   # CMMN code → GDS error summary mapping
│   └── zod/                                        # Mirrored schemas (kept in sync via script)
├── public/assets/                                  # govuk-frontend assets (copied at build)
├── styles/main.scss                                # @import "govuk-frontend/govuk/all";
├── tests/                                          # Vitest + Playwright
├── ARCHITECTURE.md
├── PLAN.md
├── CLAUDE.md
├── MEMORY.md
└── ERRORS.md
```

---

## 5. Module responsibilities

- **`lib/api/*`** — One module per engine resource (`caseDefinitions`, `cases`, `planItems`, `caseFileItems`, `sentryStates`). Each exports typed functions (`listCases`, `getCase`, `transitionPlanItem`, …). All calls go through a single `engineFetch()` that injects the Bearer token and tenant headers, sets a 10 s timeout, and surfaces typed `CMMNError`s.
- **`lib/errors.ts`** — Maps engine error codes (`INVALID_LIFECYCLE_TRANSITION`, `MULTIPLICITY_VIOLATION`, `CONCURRENT_MODIFICATION`, `SENTRY_EVALUATION_FAILED`, `TENANT_CONTEXT_MISSING`, `RESOURCE_NOT_FOUND`, `VALIDATION_ERROR`, `UNEXPECTED_ENGINE_ERROR`) to GDS Error Summary entries and field-level `govuk-error-message`s.
- **`components/govuk/*`** — Wrappers, not reskins. The Button component renders `<button class="govuk-button">…`; we add no CSS overrides. Variants (`secondary`, `warning`) match GDS classes 1:1.
- **`components/domain/*`** — Composite views (PlanItemTree renders STAGE/HUMAN_TASK/MILESTONE hierarchy with state Tags; TransitionPanel renders allowed lifecycle events using the engine's TRANSITION_TABLE).
- **`app/(worker|admin|tenant|dev)/*`** — Route groups by persona; each group gets its own GDS navigation bar but shares the global header/footer.

---

## 6. Tenancy & auth

- Session token = JWT with claims `{ tenantId, sub, roles[] }`. `roles` may include `platform-admin`, `tenant-admin`, and per-tenant operator roles. In v1 the UI ships an **auth stub** (`lib/auth/stub.ts`) — a signed-cookie session backed by a tiny in-memory dev user table — and an interface (`SessionProvider`) that production swaps for NextAuth/OIDC without route changes.
- `engineFetch()` always sends `Authorization: Bearer <jwt>` plus `X-Request-Id`. In dev it also accepts the engine's `X-Tenant-ID` / `X-User-ID` header fallback to ease curl-based testing.
- The engine's `tenantMiddleware` is the authoritative gate; the UI must never trust the session alone for cross-tenant decisions. Role gating in the UI is a UX optimisation only — a worker hitting an admin URL gets a `403` from the engine and a GDS error page.
- `/users/me` resolves the current engine user record from the JWT `sub` claim and powers the profile chip in the header. The UI caches the result for the session lifetime.
- Tenant switching (for users with multiple memberships) re-issues the session — no client-side mutation of `tenantId`.

---

## 7. Error handling pattern

1. `engineFetch()` parses the standard `{ error, code, message, context }` body.
2. Throws a typed `CMMNError` (subclass per code).
3. Server Action / Server Component catches it and converts to a `FormError` (Error Summary + per-field messages) or a full-page error (`error.tsx`).
4. `CONCURRENT_MODIFICATION` triggers an automatic single re-fetch + retry banner; never silent retry on mutating calls.
5. `VALIDATION_ERROR` is mirrored to the same Zod schema client-side, so most validation errors never reach the engine.

---

## 8. Accessibility & GDS compliance

- All pages use the `govuk-template` layout (skip link, header, phase banner, footer).
- Forms use `<fieldset>`, `<legend>`, `govuk-error-summary`, and inline error messages per the GDS pattern.
- Tables use `govuk-table` with sortable headers; status uses `govuk-tag` (colour map: ACTIVE=blue, COMPLETED=green, FAILED=red, TERMINATED=grey, SUSPENDED=yellow).
- Tested with axe-core in Playwright; CI fails on any WCAG 2.2 AA violation.
- Service name, phase banner ("Alpha"), and feedback link are mandatory in the global header.

---

## 9. Observability

- **Client**: minimal — page-view + error beacons.
- **Server (Next.js)**: structured logs (`pino`) with `tenantId`, `userId`, `requestId`; the same `requestId` is forwarded to the engine as `X-Request-Id` for end-to-end tracing.
- **Engine call metrics**: latency histogram per route, error code counter. Surfaced in the developer console.

---

## 10. Deployment topology (v1)

- Single Next.js process (Node 20), behind an HTTPS reverse proxy.
- Engine reachable on a private network only; UI is the only public surface.
- Secrets via env vars: `ENGINE_BASE_URL`, `NEXTAUTH_SECRET`, `OIDC_*`.
- No DB on the UI side; sessions stored in JWT cookies (signed + httpOnly + sameSite=lax).

---

## 11. Recently closed engine gaps (2026-06-07)

The following gaps are resolved by `case_management_headless_v1/docs/ENDPOINT_SPEC.md` and reflected throughout this document and `PLAN.md`:

- **Bulk transitions** — `POST /cases/:caseId/plan-items/transition-batch` (atomic by default). UI uses this in selection mode on the PlanItemTree.
- **Case-instance lifecycle** — `POST /cases/:caseId/{complete,suspend,resume,terminate,close}`. UI renders these as a GDS action bar on the case overview, filtered by current state.
- **Case-definition versioning** — extended `POST /case-definitions` with `versionOf`; new `GET /case-definitions/:name/versions`, `GET /case-definitions/:id/instances`, `POST /case-definitions/:id/deprecate`. Definitions stay immutable; new versions are explicit forks.
- **Tenants & users CRUD** — full surface under `/tenants` (platform-admin role only) and `/users` (tenant-scoped, mutation gated by `tenant-admin`). `/users/me` drives the profile chip.
- **FEEL standalone eval** — `POST /feel/evaluate`, sharing the engine's `SentryEvaluator.evaluateCondition()`. The dev-console FEEL tester does NOT duplicate the parser in the browser.

## 12. Out-of-scope risks still flagged

- **CMMN graphical editor** — large effort; v1 ships JSON upload + schema validation only.
- **Real-time updates** — polling only in v1; consider SSE once the engine exposes an event stream.
- **HumanTask assignee picker** — engine `/users` is available, but `PlanItem` has no assignee field on the API yet. Tracked in `PLAN.md` §6 for M2.
