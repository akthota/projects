# MEMORY.md — Headless CMMN 1.1 Case Management Engine

## Session: 2026-06-01 — Initial project build

### What we worked on
Full project recreation from scratch based on CLAUDE.md spec and `cmmn-1-1-model.json`.

### What's completed

**Prisma schema (`prisma/schema.prisma`)** — Full CMMN 1.1 mapping:
- `CaseDefinition` — stores raw CMMN JSON blob; `key + version + tenantId` unique constraint
- `CaseInstance` — root container; states: ACTIVE, COMPLETED, TERMINATED, SUSPENDED
- `CaseFile` + `CaseFileItem` — structured data store with Multiplicity enum; UNDEFINED/AVAILABLE/DISCARDED states
- `PlanItem` — full type enum: HumanTask, CaseTask, ProcessTask, DecisionTask, Stage, Milestone, TimerEventListener, UserEventListener; full state machine: AVAILABLE/ENABLED/DISABLED/ACTIVE/COMPLETED/FAILED/TERMINATED/SUSPENDED
- `Sentry` — isEntryCriterion flag, FEEL ifPartCondition
- `OnPart` — PlanItemOnPart and CaseFileItemOnPart with StandardEvent enum
- `AuditLog` — immutable event log per case instance
- Every table has `tenantId` column and indexes

**Source files:**
- `src/types/cmmn.ts` — TypeScript types matching cmmn-1-1-model.json $defs
- `src/lib/prisma.ts` — Singleton Prisma client + tenantDb() helper (all queries tenant-scoped)
- `src/middleware/tenant.ts` — Extracts tenantId from X-Tenant-ID header (no DB lookup)
- `src/middleware/error.ts` — Global error handler with InvalidTransitionError, NotFoundError, ValidationError
- `src/engine/lifecycle.ts` — CMMN 1.1 PlanItem state machine; also CaseInstance transitions
- `src/engine/feel.ts` — Minimal FEEL evaluator (comparisons, AND/OR, dot-path context access)
- `src/engine/sentry.ts` — Sentry evaluation: notifyPlanItemTransition(), notifyCaseFileItemChange(); AND semantics for onParts; OR semantics for criteria arrays
- `src/routes/definitions.ts` — POST/GET case definition import
- `src/routes/cases.ts` — CRUD cases; POST instantiates PlanItems + Sentries from CMMN JSON; PATCH applies validated state transitions
- `src/routes/planItems.ts` — GET/POST event (validates + applies lifecycle transition; triggers sentry engine; auto-starts dependent items)
- `src/routes/caseFile.ts` — GET/PUT/DELETE case file items; notifies sentry engine on mutations
- `src/index.ts` — Express app wiring all routes + error middleware

### Decisions made
- **No Tenant model** — tenantId is an opaque string from the caller header. No DB lookup. Rationale: simpler, no separate tenant management needed; callers authenticate externally.
- **CaseFileItem IDs** — synthetic composite `${caseFileId}:${name}` for upsert. Simplest approach for named variables.
- **Sentry evaluation is async/post-transaction** — sentry notifications run after the primary state update commits. Rationale: avoids deadlocks; idempotent.
- **FEEL evaluator is minimal** — covers comparison, AND/OR, null checks, dot-paths. Full FEEL library can be swapped into `src/engine/feel.ts` evaluate() without touching callers.
- **Auto-start on EntryCriterion fire** — if a PlanItem is AVAILABLE, not manual-activation, and its entry sentry just fired, the engine auto-applies 'start'. Items requiring manualActivation stay in AVAILABLE.

### What was rejected
- Separate Tenant model — adds complexity without value for this API-first design
- JSONata for FEEL — non-standard; FEEL is the CMMN spec language

---

## Session: 2026-06-03 — Audit Log Layer Verification

### What we worked on
Verified all source files from session 1 exist and the audit log layer is fully implemented. Ran TypeScript compile check.

