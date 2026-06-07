The unified, optimized comprehensive instructions below can be copied and pasted directly into Claude to generate the codebase.

---

# 🤖 Consolidated Code Prompt: Enterprise Multi-Tenant CMMN 1.1 Headless Core

**Objective:** Create a complete, production-ready TypeScript project implementing a headless, multi-tenant Case Management Engine fully compliant with the **OMG CMMN 1.1 Specification** as modelled in json in C:\Users\Aruna\projects\cmmn-json-model-1-1\cmmn-1-1-model.json. The system must execute all runtime mutations, lifecycle state machines, criteria check evaluation loops, and historic tracking logs inside atomic database transactions under strict context isolation.

---

### 1. Project Topology, Initialization & Tooling

Generate a standard TypeScript workspace matching this exact structure:

```text
├── package.json
├── tsconfig.json
├── prisma/
│   └── schema.prisma
└── src/
    ├── context/
    │   └── TenantContext.ts        (tenantId + userId + roles[])
    ├── middleware/
    │   ├── tenantMiddleware.ts     (tenant-scoped routes)
    │   ├── platformAdminMiddleware.ts (cross-tenant /tenants routes)
    │   └── errorHandler.ts
    ├── prisma/
    │   ├── prismaClient.ts         (extended, auto-injects tenantId filter)
    │   └── baseClient.ts           (un-extended, for cross-tenant ops)
    ├── types/
    │   └── cmmn.zod.ts
    ├── core/
    │   ├── PlanItemEngine.ts
    │   ├── CaseFileItemEngine.ts
    │   ├── SentryEvaluator.ts
    │   └── CaseInstanceEngine.ts   (operator-initiated case-level lifecycle)
    ├── controllers/
    │   ├── tenantController.ts     (platform-admin, uses baseClient)
    │   ├── userController.ts       (tenant-scoped, tenant-admin for mutations)
    │   ├── caseDefinitionController.ts  (immutable + versioning: POST accepts versionOf;
    │   │                                  /:name/versions, /:id/instances, /:id/deprecate)
    │   ├── caseInstanceController.ts  (includes /:caseId/{complete,suspend,resume,terminate,close})
    │   ├── planItemController.ts
    │   ├── caseFileItemController.ts
    │   ├── sentryController.ts
    │   └── feelController.ts       (POST /feel/evaluate — dev-console FEEL tester)
    ├── exceptions/
    │   └── CMMNExceptions.ts       (includes ForbiddenException 403, case-lifecycle 409s)
    └── __tests__/
        ├── engine.test.ts          Unit tests, Prisma mocked
        └── integration.test.ts     supertest-based HTTP-layer tests

```

* **Production Configurations:** Configure `package.json` with dependencies: `express`, `@prisma/client`, `dotenv`, `zod`, and a lightweight FEEL expression library or safe standard interpreter sandbox (e.g., `expr-eval` or similar string expression validator).
* **Development Dependencies:** `typescript`, `prisma`, `@types/node`, `@types/express`, `jest`, `ts-jest`, `@types/jest`.
* **TypeScript Configuration (`tsconfig.json`):** Strict-mode compilation enabled, targeting `ES2022` or later, ensuring `strictNullChecks: true`, `emitDecoratorMetadata: true`, and `experimentalDecorators: true`.

---

### 2. Multi-Tenant CMMN 1.1 Prisma Schema Design

Generate a database schema (`schema.prisma`) targeting PostgreSQL Every persistent operational model **must** include a mandatory `tenantId: String` or UUID field alongside compound indexes (`tenantId`, `id`) to enforce strict row-level isolation.

#### Identity Layer (not CMMN — engine-side registry)

* **Tenant:** `id`, `slug` (unique), `name`, `settings` (Json?), `active` (Boolean), timestamps. Managed via platform-admin `/tenants` routes. Soft-deactivation only; no hard delete.
* **User:** `id`, `tenantId`, `externalId` (IDP `sub`), `email`, `displayName`, `roles` (String[]), `active`, timestamps. Unique on `(tenantId, externalId)` and `(tenantId, email)`. Used for HumanTask assignee references and audit attribution. Engine stores no passwords — authentication lives in the IDP.

