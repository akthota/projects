# Headless Multi-Tenant CMMN 1.1 Engine

A transactional, headless case-management engine implementing the OMG CMMN 1.1 specification. Pure REST/JSON over Express + Prisma + PostgreSQL, with shared-database multi-tenant isolation enforced at the query layer.

See [`CLAUDE.md`](./CLAUDE.md) for full architecture guidelines, [`system_architecture_overview.md`](./system_architecture_overview.md) for design notes, and [`MEMORY.md`](./MEMORY.md) for the running change log.

## Stack

- **Runtime:** Node.js 20+ / TypeScript 5
- **API:** Express 4 (headless REST, JSON)
- **Persistence:** Prisma 5 + PostgreSQL 14+ (shared DB, `tenantId` discriminator on every table)
- **Expressions:** FEEL-style via `jsep` parser + a custom allow-listed AST walker (see Security below)
- **Validation:** Zod
- **Tests:** Jest + ts-jest

## Project Structure

```
src/
├── index.ts                  Express bootstrap, dependency wiring
├── context/                  AsyncLocalStorage-based tenant scope (tenantId, userId, roles)
├── exceptions/               CMMNException hierarchy (15 typed errors)
├── middleware/               tenantMiddleware, platformAdminMiddleware, errorHandler
├── prisma/                   prismaClient (extended, auto tenant filter) + baseClient (un-extended)
├── types/                    Zod schemas, TRANSITION_TABLE, CASE_INSTANCE_TRANSITION_TABLE, TERMINAL_STATES
├── core/                     PlanItemEngine, CaseFileItemEngine, SentryEvaluator, CaseInstanceEngine
├── controllers/              REST routers — case lifecycle, definition versioning, tenants, users, feel
└── __tests__/
    ├── engine.test.ts        Unit tests — Prisma mocked, no HTTP
    └── integration.test.ts   supertest-based — controllers + middleware + errorHandler

prisma/
└── schema.prisma             8 models, 4 enums (Tenant + User are tenant-identity layer; rest are CMMN, all tenant-scoped)
```

## Prerequisites

- Node.js 20+
- PostgreSQL 14+ (only needed for migrations and runtime; tests run without it)
- Windows PowerShell 5.1+ or PowerShell 7+ (instructions below assume PowerShell)

The `npm`, `npx`, `node`, and `tsc` commands themselves are identical across shells; only environment-variable syntax, file creation, and HTTP-call helpers differ.

## One-Time Setup (PowerShell)

```powershell
cd C:\Users\Aruna\projects\case_management_headless_v1
npm install
npm approve-scripts @prisma/client @prisma/engines
npm rebuild @prisma/client @prisma/engines
npm run prisma:generate
```

Create a `.env` file at the project root (UTF-8, no BOM):

```powershell
@"
DATABASE_URL=postgresql://USER:PASS@localhost:5432/cmmn_dev
PORT=3000
NODE_ENV=development
"@ | Out-File -FilePath .env -Encoding utf8 -NoNewline
```

Or open `.env` in an editor and paste the three lines manually — Prisma's `dotenv` loader will pick it up.

Verify install:

```powershell
node --version            # v20.x or higher
npm --version
npx prisma --version
```

## Tests (PowerShell)

Two suites, both run by `npm test`. Neither needs a database — Prisma and engines are mocked.

```powershell
npm test                  # run all tests
npm run test:watch        # iterative
```

Run a single file or pattern:

```powershell
npx jest src/__tests__/engine.test.ts
npx jest src/__tests__/integration.test.ts
npx jest -t "Validation Matrix"
```

**`engine.test.ts`** — unit tests, Prisma mocked. Covers the CMMN transition tables (`TRANSITION_TABLE`, `CASE_INSTANCE_TRANSITION_TABLE`), `PlanItemEngine`, `CaseInstanceEngine` (cascade semantics, precondition checks, optimistic concurrency), `SentryEvaluator`, the exception hierarchy, `TenantContext.getRoles()` propagation, and the four CLAUDE.md §7 validation-matrix scenarios:

1. Strict multi-tenant partitioning
2. Multi-part sentry AND semantics
3. Stage auto-complete cascade
4. Transactional audit-log integrity on `ExitCriterion` firing

**`integration.test.ts`** — HTTP-layer tests via `supertest`. Builds small Express apps inline using the real controllers + middleware + errorHandler with mocked engines. Covers:

- Case-lifecycle routes — all 5 verbs, error mapping, JWT Bearer auth
- Tenants — `platform-admin` gate, Zod validation, deactivate flow
- Users — `tenant-admin` gate on mutations, cross-tenant 404 isolation, `/users/me`

## Type Check (PowerShell)

```powershell
npx tsc --noEmit -p tsconfig.json
```

## Build (PowerShell)