### What's completed
- All source files confirmed on disk (prisma.ts, tenantContext.ts, lifecycle.ts, feel.ts, sentry.ts, routes, index.ts)
- `AuditLog` model already in `prisma/schema.prisma` with full tenant isolation and indexes
- Audit log writes are already integrated into every state transition inside `prisma.$transaction`:
  - `POST /api/cases` → logs `CASE_STATE_CHANGE` (toState: ACTIVE) on creation
  - `PATCH /api/cases/:id/state` → logs `CASE_STATE_CHANGE` (fromState → toState)
  - `POST /api/cases/:caseId/plan-items/:id/event` → logs `PLAN_ITEM_TRANSITION` (fromState → toState); also logs sentry-triggered auto-starts with `triggeredBy: 'engine:sentry'`
  - `PUT /api/cases/:caseId/file/items/:name` → logs `CASE_FILE_ITEM_CHANGE`
- `GET /api/cases/:id/audit` endpoint returns full audit trail for a case
- TypeScript compiles with zero errors (`tsc --noEmit`)

### Architecture confirmed
```
[ State Transition Call ] ──> Validates & Updates PlanItemInstance
          │
          ├── (Same DB Transaction)
          ▼
[ Create Audit Log Entry ] ──> Captures Tenant, Case, Item, Old/New State, Timestamp
```

### What to pick up next session
1. **Run `npm install`** — jsonwebtoken added to dependencies
2. **Run `npx prisma migrate dev --name init`** — apply schema to DB (requires DATABASE_URL)
3. **TypeScript compile check** — run `npm run build` to catch any type errors
4. Add JWT-based tenant extraction to `src/middleware/tenant.ts` (currently header-only)
5. Add Stage autoComplete logic — check if all required children are COMPLETED; auto-complete the Stage
6. Add TimerEventListener support — timer expression evaluation and scheduled firing
7. Write integration tests

---

## Session: 2026-06-03 — Schema Redesign (Multi-Tenant CMMN 1.1 Spec v2)

### What we worked on
Full schema redesign per new spec. All source files updated to match.

### Schema changes (prisma/schema.prisma)
- **Added `Tenant` model** — id (UUID), name, createdAt; linked to CaseDefinition
- **`CaseDefinition`** — renamed `definitionJson` → `jsonDefinition`; added `expressionLanguage` (default FEEL), `exporter`, `exporterVersion`, `author`; IDs switched to `@default(uuid())`
- **`CaseInstance`** — now links to `CasePlanModelInstance` (new), `CaseRoleAssignment` (new join table), `CaseFileItemInstance[]` directly (no CaseFile intermediary)
- **Removed `CaseFile` model** — CaseFileItems now live directly on CaseInstance
- **`CaseFileItem` → `CaseFileItemInstance`** — renamed; `value` → `data`; expanded Multiplicity enum (added Unspecified, Unknown); self-referencing parent/children; added sourceRef, targetRef fields
- **`PlanItem` → `PlanItemInstance`** — renamed; `definitionId` → `elementId`; `type` enum → `PlanItemElementType` with SCREAMING_SNAKE_CASE values (HUMAN_TASK etc.); removed isRepeating/isRequired booleans; replaced with `itemControl` Json (RepetitionRule, RequiredRule, ManualActivationRule)
- **`Sentry` → `SentryInstance`** — renamed; `planItemId` → `planItemInstanceId` (nullable); added `sentryRef` string; renamed `isSatisfied` → `isFired`
- **`AuditLog`** — renamed `createdAt` → `occurredAt`; planItemId now references PlanItemInstance

### Source files changed
- `prisma/schema.prisma` — full rewrite
- `src/lib/prisma.ts` — all repo() methods updated to new model/field names
- `src/engine/sentry.ts` — uses `prisma.sentryInstance`, `isFired`, `planItemInstanceId`
- `src/routes/cases.ts` — creates `CasePlanModelInstance` on case creation; uses new field names
- `src/routes/planItems.ts` — uses `planItemInstance`, `itemControl`; PATCH `/control` replaces `/data`
- `src/routes/caseFile.ts` — removed CaseFile intermediary; items scoped directly to caseInstanceId
- `src/routes/definitions.ts` — `definitionJson` → `jsonDefinition`; maps new optional fields