#### Data Definition & Structural Layer

* **CaseDefinition:** `id` (UUID), `tenantId`, `name`, `version` (Int, default 1), `versionOf` (String?, FK to lineage root — null on v1), `deprecated` (Boolean, default false), `targetNamespace` (String URI), `expressionLanguage` (String, defaults to FEEL), `exporter`, `exporterVersion`, `jsonDefinition` (Json blob storing raw model templates matching CMMN 1.1 JSON specifications). Unique on `(tenantId, name, version)`. Immutable — to edit, POST a new row with `versionOf` set; the controller resolves the lineage root and assigns the next version. `deprecated=true` blocks new instance creation but does not affect pinned `CaseInstance` rows.

#### Runtime Engine State Layer

* **CaseInstance:** `id` (UUID), `tenantId`, `caseDefinitionId`, `state` (String Enum matching Case Lifecycle States: `ACTIVE`, `COMPLETED`, `TERMINATED`, `SUSPENDED`, `CLOSED`).
* **CaseFileItemInstance:** `id` (UUID), `tenantId`, `caseInstanceId`, `definitionRef` (String), `multiplicity` (Enum: `ZeroOrOne`, `ZeroOrMore`, `ExactlyOne`, `OneOrMore`, `Unspecified`, `Unknown`), `data` (Json payload content), `parentId` (UUID, nullable self-reference), `sourceRefs` (Json string array), `targetRefs` (Json string array).
* **PlanItemInstance:** * `id` (UUID), `tenantId`, `caseInstanceId`, `elementId` (matches definition ID), `name`, `parentId` (UUID, nullable back-reference to a parent `STAGE` execution block).
* `type` (Enum: `HUMAN_TASK`, `CASE_TASK`, `PROCESS_TASK`, `DECISION_TASK`, `STAGE`, `MILESTONE`, `TIMER_EVENT_LISTENER`, `USER_EVENT_LISTENER`).
* `state` (Enum matching `PlanItemTransition` definitions: `AVAILABLE`, `ENABLED`, `ACTIVE`, `COMPLETED`, `DISABLED`, `TERMINATED`, `SUSPENDED`, `FAILED`).
* `itemControl` (Json representing overrides for `RepetitionRule`, `RequiredRule`, `ManualActivationRule`).


* **SentryPartState:** Tracks partial firing states for multi-part sentries. `id` (UUID), `tenantId`, `caseInstanceId`, `sentryRef` (String), `partId` (String), `isSatisfied` (Boolean).

#### Compliance Audit Trail Model

* **CaseAuditLog:**
* `id` (UUID/BigInt), `tenantId`, `caseInstanceId`, `planItemInstanceId` (UUID, Nullable), `caseFileItemInstanceId` (UUID, Nullable).
* `eventType` (Enum: `PLAN_ITEM_TRANSITION`, `CASE_FILE_ITEM_MUTATION`, `SENTRY_FIRED`, `SYSTEM_CASCADE`).
* `action` (String - e.g., `start`, `complete`, `addChild`, `evaluate`).
* `oldState` (String, Nullable), `newState` (String).
* `payload` (Json structure tracking operational inputs, metrics delta, evaluated true conditions, or execution parameters).
* `triggeredBy` (String, tracking User ID or `SYSTEM_ENGINE`).
* `createdAt` (Timestamp).



---

### 3. Execution Context, Isolation Middleware & Authorization

Implement request isolation to guarantee that context metadata automatically flows down into database calls without passing parameters manually:

* **Context Store (`TenantContext`):** Use Node.js `AsyncLocalStorage` to store an execution wrapper containing `tenantId` (UUID), `userId` (String), and `roles` (String[]). Provide static helper accessors: `getTenantId()`, `getUserId()`, `getRoles()`, and `runWith(tenantId, fn, userId, roles)`.
* **Tenant Middleware (`tenantMiddleware`):** Validates inbound calls for headers `X-Tenant-ID` + `X-User-ID` (+ optional `X-Roles` comma-separated) OR an `Authorization: Bearer <JWT>` carrying `tenantId`/`sub`, `userId`/`sub`, and `roles: string[]` claims. If unassigned or invalid, returns `401`. On pass, encapsulates the downstream handler route inside `TenantContext.runWith()`.
* **Platform-Admin Middleware (`platformAdminMiddleware`):** Gates `/tenants` routes. Extracts identity (no tenant required) and rejects with `403 FORBIDDEN` unless the caller carries `platform-admin` in their roles. Establishes a synthetic `__platform__` scope so handlers can run with `TenantContext` available (read-only — writes against tenant-scoped tables would write the sentinel value and are forbidden by convention).
* **Inline Role Guards:** Tenant-scoped controllers that need a finer role gate (e.g., `tenant-admin` for `/users` mutations) call `TenantContext.getRoles()` directly and throw `ForbiddenException` if the required role is missing.
* **Prisma Context Extensions:** The extended Prisma client in `src/prisma/prismaClient.ts` uses Client Extensions (`client.$extends`) to capture query execution paths. Intercept all read operations (`findMany`, `findFirst`, etc.) and automatically inject an extraction filter:

$$\text{Query Filter} \implies \text{Table}.\mathtt{tenantId} \equiv \mathtt{TenantContext.getTenantId()}$$

* Inject a validation hook into all data adjustments ensuring write queries verify an active execution frame, throwing an explicit `TenantContextMissingException` if invoked outside an authenticated tracking thread.
* **Cross-tenant escape hatch (`baseClient`):** `src/prisma/baseClient.ts` exports a plain `PrismaClient` with no extension applied. Used exclusively by `tenantController` (because `Tenant` has no `tenantId` column the extension can filter on) and future cross-tenant maintenance jobs.

---

### 4. Spec-Compliant CMMN 1.1 State Machine Engines

Provide two cleanly structured runtime service implementations wrapping mutation boundaries inside isolated, atomic Prisma transactions (`tx` instances).

#### Core Engine 1: `PlanItemEngine`

Governs lifecycle paths across valid standard CMMN transitions:

* `create`: Instantiates elements. If the element contains no `entryCriteria`, move state to `AVAILABLE` or apply `ManualActivationRule` constraints.
* `enable`: Validates `AVAILABLE` state, shifts targeted plan elements to `ENABLED`.
* `start` / `manualStart`: Transitions items to `ACTIVE`. If the underlying definition has `isBlocking` set to true, pause automated structural evaluation routines until structural completion callbacks occur.
* `complete`: Validates `ACTIVE` elements, moving them to `COMPLETED`. If the element is a `STAGE`, evaluate `autoComplete` logic. If `autoComplete` is true, check if all required nested plan elements are in a terminal state (`COMPLETED`, `TERMINATED`, `DISABLED`, `FAILED`) to trigger automatic stage completion.
* `terminate` / `exit`: Forces targets from non-terminal states to `TERMINATED`. If a `STAGE` is terminated, recursively cascade the `terminate` state down to all non-terminal children.
* Implement support for secondary lifecycle loops: `suspend`, `resume`, `fault`, and `reactivate`.
* **Bulk transitions** (`transitionBatch`): up to 100 plan-item transitions in a single Prisma transaction. Sequential processing — each transition runs the full sentry cascade before the next starts. Idempotent skip when a cascade has already moved an item into a valid target state for the requested event. Atomic only in v1 (any non-idempotent failure rolls back the whole batch). Per-item `payload` flows into the audit row's `payload.batchPayload`; batch rows are tagged with `payload.batch = true`.

#### Core Engine 2: `CaseFileItemEngine`

Governs state shifts on the information model layer:

* Implement methods tracking spec data changes: `create`, `update`, `replace`, `delete`, `addChild`, `removeChild`, `addReference`, and `removeReference`.
* Ensure that any child data structural mutations evaluate multiplicity parameters (`ZeroOrOne`, `ZeroOrMore`, `ExactlyOne`, `OneOrMore`), throwing explicit formatting constraints on validation failures.