```powershell
npm run build             # tsc → .\dist
```

Clean build output:

```powershell
Remove-Item -Recurse -Force .\dist
npm run build
```

## Database Migrations (PowerShell)

Requires a running Postgres reachable at `DATABASE_URL`.

```powershell
npm run prisma:migrate    # prisma migrate dev
```

To override `DATABASE_URL` for one command without touching `.env`:

```powershell
$env:DATABASE_URL = "postgresql://USER:PASS@localhost:5432/cmmn_dev"
npm run prisma:migrate
```

`$env:VAR` assignments persist only for the current PowerShell session.

> ⚠ Per `CLAUDE.md` "Hard stops", running migrations on any database requires explicit in-session confirmation. Don't wire this into automation without a gate.

## Run (PowerShell)

```powershell
npm run dev               # ts-node src\index.ts → http://localhost:3000
# or, after build:
node .\dist\index.js
```

To set `PORT` for a single run:

```powershell
$env:PORT = "4000"; npm run dev
```

Health check (no auth):

```powershell
curl.exe http://localhost:3000/health
# → {"status":"ok"}
```

> Note: PowerShell aliases `curl` to `Invoke-WebRequest`, whose flag syntax differs from real `curl`. Use `curl.exe` (which ships with Windows 10/11) to keep the bash-style flags working, or use `Invoke-RestMethod` natively (see below).

## API

Every request other than `/health` and `/tenants` must carry tenant + user identity, supplied either as headers or via a Bearer JWT containing `tenantId`, `sub`/`userId`, and `roles: string[]` claims. Service-to-service callers may also pass `X-Roles: role1,role2`.

Two role gates exist:

- **`platform-admin`** — required for all `/tenants` routes (cross-tenant; bypasses `X-Tenant-ID`).
- **`tenant-admin`** — required for mutating `/users` routes (`POST`, `PATCH`, deactivate, reactivate).

PowerShell with `curl.exe`:

```powershell
curl.exe -H "X-Tenant-ID: tenant_a" -H "X-User-ID: alice" `
         http://localhost:3000/case-definitions