### Decisions made
- **No CaseFile intermediary** — CaseFileItemInstance references caseInstanceId directly. Simpler queries, fewer joins.
- **PlanItemElementType SCREAMING_SNAKE_CASE** — matches spec exactly; avoids confusion with camelCase CMMN type strings in JSON
- **itemControl as Json** — stores all three rule types (RepetitionRule, RequiredRule, ManualActivationRule) in one column rather than flattening to booleans

### What to pick up next session
1. `npx prisma migrate dev --name schema-v2` — requires DATABASE_URL configured
2. `src/routes/definitions.ts` — add `author` field mapping from request body
3. Add `GET /api/cases/:id/roles` and `POST /api/cases/:id/roles` endpoints for CaseRoleAssignment
4. Stage autoComplete logic (unchanged from v1 backlog)
5. Integration tests

---

## Session: 2026-06-03 — Core Engine Scaffold (Prompt Section 1)

### What we worked on
Implemented the full project topology from the "Enterprise Multi-Tenant CMMN 1.1 Headless Core" consolidated prompt — Section 1 (Project Topology, Initialization & Tooling).

Note: The existing `src/` had source files from previous sessions (listed above) that are not visible in the shell sandbox mount but exist on disk per the Read tool. The new files below are additive and do NOT touch the existing routes/engine files.

### What's completed

**Config files updated:**
- `package.json` — added `expr-eval`, `jest`, `ts-jest`, `@types/jest`; added `test` / `test:watch` scripts; added Jest config block.
- `tsconfig.json` — bumped target to `ES2022`; added `emitDecoratorMetadata`, `experimentalDecorators`, explicit `strictNullChecks`.

**New source files created:**
- `src/exceptions/CMMNExceptions.ts` — custom error hierarchy with HTTP status codes.
- `src/context/TenantContext.ts` — `AsyncLocalStorage`-based per-request tenant context; `requireTenantId()` hard-guard.
- `src/middleware/tenantMiddleware.ts` — Express JWT middleware (HS256); wraps pipeline in `TenantContext.run()`.
- `src/types/cmmn.zod.ts` — Zod schemas for all runtime enums + canonical `PLAN_ITEM_TRANSITIONS` table.
- `src/core/SentryEvaluator.ts` — OnPart satisfaction + IfPart evaluation via `expr-eval` sandbox.
- `src/core/CaseFileItemEngine.ts` — CaseFileItem state machine with multiplicity guard + sentry dispatch.
- `src/core/PlanItemEngine.ts` — Full PlanItem lifecycle engine inside `prisma.$transaction`; sentry propagation; Stage autoComplete; audit log.
- `src/__tests__/engine.test.ts` — Jest unit tests (mocked Prisma): transition table, exceptions, TenantContext isolation, SentryEvaluator IfPart, PlanItemEngine transitions.

### Decisions made
- Used `expr-eval` (not full FEEL library) for IfPart expressions — lightweight, no `eval`, extendable with custom functions.
- `PLAN_ITEM_TRANSITIONS` is a static data structure in `cmmn.zod.ts` so tests import it directly without instantiating the engine.
- `TenantContextMissingError` is thrown inside `requireTenantId()` — guard is implicit, cannot be bypassed.
- Stage autoComplete reads `autoComplete` from `itemControl` JSON blob (matches Prisma schema).

### What to pick up next session
1. Run `npm install` to pull in `expr-eval`, `jest`, `ts-jest`, `@types/jest`.
2. Wire `tenantMiddleware` into `src/index.ts` (replace existing header-only tenant middleware).
3. Integrate `PlanItemEngine` + `CaseFileItemEngine` + `SentryEvaluator` into existing route handlers in `src/routes/`.
4. Run `npm test` to verify all unit tests pass.
5. `npx prisma migrate dev --name schema-v2` once DATABASE_URL is configured.