#### Core Engine 3: `CaseInstanceEngine`

Governs operator-initiated lifecycle transitions at the `CaseInstance` level (distinct from per-PlanItem transitions). Public API: `complete`, `suspend`, `resume`, `terminate`, `close` — each `(caseInstanceId, reason?)`. Allowed transitions are enforced via `CASE_INSTANCE_TRANSITION_TABLE`; illegal pairs throw `InvalidCaseLifecycleTransitionException` (409).

* All transitions atomic — single `prisma.$transaction` covers the CaseInstance update, the cascade to PlanItems, and the audit row inserts. Optimistic-concurrency re-read inside the tx; P2034 surfaces as `ConcurrentModificationException` (409).
* `suspend` cascade: every `ACTIVE` PlanItem → `SUSPENDED` with `suspendedByCase = true`.
* `resume` cascade: only PlanItems with `suspendedByCase = true` → `ACTIVE`, flag cleared. Items suspended independently of the case remain `SUSPENDED`.
* `terminate` cascade: every non-terminal PlanItem → `TERMINATED`. Sentry evaluation intentionally skipped (case is being torn down).
* `complete` precondition (no cascade): rejected with `CaseHasActiveRequiredItemsException` (409) if any PlanItem with `itemControl.required === true` (or `requiredRule.condition` evaluating true) is non-terminal. Mirrors stage `autoComplete` semantics (CMMN 1.1 §8.4.4).
* `close`: no cascade. Only allowed from `COMPLETED` or `TERMINATED`.
* Audit: one `CASE_LIFECYCLE_TRANSITION` row per transition, plus one `SYSTEM_CASCADE` row per cascaded PlanItem (`payload.source = 'CASE_LIFECYCLE'`).

---

### 5. Reactive Sentry Evaluation Engine & Automated Cascading

Sentries connect the lifecycle and data engines. Build an asynchronous evaluation pipeline executing immediately after *any* structural state transition or data modification inside the same open database transaction.

```
       [ Core Event Triggered ]
 (PlanItem transition / CaseFile mutation)
                  │
                  ▼
   ┌─────────────────────────────┐
   │ Evaluate Sentries Loop      │◀────────────────────────┐
   └──────────────┬──────────────┘                         │
                  │                                        │
                  ▼                                        │
   ┌─────────────────────────────┐                         │
   │ 1. Evaluate OnParts         │                         │
   │    - Matches standardEvent? │                         │
   │    - AND Semantics Met?     │                         │
   └──────────────┬──────────────┘                         │
                  │ (If true)                              │ (Recurse loop if
                  ▼                                        │ dependencies change)
   ┌─────────────────────────────┐                         │
   │ 2. Evaluate IfPart          │                         │
   │    - Parse condition string │                         │
   │    - Evaluates true?        │                         │
   └──────────────┬──────────────┘                         │
                  │ (If true)                              │
                  ▼                                        │
   ┌─────────────────────────────┐                         │
   │ 3. Execute Criterion        │                         │
   │    - Entry: ENABLED/ACTIVE  │                         │
   │    - Exit: TERMINATED       ├─────────────────────────┘
   └─────────────────────────────┘

```

* **Multi-Part "AND" Sentry Semantics:** A Sentry is satisfied if **ALL** its `onParts` have fired **AND** its `ifPart` expression guard returns true.
* For each `OnPart` (`PlanItemOnPart` or `CaseFileItemOnPart`), track incoming occurrences matching the model's structural configuration definitions. Persistence must update tracking items in `SentryPartState`.


* **IfPart Condition Engine:** Execute evaluation strings defined by condition logic blocks against current execution context data payloads.
* **Cascading Executions:** * If a Sentry satisfies an **EntryCriterion**, automatically move the target element to `ENABLED` (or `ACTIVE` if manual activation rules evaluate to false).
* If a Sentry satisfies an **ExitCriterion**, immediately force the target execution element to `TERMINATED`.
* If a transition updates dependent plan items, recursively execute the evaluation loop inside the transaction to resolve all cascading automated updates until the step sequence stabilizes.



