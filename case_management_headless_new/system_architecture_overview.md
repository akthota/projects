To optimize the blueprint instructions for **CLAUDE** so it can generate a production-ready, headless Case Management engine, the prompt needs to bridge structural gaps between your text architecture and the formal **OMG CMMN 1.1 JSON Schema**.

By evaluating your provided `System Architecture Overview.md` against the explicit definitions found in `cmmn-1-1-model.json`, we find a few missing alignment features:

1. **Sentry Complex Logic:** The original prompt overlooks the requirement that a Sentry fires only when **ALL** `onParts` fire **AND** its `ifPart` condition evaluates to true.
2. **Abstract Polymorphism:** Tasks branch into distinct operational definitions (`HumanTask`, `CaseTask`, `ProcessTask`, `DecisionTask`), which requires explicit structural strategies inside a Prisma JSON definition engine.
3. **Implicit vs Explicit Cascades:** Certain transitions (like a parent stage suspending or completing) automatically cascade down into nested `planItems`.

The unified, optimized comprehensive instructions below can be copied and pasted directly into Claude to generate the codebase.

---

# 🤖 Consolidated Code Prompt: Enterprise Multi-Tenant CMMN 1.1 Headless Core

**Objective:** Create a complete, production-ready TypeScript project implementing a headless, multi-tenant Case Management Engine fully compliant with the **OMG CMMN 1.1 Specification**. The system must execute all runtime mutations, lifecycle state machines, criteria check evaluation loops, and historic tracking logs inside atomic database transactions under strict context isolation.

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
    │   └── TenantContext.ts
    ├── middleware/
    │   └── tenantMiddleware.ts
    ├── types/
    │   └── cmmn.zod.ts
    ├── core/
    │   ├── PlanItemEngine.ts
    │   ├── CaseFileItemEngine.ts
    │   └── SentryEvaluator.ts
    ├── exceptions/
    │   └── CMMNExceptions.ts
    └── __tests__/
        └── engine.test.ts

```

* **Production Configurations:** Configure `package.json` with dependencies: `express`, `@prisma/client`, `dotenv`, `zod`, and a lightweight FEEL expression library or safe standard interpreter sandbox (e.g., `expr-eval` or similar string expression validator).
* **Development Dependencies:** `typescript`, `prisma`, `@types/node`, `@types/express`, `jest`, `ts-jest`, `@types/jest`.
* **TypeScript Configuration (`tsconfig.json`):** Strict-mode compilation enabled, targeting `ES2022` or later, ensuring `strictNullChecks: true`, `emitDecoratorMetadata: true`, and `experimentalDecorators: true`.

---

### 2. Multi-Tenant CMMN 1.1 Prisma Schema Design

Generate a database schema (`schema.prisma`) targeting PostgreSQL Every persistent operational model **must** include a mandatory `tenantId: String` or UUID field alongside compound indexes (`tenantId`, `id`) to enforce strict row-level isolation.

#### Data Definition & Structural Layer

* **Tenant:** `id` (UUID), `name`, `createdAt`.
* **CaseDefinition:** `id` (UUID), `tenantId`, `name`, `targetNamespace` (String URI), `expressionLanguage` (String, defaults to FEEL), `exporter`, `exporterVersion`, `jsonDefinition` (Json blob storing raw model templates matching CMMN 1.1 JSON specifications).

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

### 3. Execution Context & Isolation Middleware

Implement request isolation to guarantee that context metadata automatically flows down into database calls without passing parameters manually:

* **Context Store (`TenantContext`):** Use Node.js `AsyncLocalStorage` to store an execution wrapper containing `tenantId` (UUID) and `userId` (String). Provide static helper accessors: `getTenantId()`, `getUserId()`, and `runWith()`.
* **HTTP Interceptor Middleware:** Express routing rules must validate inbound calls for headers `X-Tenant-ID` and `X-User-ID`. If unassigned or invalid, throw a `401 Unauthorized` block. On pass, encapsulate the downstream handler route inside `TenantContext.runWith()`.
* **Prisma Context Extensions:** Utilize Prisma Client Extensions (`client.$extends`) to capture query execution paths. Intercept all read operations (`findMany`, `findFirst`, etc.) and automatically inject an extraction filter:

$$\text{Query Filter} \implies \text{Table}.\mathtt{tenantId} \equiv \mathtt{TenantContext.getTenantId()}$$


* Inject a validation hook into all data adjustments ensuring write queries verify an active execution frame, throwing a explicit `TenantContextMissingException` if invoked outside an authenticated tracking thread.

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

#### Core Engine 2: `CaseFileItemEngine`

Governs state shifts on the information model layer:

* Implement methods tracking spec data changes: `create`, `update`, `replace`, `delete`, `addChild`, `removeChild`, `addReference`, and `removeReference`.
* Ensure that any child data structural mutations evaluate multiplicity parameters (`ZeroOrOne`, `ZeroOrMore`, `ExactlyOne`, `OneOrMore`), throwing explicit formatting constraints on validation failures.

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

* `InvalidLifecycleTransitionException`: Thrown if an operation breaks standard CMMN routing topologies.
* `MultiplicityViolationException`: Thrown if structural alterations run into mismatched schema constraints.
* `SentryEvaluationException`: Captures execution parsing issues within guard criteria logic.
* `TenantContextMissingException`: Structural lock preventing unassigned database updates.

Ensure the engine intercepts unexpected code bugs cleanly—automatically rolling back open database transaction states and returning standard error tracking responses.

---

### 7. Automated Test Suites (Validation Matrix)

Write a comprehensive test suite using Jest to validate isolation boundaries and operational rules. Include the following precise scenarios:

1. **Strict Context Multi-Tenant Partitioning:** Trigger a test pipeline inserting components under `Tenant_A`. Attempt to fetch or execute transactions targeting those elements using `Tenant_B` credentials. Assert that the engine returns a `404 Not Found` or throws a clear security boundary isolation error.
2. **Deterministic Multi-Part Sentry Verification:** Configure a plan element guarded by a Sentry requiring two `OnParts` (e.g., Task 1 `complete` **AND** Task 2 `complete`). Fire the completion transition for Task 1 alone and assert the target element remains un-triggered. Fire the completion transition for Task 2 and assert the target element moves automatically to the correct state within the transaction.
3. **Automated Stage Cascades:** Construct a nested `STAGE` model containing required task elements. Execute a completion transition on all nested child elements and assert that the parent stage automatically completes via cascading evaluation routines.
4. **Transactional Audit Logging Integrity:** Fire a complex state change (e.g., triggering an `ExitCriterion`). Verify that the transaction inserts the primary runtime modifications and automatically creates matching entries in the `CaseAuditLog` tracking table, correctly recording the `oldState`, `newState`, and matching `triggeredBy` metadata context.