```

PowerShell-native using `Invoke-RestMethod`:

```powershell
$headers = @{ "X-Tenant-ID" = "tenant_a"; "X-User-ID" = "alice" }
Invoke-RestMethod -Uri http://localhost:3000/case-definitions -Headers $headers
```

POST with a JSON body:

```powershell
$body = @{ name = "Loan Approval"; targetNamespace = "https://example.com/cmmn" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:3000/case-definitions `
                  -Headers $headers -ContentType "application/json" -Body $body
```

Routes:

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | none | Liveness probe |
| POST / GET | `/tenants` | platform-admin | Create / list tenants |
| GET / PATCH | `/tenants/:id` | platform-admin | Fetch (with counts) / update tenant |
| POST | `/tenants/:id/deactivate` | platform-admin | Soft-disable tenant |
| POST | `/tenants/:id/reactivate` | platform-admin | Re-enable tenant |
| POST / GET | `/users` | tenant + (POST: tenant-admin) | Create / list users in tenant |
| GET | `/users/me` | tenant | Current user resolved from JWT `sub` |
| GET / PATCH | `/users/:id` | tenant + (PATCH: tenant-admin) | Fetch / update user |
| POST | `/users/:id/deactivate` | tenant-admin | Soft-disable user |
| POST | `/users/:id/reactivate` | tenant-admin | Re-enable user |
| POST / GET | `/case-definitions` | tenant | Register / list definitions (POST accepts optional `versionOf` to fork) |
| GET | `/case-definitions/:id` | tenant | Fetch one definition |
| GET | `/case-definitions/:name/versions` | tenant | List all versions in a lineage + instance counts |
| GET | `/case-definitions/:id/instances` | tenant | List `CaseInstance` rows pinned to this exact version |
| POST | `/case-definitions/:id/deprecate` | tenant | Soft-deprecate (rejects when active instances exist unless `{force:true}`) |
| POST | `/feel/evaluate` | tenant | Evaluate a FEEL expression against a context (same path as sentry IfPart) |
| POST / GET | `/cases` | tenant | Create / list case instances |
| GET | `/cases/:caseId` | tenant | Get instance with plan items + case-file items |
| GET | `/cases/:caseId/audit` | tenant | Audit trail |
| POST | `/cases/:caseId/complete` | tenant | Complete case (precondition: no required items open) |
| POST | `/cases/:caseId/suspend` | tenant | Suspend case + cascade ACTIVE plan items |
| POST | `/cases/:caseId/resume` | tenant | Resume case + restore items where `suspendedByCase=true` |
| POST | `/cases/:caseId/terminate` | tenant | Terminate case + cascade non-terminal plan items |
| POST | `/cases/:caseId/close` | tenant | Close case (from COMPLETED or TERMINATED) |
| POST / GET | `/cases/:caseId/plan-items` | tenant | Create / list plan items |
| GET | `/cases/:caseId/plan-items/:planItemId` | tenant | Get one |
| POST | `/cases/:caseId/plan-items/:planItemId/transition` | tenant | Fire lifecycle event |
| POST | `/cases/:caseId/plan-items/transition-batch` | tenant | Apply up to 100 transitions atomically (single tx + cascade) |
| GET | `/cases/:caseId/plan-items/:planItemId/audit` | tenant | Per-item audit log |
| Full CRUD | `/cases/:caseId/case-file-items` | tenant | Variables / documents (+ children + references) |
| GET | `/cases/:caseId/sentry-states` | tenant | Inspect runtime sentry satisfaction |

A complete spec for in-flight / deferred endpoints (batch transitions, case-instance lifecycle, definition versioning, `/feel/evaluate`) lives in [`docs/ENDPOINT_SPEC.md`](./docs/ENDPOINT_SPEC.md).

## Error Responses

All errors come back as:

```json
{
  "error": "InvalidLifecycleTransitionException",
  "code": "INVALID_LIFECYCLE_TRANSITION",
  "message": "PlanItem 'p1': event 'start' is not a valid transition from state 'COMPLETED'.",
  "context": { "...": "..." }
}
```

`context` is included in `NODE_ENV=development`. HTTP status codes follow the `CMMNException` hierarchy (400 / 401 / 403 / 404 / 409 / 422 / 500).

Notable codes:

- `FORBIDDEN` (403) — authenticated but missing a required role (`platform-admin` for `/tenants`, `tenant-admin` for `/users` mutations).
- `INVALID_LIFECYCLE_TRANSITION` (409) — illegal plan-item state machine event.
- `INVALID_CASE_LIFECYCLE_TRANSITION` (409) — illegal case-instance event (e.g. `suspend` on a `CLOSED` case).
- `CASE_HAS_ACTIVE_REQUIRED_ITEMS` (409) — returned by `POST /cases/:caseId/complete` when required plan items are still non-terminal. Context (`openRequiredItems`) lists the blockers.
- `DEFINITION_NAME_EXISTS` (409) — `POST /case-definitions` without `versionOf` collided with an existing name; supply `versionOf` to fork or pick a different name. Context lists existing lineage rows.
- `DEFINITION_DEPRECATED` (409) — `POST /cases` targeted a definition marked deprecated. Existing instances continue running; only new creation is blocked.
- `DEFINITION_HAS_ACTIVE_INSTANCES` (409) — `POST /case-definitions/:id/deprecate` blocked by non-terminal pinned instances. Pass `{force:true}` to override.
- `SENTRY_EVALUATION_FAILED` (422) — surfaced by `POST /feel/evaluate` on parse errors, disallowed AST nodes (function calls, member access), or runtime errors.

## Security

**IfPart expression evaluator.** Sentry `IfPart` conditions come from tenant-controlled `CaseDefinition.jsonDefinition`, so the evaluator runs untrusted input. The engine uses `jsep` (parse-only, ~3 KB) plus a custom AST walker in `SentryEvaluator.evalNode()` with explicit allow-lists:

- **Allowed node types:** `Literal`, `Identifier`, `UnaryExpression`, `BinaryExpression`, `LogicalExpression`.
- **Allowed binary operators:** `==`, `!=`, `===`, `!==`, `<`, `>`, `<=`, `>=`, `+`, `-`, `*`, `/`, `%`, `&&`, `||`, `and`, `or`.
- **Allowed unary operators:** `!`, `-`, `+`, `not`.
- **Rejected by construction:** `CallExpression` (no function calls), `MemberExpression` (no `__proto__` chains), `ArrayExpression`, `ThisExpression`, `Compound`, `ConditionalExpression`.
- **Identifier lookup uses `Object.prototype.hasOwnProperty.call(vars, name)`** so missing identifiers return `undefined` rather than falling through to `Object.prototype` methods like `toString`.

This replaces `expr-eval`, which had two unpatched advisories (`GHSA-8gw3-rxh4-v6jx` prototype pollution; `GHSA-jc85-fpwf-qm7x` arbitrary function calls). See `MEMORY.md` Session 6 for the full decision record.

**Verify after install:**

```powershell
npm audit             # expect: 0 vulnerabilities
npm test              # includes 6 security-boundary tests
```

## Notes

- `tenantMiddleware.ts` currently ships with a stub base64 JWT decoder. Replace with `jsonwebtoken.verify()` for production.
- Sentry cascade depth is capped at 20 to prevent infinite loops on circular definitions.
- `MEMORY.md` is the authoritative change log; consult it before starting a new session.