---

### 6. Robust Exception Handling Architecture

Create structured domain exceptions extending a uniform base error class (`CMMNException`). Each failure state must output clear operational tracking metadata (e.g., entity context IDs, invalid cross-states, multi-tenant keys):

* `InvalidLifecycleTransitionException` (409): Thrown if a PlanItem operation breaks standard CMMN routing topologies.
* `InvalidCaseLifecycleTransitionException` (409): Thrown if a CaseInstance-level event (complete/suspend/resume/terminate/close) is applied from a state that does not permit it.
* `CaseHasActiveRequiredItemsException` (409): Thrown when `complete` is invoked on a case whose required PlanItems are still non-terminal. Context lists the blocking items.
* `DefinitionNameExistsException` (409): Thrown when `POST /case-definitions` collides with an existing name in the tenant without an explicit `versionOf`.
* `DefinitionDeprecatedException` (409): Thrown when `POST /cases` targets a `CaseDefinition` with `deprecated=true`.
* `DefinitionHasActiveInstancesException` (409): Thrown when `POST /case-definitions/:id/deprecate` is called without `force=true` and non-terminal `CaseInstance` rows are still pinned.
* `MultiplicityViolationException` (409): Thrown if structural alterations run into mismatched schema constraints.
* `SentryEvaluationException` (422): Captures execution parsing issues within guard criteria logic.
* `TenantContextMissingException` (401): Structural lock preventing unassigned database updates.
* `ForbiddenException` (403): Caller authenticated but missing a required role (`platform-admin`, `tenant-admin`, etc.).

Ensure the engine intercepts unexpected code bugs cleanly—automatically rolling back open database transaction states and returning standard error tracking responses.

---

### 7. Automated Test Suites (Validation Matrix)

Write a comprehensive test suite using Jest to validate isolation boundaries and operational rules. Include the following precise scenarios:

1. **Strict Context Multi-Tenant Partitioning:** Trigger a test pipeline inserting components under `Tenant_A`. Attempt to fetch or execute transactions targeting those elements using `Tenant_B` credentials. Assert that the engine returns a `404 Not Found` or throws a clear security boundary isolation error.
2. **Deterministic Multi-Part Sentry Verification:** Configure a plan element guarded by a Sentry requiring two `OnParts` (e.g., Task 1 `complete` **AND** Task 2 `complete`). Fire the completion transition for Task 1 alone and assert the target element remains un-triggered. Fire the completion transition for Task 2 and assert the target element moves automatically to the correct state within the transaction.
3. **Automated Stage Cascades:** Construct a nested `STAGE` model containing required task elements. Execute a completion transition on all nested child elements and assert that the parent stage automatically completes via cascading evaluation routines.
4. **Transactional Audit Logging Integrity:** Fire a complex state change (e.g., triggering an `ExitCriterion`). Verify that the transaction inserts the primary runtime modifications and automatically creates matching entries in the `CaseAuditLog` tracking table, correctly recording the `oldState`, `newState`, and matching `triggeredBy` metadata context.

#### Test file layout

* **`src/__tests__/engine.test.ts`** — Jest unit tests with Prisma fully mocked. Covers both transition tables, both engines (`PlanItemEngine`, `CaseInstanceEngine`), `SentryEvaluator`, every exception class, and `TenantContext.getRoles()` propagation.
* **`src/__tests__/integration.test.ts`** — Jest + `supertest` HTTP-layer tests. Builds small Express apps inline using the real controllers, middleware (`tenantMiddleware`, `platformAdminMiddleware`), and `errorHandler` with engines/Prisma stubbed. Verifies request routing, role gates (`platform-admin` for `/tenants`, `tenant-admin` for mutating `/users`), Zod payload validation, JWT Bearer auth, exception-to-HTTP mapping, and cross-tenant 404 isolation. Does NOT depend on `index.ts` or a real database.