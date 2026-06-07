# PLAN.md — Case Management UI (v1)

Companion: [`ARCHITECTURE.md`](./ARCHITECTURE.md). Read that first for stack, layout, and tenancy rules.

> **2026-06-07 update.** All five engine gaps from the previous revision are closed (per `case_management_headless_v1/docs/ENDPOINT_SPEC.md`). The endpoint catalogue and milestones below now target the expanded surface.

---

## 1. Scope (agreed)

Four personas in v1, all GDS-styled:
1. **Case worker** — runtime: list/open cases, work plan items, edit case-file items, view timeline.
2. **Case admin** — definitions: upload/list/inspect `CaseDefinition` JSON, manage versions, deprecate.
3. **Tenant admin** — tenant CRUD (now engine-backed) + user CRUD inside their tenant.
4. **Developer console** — API explorer, FEEL expression tester (engine-backed), raw JSON viewers, sentry inspector.

A separate **platform-admin** role exists at the JWT layer and is the only role that can list/create tenants. UI shows it as a hidden top-level menu when claim is present.

---

## 2. Engine endpoint catalogue (post-gap-closure)

| # | Method | Path | Used by |
| -- | ------ | ------------------------------------------------------------------- | ------- |
| 1 | GET    | `/health`                                                           | Dev console |
| 2 | POST   | `/case-definitions` (optional `versionOf`)                          | Case admin |
| 3 | GET    | `/case-definitions`                                                 | Case admin, Worker create-case flow |
| 4 | GET    | `/case-definitions/:id`                                             | Case admin |
| 5 | GET    | `/case-definitions/:name/versions`                                  | Case admin |
| 6 | GET    | `/case-definitions/:id/instances`                                   | Case admin (pre-deprecate check) |
| 7 | POST   | `/case-definitions/:id/deprecate`                                   | Case admin |
| 8 | POST   | `/cases`                                                            | Worker |
| 9 | GET    | `/cases` (`?state=`)                                                | Worker |
| 10 | GET   | `/cases/:caseId`                                                    | Worker |
| 11 | GET   | `/cases/:caseId/audit`                                              | Worker, Dev console |
| 12 | POST  | `/cases/:caseId/complete`                                           | Worker |
| 13 | POST  | `/cases/:caseId/suspend`                                            | Worker |
| 14 | POST  | `/cases/:caseId/resume`                                             | Worker |
| 15 | POST  | `/cases/:caseId/terminate`                                          | Worker |
| 16 | POST  | `/cases/:caseId/close`                                              | Worker |
| 17 | POST  | `/cases/:caseId/plan-items`                                         | Worker (rare; usually engine-cascaded) |
| 18 | GET   | `/cases/:caseId/plan-items`                                         | Worker |
| 19 | GET   | `/cases/:caseId/plan-items/:planItemId`                             | Worker |
| 20 | POST  | `/cases/:caseId/plan-items/:planItemId/transition`                  | Worker (single transition) |
| 21 | POST  | `/cases/:caseId/plan-items/transition-batch`                        | Worker (bulk; atomic by default) |
| 22 | GET   | `/cases/:caseId/plan-items/:planItemId/audit`                       | Worker, Dev console |
| 23 | POST  | `/cases/:caseId/case-file-items`                                    | Worker |
| 24 | GET   | `/cases/:caseId/case-file-items`                                    | Worker |
| 25 | GET   | `/cases/:caseId/case-file-items/:itemId`                            | Worker |
| 26 | PATCH | `/cases/:caseId/case-file-items/:itemId`                            | Worker |
| 27 | PUT   | `/cases/:caseId/case-file-items/:itemId`                            | Worker |
| 28 | DELETE| `/cases/:caseId/case-file-items/:itemId`                            | Worker (with confirm) |
| 29 | POST  | `/cases/:caseId/case-file-items/:itemId/children`                   | Worker |
| 30 | DELETE| `/cases/:caseId/case-file-items/:itemId/parent`                     | Worker |
| 31 | POST  | `/cases/:caseId/case-file-items/:itemId/references`                 | Worker |
| 32 | DELETE| `/cases/:caseId/case-file-items/:itemId/references/:refType/:ref`   | Worker |
| 33 | GET   | `/cases/:caseId/sentry-states`                                      | Worker, Dev console |
| 34 | GET   | `/cases/:caseId/sentry-states/:sentryRef`                           | Dev console |
| 35 | POST  | `/tenants` (platform-admin)                                         | Tenant admin (PA) |
| 36 | GET   | `/tenants` (platform-admin)                                         | Tenant admin (PA) |
| 37 | GET   | `/tenants/:id` (platform-admin)                                     | Tenant admin (PA) |
| 38 | PATCH | `/tenants/:id` (platform-admin)                                     | Tenant admin (PA) |
| 39 | POST  | `/tenants/:id/deactivate` (platform-admin)                          | Tenant admin (PA) |
| 40 | POST  | `/tenants/:id/reactivate` (platform-admin)                          | Tenant admin (PA) |
| 41 | POST  | `/users` (tenant-admin)                                             | Tenant admin |
| 42 | GET   | `/users`                                                            | Tenant admin, Worker (assignee picker) |
| 43 | GET   | `/users/me`                                                         | All — drives avatar/profile chip |
| 44 | GET   | `/users/:id`                                                        | Tenant admin |
| 45 | PATCH | `/users/:id` (tenant-admin)                                         | Tenant admin |
| 46 | POST  | `/users/:id/deactivate` (tenant-admin)                              | Tenant admin |
| 47 | POST  | `/users/:id/reactivate` (tenant-admin)                              | Tenant admin |
| 48 | POST  | `/feel/evaluate`                                                    | Dev console FEEL tester |

