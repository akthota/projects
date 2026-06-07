# Engine Endpoint Spec — UI Gap Resolution

**Status:** Draft for backend review
**Date:** 2026-06-07
**Scope:** New/changed REST endpoints requested by the UI team to close gaps surfaced during dev-console build.

All endpoints inherit existing conventions:
- Multi-tenant headers: `X-Tenant-ID`, `X-User-ID` (validated by `tenantMiddleware`).
- All writes execute inside `prisma.$transaction` with sentry cascade evaluation in-tx (Session 5 architecture).
- Errors use the `CMMNException` base class; responses include `{ code, message, context }`.
- `tenantId` is enforced server-side via the Prisma client extension — clients never send it in payloads.

---

## 1. Bulk Plan-Item Transitions

**Decision:** Add a batch endpoint. Atomic, single transaction, single sentry cascade pass at end of batch.

### `POST /cases/:caseId/plan-items/transition-batch`

**Request body:**
```json
{
  "transitions": [
    { "planItemId": "pi_01H...", "event": "complete", "payload": { "result": "approved" } },
    { "planItemId": "pi_02H...", "event": "terminate" }
  ],
  "atomic": true
}
```

**Behaviour:**
- `atomic: true` (default) — all transitions succeed or the whole batch rolls back.
- `atomic: false` — best-effort; response reports per-item success/failure.
- Sentry evaluation runs once at end of batch (not per transition) when `atomic: true`.
- `event` values restricted to the `PlanItemEventSchema` enum.

**Response 200:**
```json
{
  "results": [
    { "planItemId": "pi_01H...", "status": "ok", "newState": "COMPLETED" },
    { "planItemId": "pi_02H...", "status": "ok", "newState": "TERMINATED" }
  ],
  "cascade": { "sentryFiringsCount": 3, "transitionsTriggered": 4 }
}
```

**Errors:**
- `400 INVALID_BATCH_EVENT` — unknown event in any item.
- `409 INVALID_LIFECYCLE_TRANSITION` — any item violates the transition table (whole batch rolls back when atomic).
- `404 PLAN_ITEM_NOT_FOUND` — any planItemId not in tenant scope.

---

## 2. Case-Instance Lifecycle

**Decision:** Add explicit engine endpoints. The CaseInstance lifecycle is distinct from PlanItem lifecycle; the engine owns the transition rules.

### Routes

| Method | Path | Allowed from | Target state |
|---|---|---|---|
| `POST` | `/cases/:caseId/complete` | `ACTIVE` | `COMPLETED` |
| `POST` | `/cases/:caseId/suspend` | `ACTIVE` | `SUSPENDED` |
| `POST` | `/cases/:caseId/resume` | `SUSPENDED` | `ACTIVE` |
| `POST` | `/cases/:caseId/terminate` | `ACTIVE`, `SUSPENDED` | `TERMINATED` |
| `POST` | `/cases/:caseId/close` | `COMPLETED`, `TERMINATED`, `FAILED` | `CLOSED` |

**Cascade semantics:**
- `suspend` → all `ACTIVE` plan items transitioned to `SUSPENDED`.
- `resume` → all plan items previously suspended by the case-level suspend return to `ACTIVE`.
- `terminate` → all non-terminal plan items receive `terminate`.
- `complete` → rejected unless all required plan items are in a terminal state (mirrors stage `autoComplete` rule).

**Request body:** `{ "reason": "<optional operator note>" }`

**Response 200:** updated `CaseInstance` record with new `state`, `updatedAt`, and an `audit` entry summary.

**Errors:**
- `409 INVALID_CASE_LIFECYCLE_TRANSITION` — transition not allowed from current state.
- `409 CASE_HAS_ACTIVE_REQUIRED_ITEMS` — `complete` called with required items still open.

---

## 3. Case-Definition Versioning (Immutable)

**Decision:** No `PUT`. Definitions are immutable. New versions are explicit.

### Existing
- `POST /case-definitions` — create a new definition.
- `GET /case-definitions` — list.
- `GET /case-definitions/:id` — fetch by id.

