# Claude Code Project Context: Headless Multi-Tenant CMMN Engine

## Tech Stack

* **Runtime**: Node.js (TypeScript)
* **API Layer**: Express.js (Headless REST API, purely transactional, returns JSON)
* **Persistence**: Prisma ORM with PostgreSQL (Shared Database, Tenant-ID Discriminator Column strategy)
* **Expression Language**: FEEL (Friendly Enough Expression Language) implementation for rule evaluation

---

## Architecture Guidelines
        
### 1. Multi-Tenancy Strategy

* **Data Isolation**: Every tenant-scoped database table/schema entity **must** contain a `tenantId: String` column. The `Tenant` model itself is the one exception (it identifies tenants and has no `tenantId`).
* **Query Isolation**: Tenant-scoped engine code uses the extended Prisma client (`src/prisma/prismaClient.ts`), which auto-injects `WHERE tenantId = ...` via a `$extends` Client Extension. Application-level explicit `tenantId` filters remain in queries as defence-in-depth.
* **Cross-tenant ops**: Platform-admin work (Tenant CRUD, future maintenance jobs) MUST use `baseClient` from `src/prisma/baseClient.ts` — a plain `PrismaClient` with no extension. The extended client breaks against the `Tenant` model because it injects a `tenantId` filter into a table that has no such column.
* **Security Guardrail**: Do not store context-sensitive data or cross-tenant evaluation states in global application memory space. State evaluation must fetch records directly scoped to the client tenant context.

### 1a. Identity & Authorization

* **Identity headers**: `X-Tenant-ID` + `X-User-ID` (service-to-service) or `Authorization: Bearer <JWT>` (end-user). JWT claims read: `tenantId` (or `sub`), `userId` (or `sub`), and `roles: string[]`. Service-to-service calls may also pass `X-Roles: role1,role2`.
* **TenantContext**: `runWith(tenantId, fn, userId, roles)` establishes the AsyncLocalStorage scope. `getRoles()` returns the active roles or `[]`.
* **Role gates**:
  * `platform-admin` — required for `/tenants` routes. Enforced by `platformAdminMiddleware`, which establishes a synthetic `__platform__` scope so handlers can use `baseClient` outside any single tenant.
  * `tenant-admin` — required for mutating `/users` routes. Enforced inline in `userController` via `requireTenantAdmin()` → `ForbiddenException` (403).
* **JWT roles claim shape**: assumed top-level `roles: string[]`. If the IDP uses Keycloak's `realm_access.roles`, an Auth0 namespaced claim, or similar, only `extractRolesFromPayload` in `tenantMiddleware.ts` should change.
* **User records**: the engine stores `User` rows keyed by `(tenantId, externalId)` for HumanTask assignment and audit attribution. No passwords — authentication stays in the IDP. Users are soft-disabled via `active=false`; no hard deletes (would break audit attribution).

### 2. Core Domain Data Model (Mapping CMMN 1.1 JSON Schema)

Your data layer must represent and ingest definitions compliant with the provided C:\Users\Aruna\projects\cmmn-json-model-1-1\cmmn-1-1-model.json JSON schema. The core persistent engine data models map to the schema components as follows:

```
[Tenant] ──> [User]                       (identity layer; not part of CMMN)
   │
   └──> [Case Definition] ──> [CaseInstance]
                                 │
                                 ├──> [CaseFile] ──> [CaseFileItem] (Variables / Documents)
                                 │
                                 └──> [PlanItem] (Lifecycle state tracker)
                                         │
                                         └──> [Sentry] (DYNAMIC EVALUATION: OnParts + IfParts)

```

* **Tenant**: top-level isolation unit. Fields: `id`, `slug` (unique), `name`, `settings` (Json?), `active`, timestamps. Managed via platform-admin `/tenants` routes. No hard delete — deactivate only.
* **CaseDefinition versioning**: definitions are immutable. To edit, POST a new row with `versionOf` pointing at any row in the existing lineage; the engine resolves the lineage root and assigns the next version number within `(tenantId, name)`. `deprecated=true` blocks new instance creation but does not affect already-pinned `CaseInstance` rows.
* **User**: tenant-scoped identity record (not auth). Fields: `id`, `tenantId`, `externalId` (IDP `sub`), `email`, `displayName`, `roles: String[]`, `active`, timestamps. Unique on `(tenantId, externalId)` and `(tenantId, email)`. Used for HumanTask assignee references and audit attribution.
* **CaseInstance (The Root)**: Represents the runtime container of a modeled `Case`. Tracks global operational states: `ACTIVE`, `COMPLETED`, `TERMINATED`, `SUSPENDED`, `CLOSED`.
* **CaseFile & CaseFileItem**: A structured data store local to each case instance. Tracks internal engine variables, payloads, or attachments. Properties feature specific `multiplicity` structures (e.g., `ZeroOrOne`, `ExactlyOne`).
* **PlanItem**: Concrete instances of execution constructs extracted from the definition schema definitions:
* `Stage`: Container units grouping nested items; handles `autoComplete` routines.
* `Task`: Concrete work units differentiated by specialized properties (`HumanTask`, `CaseTask`, `ProcessTask`, `DecisionTask`).
* `Milestone`: Target milestones that feature zero procedural sub-behaviors and switch states strictly when entry conditions clear.
* `EventListener`: Reactive boundaries (`TimerEventListener`, `UserEventListener`).