---

## 3. Screen ↔ endpoint map

### Case worker
- **Cases list** (`/cases`) → 9. Filter by state Tag, sort by `updatedAt`.
- **Create case** (`/cases/new`) → 3 (load definitions), 8.
- **Case overview** (`/cases/[caseId]`) → 10. Summary List + PlanItemTree (18) + CaseFileItem table (24) + Sentry status (33). Action bar shows lifecycle buttons (12–16) appropriate to current state.
- **Plan item detail** (`/cases/[caseId]/plan-items/[id]`) → 19, 22. TransitionPanel buttons from `TRANSITION_TABLE` → 20.
- **Bulk transitions** (selection mode on tree) → 21.
- **Case-file editor** (`/cases/[caseId]/case-file/[itemId]`) → 25, 26, 27, 29, 30, 31, 32; delete via 28 with GDS warning.
- **Audit timeline** (`/cases/[caseId]/audit`) → 11. Grouped by date, filter by `eventType`.

### Case admin
- **Definitions list** (`/definitions`) → 3.
- **Upload definition** (`/definitions/new`) → 2 (optional `versionOf` from select). File input accepts `.json`, Zod-validated against `CreateCaseDefinitionSchema`.
- **Definition detail** (`/definitions/[id]`) → 4. Renders metadata + JSON preview + derived plan-item tree.
- **Versions for a name** (`/definitions/by-name/[name]`) → 5.
- **Pinned instances** (`/definitions/[id]/instances`) → 6. Required precheck before deprecate.
- **Deprecate flow** (modal) → 7. GDS warning, `force` checkbox surfaced only when 6 returns active instances.

### Tenant admin
- **My tenant** (`/tenant`) → 37 (own id from JWT).
- **Edit tenant** (`/tenant/edit`) → 38.
- **Tenant users** (`/tenant/users`) → 42.
- **Invite user** (`/tenant/users/new`) → 41.
- **Edit user** (`/tenant/users/[id]/edit`) → 45.
- **Deactivate user** (action) → 46. Reactivate (47).
- **Platform-admin only**: **Tenants list** (`/platform/tenants`) → 36; **Create tenant** → 35; **Deactivate / reactivate** → 39 / 40.

### Developer console
- **API explorer** (`/dev/api-explorer`) — dropdown over endpoints, Zod-driven form for params/body, response viewer, copy-as-curl.
- **FEEL tester** (`/dev/feel`) → 48. No client-side eval.
- **Sentry inspector** (`/dev/cases/[caseId]/sentries`) → 33, 34.
- **Health** (`/dev/health`) → 1.

---

## 4. Milestones

| M | Outcome | Endpoints touched |
| - | ------- | ----------------- |
| **M0 — Foundations** (1 wk) | Next.js scaffold, govuk-frontend wired, **auth stub** (cookie JWT, dev sign-in), `engineFetch`, error mapping, axe in CI. | 1, 43 |
| **M1 — Worker read paths** (1 wk) | Cases list, overview, plan-item detail, audit, sentry view — read-only. | 9, 10, 11, 18, 19, 22, 33 |
| **M2 — Worker write paths** (1.5 wk) | Create case, single + batch transitions, case-file CRUD + children + references, case-level lifecycle bar. | 2, 3, 8, 12–17, 20, 21, 23–32 |
| **M3 — Case admin + versioning** (1 wk) | Definitions list/upload/detail, versions view, pinned instances, deprecate flow. | 2, 3, 4, 5, 6, 7 |
| **M4 — Tenant + user admin** (1 wk) | Tenant view/edit, user CRUD, deactivation flows, platform-admin views. | 35–47 |
| **M5 — Dev console + polish** (1 wk) | API explorer, FEEL tester, sentry inspector, health, a11y/perf pass. | 1, 33, 34, 48 |

Nominal total: ~6.5 weeks for one engineer; M3/M4 parallelisable.

---

## 5. Acceptance criteria (cross-milestone)

- WCAG 2.2 AA: zero axe-core violations on every page.
- Every engine error code in [`ARCHITECTURE.md`](./ARCHITECTURE.md) §7 has a tested UI representation.
- E2E happy path: sign in → create case → start human task → complete it → see COMPLETED state + audit entry → close case.
- Multi-tenant test: worker authenticated to tenant A cannot list, fetch, or transition any resource of tenant B (engine returns 404; UI shows "Not found").
- Versioning test: deprecating a definition with active instances requires explicit `force=true` confirm; UI surfaces affected instance count from endpoint 6 before submit.
- Lighthouse performance ≥ 90 on cases list and overview (server-rendered).

---

## 6. Open questions (post-gap-closure)

1. **Atomic batch default** — spec defaults to `atomic: true`; UI will respect but expose a checkbox in worker bulk-mode. Confirm wording.
2. **Platform-admin claim shape** — spec says JWTs need a `platform-admin` role; identity provider integration TBD. Stub will inject this for `platform@example.com` in dev.
3. **HumanTask assignee picker** — engine has `/users` but no assignee field on `PlanItem` API yet. May need extension or interim local cache. Flagged for M2.
4. **FEEL timeout error code** — `408 FEEL_TIMEOUT` per spec; confirm engine final code before M5.

Track all decisions in `MEMORY.md`.