### Additions

#### `POST /case-definitions` (extended)
Accepts optional `versionOf` to fork from an existing definition:
```json
{
  "name": "LoanApproval",
  "versionOf": "def_01H...",
  "jsonDefinition": { /* CMMN 1.1 JSON */ }
}
```
- Engine auto-increments `version` (1, 2, 3, …) within the `name + tenantId` scope.
- Running `CaseInstance` records remain pinned to their original `caseDefinitionId`.

#### `GET /case-definitions/:name/versions`
Lists all versions of a definition name in the tenant.
**Response:**
```json
{
  "name": "LoanApproval",
  "versions": [
    { "id": "def_01H...", "version": 1, "createdAt": "...", "instanceCount": 142 },
    { "id": "def_02H...", "version": 2, "createdAt": "...", "instanceCount": 0 }
  ]
}
```

#### `GET /case-definitions/:id/instances`
Lists `CaseInstance` records pinned to that exact version. Useful before deprecating.

**No `PUT`, no `DELETE`.** A definition may be soft-flagged `deprecated: true` via:

#### `POST /case-definitions/:id/deprecate`
- Sets `deprecated = true`. Existing instances continue; new instances rejected.
- Returns `409 DEFINITION_HAS_ACTIVE_INSTANCES` only if the caller passes `force: false` and active instances exist.

---

## 4. Tenants — Engine-side CRUD

**Decision (revised):** Engine exposes tenant CRUD. Required for self-service onboarding and the admin UI. The JWT still carries `tenantId`; these endpoints manage the tenant registry that JWTs resolve against.

### Authorization
All `/tenants` endpoints require a `platform-admin` role claim in the JWT (separate from per-tenant operator roles). The tenant-discriminator middleware is bypassed for this controller — operations are scoped by the admin's platform role, not by `X-Tenant-ID`.

### Routes

#### `POST /tenants`
```json
{
  "slug": "acme-corp",
  "displayName": "Acme Corporation",
  "settings": { "feelTimeoutMs": 500, "maxCascadeDepth": 20 }
}
```
**Response 201:** `{ id, slug, displayName, settings, createdAt }`
**Errors:** `409 TENANT_SLUG_EXISTS`.

#### `GET /tenants`
Platform-admin only. Paginated list. Query: `?active=true&q=acme`.

#### `GET /tenants/:id`
Returns tenant record + counts (`instanceCount`, `userCount`, `definitionCount`).

#### `PATCH /tenants/:id`
Partial update of `displayName`, `settings`, `active` flag. **`slug` and `id` are immutable.**

#### `POST /tenants/:id/deactivate`
Soft-disable. JWTs resolving to this tenant get `403 TENANT_DEACTIVATED`. No data deletion.

#### `POST /tenants/:id/reactivate`
Reverses deactivation.

**No hard `DELETE`.** Tenant deletion requires an out-of-band data-purge process (per CLAUDE.md "confirm before destructive").

---

## 5. Users — Engine-side CRUD

**Decision (revised):** Engine exposes user CRUD scoped to the tenant. The engine stores user records to support `assignee` fields on HumanTasks and audit attribution. Authentication itself remains the IDP's job — the engine never stores passwords.

### Authorization
- All routes require an active tenant context (`X-Tenant-ID`).
- Mutations require `tenant-admin` role; reads require any authenticated user in-tenant.

### Routes

#### `POST /users`
```json
{
  "externalId": "auth0|abc123",
  "email": "jane@acme.com",
  "displayName": "Jane Doe",
  "roles": ["tenant-admin", "case-operator"]
}
```
- `externalId` is the IDP subject claim. Used to resolve JWT `sub` → engine user.
- `email` indexed unique per tenant.
**Response 201:** user record.
**Errors:** `409 USER_EXTERNAL_ID_EXISTS`, `409 USER_EMAIL_EXISTS`.

#### `GET /users`
List users in the tenant. Query: `?role=case-operator&q=jane&active=true`.

#### `GET /users/:id`
Single user record + assignment counts (`activeTaskCount`).