---

## State Machine & Sentry Evaluation Specifications

### 1. PlanItem Lifecycle Transition Rules

To guarantee asynchronous safety and database transactional stability, state changes must rigorously obey standard CMMN 1.1 progression rules. Invalid state jumps must throw explicit verification exceptions before matching queries touch the state pipeline.

| Initial State | Allowed Transition Event | Target State |
| --- | --- | --- |
| **-** | `create` | `AVAILABLE` |
| `AVAILABLE` | `enable` | `ENABLED` |
| `AVAILABLE` | `start` / `manualStart` | `ACTIVE` |
| `ENABLED` | `start` | `ACTIVE` |
| `ENABLED` | `disable` | `DISABLED` |
| `DISABLED` | `reenable` | `ENABLED` |
| `ACTIVE` | `complete` | `COMPLETED` |
| `ACTIVE` | `fault` | `FAILED` |
| `ACTIVE` / `ENABLED` / `AVAILABLE` | `terminate` / `exit` | `TERMINATED` |
| `ACTIVE` | `suspend` | `SUSPENDED` |
| `SUSPENDED` | `resume` | `ACTIVE` |

**Bulk transitions** (`POST /cases/:caseId/plan-items/transition-batch`): up to 100 transitions applied in a single Prisma `$transaction`, processed sequentially so later items see cascade side effects from earlier ones. If an item is already in a valid target state for its requested event (e.g. a prior cascade moved it), the engine skips it as **idempotent** rather than rejecting. Any non-idempotent invalid transition aborts the whole batch (Prisma rolls back). Per-item `payload` is recorded in the audit row's `payload.batchPayload`; batch rows are tagged with `payload.batch = true`.

### 1a. CaseInstance Lifecycle Transition Rules

CaseInstance-level transitions are operator-initiated (via `POST /cases/:caseId/{...}`) and distinct from PlanItem transitions above. The `CaseInstanceEngine` enforces the table below; illegal (state, event) pairs raise `InvalidCaseLifecycleTransitionException` (409).

| Initial State | Allowed Transition Event | Target State |
| --- | --- | --- |
| `ACTIVE` | `complete` | `COMPLETED` |
| `ACTIVE` | `suspend` | `SUSPENDED` |
| `ACTIVE` | `terminate` | `TERMINATED` |
| `SUSPENDED` | `resume` | `ACTIVE` |
| `SUSPENDED` | `terminate` | `TERMINATED` |
| `COMPLETED` | `close` | `CLOSED` |
| `TERMINATED` | `close` | `CLOSED` |

Cascade semantics (all within a single Prisma transaction):

* `suspend` — every `ACTIVE` PlanItem is moved to `SUSPENDED` and its `suspendedByCase` flag set `true`.
* `resume` — only PlanItems with `suspendedByCase=true` are returned to `ACTIVE` and the flag cleared. Items suspended independently of the case (`suspendedByCase=false`) stay suspended.
* `terminate` — every non-terminal PlanItem is transitioned to `TERMINATED`. Sentry evaluation is intentionally skipped (the case is being demolished).
* `complete` — no cascade. Precondition: rejected with `CaseHasActiveRequiredItemsException` (409) if any PlanItem with `itemControl.required === true` (or `requiredRule.condition` evaluating true) is still non-terminal. Mirrors stage `autoComplete` semantics (CMMN 1.1 §8.4.4).
* `close` — no cascade.

Every case-level transition writes one `CASE_LIFECYCLE_TRANSITION` audit row plus one `SYSTEM_CASCADE` row per cascaded PlanItem (with `payload.source = 'CASE_LIFECYCLE'`).

### 2. Sentry Evaluation Engine

Sentries control conditional logic gates via `EntryCriteria` and `ExitCriteria`.

* **Trigger Mechanism (OnPart)**: Fires reactively when dependencies shift states.
* `PlanItemOnPart`: Listens to a peer element's `standardEvent` lifecycle transition (e.g., `complete`, `terminate`).
* `CaseFileItemOnPart`: Listens to data alterations (`create`, `update`, `delete`, `addChild`).


* **Guard Evaluation (IfPart)**: A secondary gate utilizing a `condition` expression block. Evaluated immediately after matching `OnPart` events fire, or polled during explicit case data state transitions.
* **Logical Execution Strategy**: A single Sentry fires **only** when **ALL** its explicit `onParts` have successfully resolved **AND** its `ifPart` expression resolves to `true` ($OnPart_1 \land OnPart_2 \dots \land IfPart$).
* **Criteria Gate Semantics**: `EntryCriteria` / `ExitCriteria` arrays use **OR** semantics. An element shifts execution state if *ANY* associated Sentry fires.

---

## Code Style Requirements