#### `PATCH /users/:id`
Update `displayName`, `roles`, `active`. **`externalId` is immutable.**

#### `POST /users/:id/deactivate`
Soft-disable. Open `HumanTask` assignments are flagged for reassignment but not auto-reassigned (deliberate — requires operator review).

#### `POST /users/:id/reactivate`
Reverses deactivation.

#### `GET /users/me`
Convenience route — returns the user record resolved from the JWT's `sub` claim. Used by the UI for the avatar/profile chip.

**No hard `DELETE`.** Audit history references user records; deletion would break attribution.

---

## 6. FEEL Standalone Evaluation

**Decision:** Add `POST /feel/evaluate`. Single source of truth for the dev-console expression tester; no FEEL parser duplicated in the browser.

### `POST /feel/evaluate`
**Request body:**
```json
{
  "expression": "amount > 1000 and status == \"approved\"",
  "context": {
    "amount": 1500,
    "status": "approved"
  }
}
```

**Behaviour:**
- Routes through the same `SentryEvaluator.evaluateCondition()` path used in production — same `jsep` AST walker, same allow-list, same `hasOwnProperty` identifier guard (Session 6 security model).
- No persistence. No side effects. No sentry firing.
- Hard timeout: 500ms (or tenant `feelTimeoutMs` setting).

**Response 200:**
```json
{
  "result": true,
  "type": "boolean",
  "evaluationTimeMs": 2
}
```

**Errors:**
- `400 FEEL_PARSE_ERROR` — `{ code, message, position }`.
- `400 FEEL_DISALLOWED_NODE` — expression contains a rejected AST node type (e.g., `CallExpression`).
- `400 FEEL_RUNTIME_ERROR` — evaluation threw (e.g., type mismatch).
- `408 FEEL_TIMEOUT` — exceeded timeout budget.

**Authorization:** any authenticated user in-tenant. Rate-limited (suggested: 60 req/min per user) to prevent abuse of the dev console as a compute endpoint.

---

## Summary of New/Changed Routes

| # | Method | Path | New? |
|---|---|---|---|
| 1 | POST | `/cases/:caseId/plan-items/transition-batch` | New |
| 2 | POST | `/cases/:caseId/{complete,suspend,resume,terminate,close}` | New |
| 3 | POST | `/case-definitions` (accepts `versionOf`) | Extended |
| 3 | GET | `/case-definitions/:name/versions` | New |
| 3 | GET | `/case-definitions/:id/instances` | New |
| 3 | POST | `/case-definitions/:id/deprecate` | New |
| 4 | POST/GET/PATCH | `/tenants`, `/tenants/:id` | New |
| 4 | POST | `/tenants/:id/{deactivate,reactivate}` | New |
| 5 | POST/GET/PATCH | `/users`, `/users/:id` | New |
| 5 | POST | `/users/:id/{deactivate,reactivate}` | New |
| 5 | GET | `/users/me` | New |
| 6 | POST | `/feel/evaluate` | New |

## Schema Additions (Prisma)

- `Tenant` model: `id`, `slug` (unique), `displayName`, `settings` (Json), `active`, timestamps.
- `User` model: `id`, `tenantId`, `externalId`, `email`, `displayName`, `roles` (String[]), `active`, timestamps. Unique index on `(tenantId, externalId)` and `(tenantId, email)`.
- `CaseDefinition`: add `version` (Int), `versionOf` (String?, self-fk), `deprecated` (Boolean). Unique index on `(tenantId, name, version)`.
- `CaseInstance`: add `CLOSED` value to state enum.

## Open Questions for Backend

1. **Batch endpoint atomicity default** — confirm `atomic: true` as default.
2. **Platform-admin role** — does an admin claim already exist in JWTs, or does the IDP integration need to add it?
3. **Case-level suspend cascade** — should the engine record which plan items were suspended by the case-level call, so `resume` only re-activates those (not items independently suspended)?
4. **User soft-delete behaviour** — on deactivate, flag-only (current proposal) or auto-unassign open HumanTasks?