* **Clean, Low-Dependency Code**: Avoid bloated orchestration frame engines. Rely on lightweight typescript modules built directly over Express and Prisma Client instances.
* **Directory Structure Guidelines**:
* `/src/controllers`: Maps REST routes, extracts `tenantId` from authorization context (e.g., JWT header), and forwards payloads. Tenant-scoped controllers receive the extended `prisma` client; the `tenantController` receives `baseClient` (un-extended).
* `/src/engine`: Core engine business rules, conditional logic evaluators, and lifecycle transition state machinery.
* `/src/middlewares`: Global authentication layer (`tenantMiddleware` for tenant routes, `platformAdminMiddleware` for `/tenants`), transactional multi-tenant payload parsing, and error interception.
* `/src/prisma`: Two clients — `prismaClient.ts` exports the extended tenant-isolating `prisma`; `baseClient.ts` exports the plain `baseClient` for cross-tenant ops. Schema definitions and migration files also live here.


* **Asynchronous Concurrency Handlers**: Leverage atomic isolation locks via standard relational transactions (`prisma.$transaction`) to systematically guarantee state integrity during asynchronous webhook callbacks or parallel automated step resolutions.

---

### 6. Robust Exception Handling Architecture

Create structured domain exceptions extending a uniform base error class (`CMMNException`). Each failure state must output clear operational tracking metadata (e.g., entity context IDs, invalid cross-states, multi-tenant keys):

* `InvalidLifecycleTransitionException` (409): Thrown if a PlanItem operation breaks standard CMMN routing topologies.
* `InvalidCaseLifecycleTransitionException` (409): Thrown if a CaseInstance-level event (complete/suspend/resume/terminate/close) is applied from a state that does not permit it.
* `CaseHasActiveRequiredItemsException` (409): Thrown when `complete` is invoked on a case that still has required PlanItems in non-terminal states. Context includes the blocking items list.
* `DefinitionNameExistsException` (409): Thrown when `POST /case-definitions` collides with an existing name in the tenant without an explicit `versionOf`. Context lists existing lineage rows.
* `DefinitionDeprecatedException` (409): Thrown when `POST /cases` targets a `CaseDefinition` with `deprecated=true`.
* `DefinitionHasActiveInstancesException` (409): Thrown when `POST /case-definitions/:id/deprecate` is called without `force=true` and non-terminal `CaseInstance` rows are still pinned to the definition.
* `MultiplicityViolationException` (409): Thrown if structural alterations run into mismatched schema constraints.
* `SentryEvaluationException` (422): Captures execution parsing issues within guard criteria logic.
* `TenantContextMissingException` (401): Structural lock preventing unassigned database updates.
* `ForbiddenException` (403): Caller authenticated but lacks a role required by the route (e.g., `platform-admin`, `tenant-admin`).

Ensure the engine intercepts unexpected code bugs cleanly—automatically rolling back open database transaction states and returning standard error tracking responses.

---

### 7. Automated Test Suites (Validation Matrix)

Write a comprehensive test suite using Jest to validate isolation boundaries and operational rules. Include the following precise scenarios:

1. **Strict Context Multi-Tenant Partitioning:** Trigger a test pipeline inserting components under `Tenant_A`. Attempt to fetch or execute transactions targeting those elements using `Tenant_B` credentials. Assert that the engine returns a `404 Not Found` or throws a clear security boundary isolation error.
2. **Deterministic Multi-Part Sentry Verification:** Configure a plan element guarded by a Sentry requiring two `OnParts` (e.g., Task 1 `complete` **AND** Task 2 `complete`). Fire the completion transition for Task 1 alone and assert the target element remains un-triggered. Fire the completion transition for Task 2 and assert the target element moves automatically to the correct state within the transaction.
3. **Automated Stage Cascades:** Construct a nested `STAGE` model containing required task elements. Execute a completion transition on all nested child elements and assert that the parent stage automatically completes via cascading evaluation routines.
4. **Transactional Audit Logging Integrity:** Fire a complex state change (e.g., triggering an `ExitCriterion`). Verify that the transaction inserts the primary runtime modifications and automatically creates matching entries in the `CaseAuditLog` tracking table, correctly recording the `oldState`, `newState`, and matching `triggeredBy` metadata context.

### Test layout

* `src/__tests__/engine.test.ts` — Jest unit tests with mocked Prisma. Covers `TRANSITION_TABLE`, `CASE_INSTANCE_TRANSITION_TABLE`, `PlanItemEngine`, `CaseInstanceEngine` (cascade semantics, precondition checks, optimistic concurrency), `SentryEvaluator`, every exception class, and `TenantContext.getRoles()` propagation.
* `src/__tests__/integration.test.ts` — Jest + `supertest` HTTP-layer tests. Builds small Express apps inline using the real controllers + middleware + errorHandler with mocked engines and Prisma. Covers case-lifecycle routes, tenant CRUD with the `platform-admin` gate, user CRUD with the `tenant-admin` gate, JWT Bearer auth path, and cross-tenant 404 isolation. Does NOT depend on `index.ts` or a real database.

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