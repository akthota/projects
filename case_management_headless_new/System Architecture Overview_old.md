## System Architecture Overview
Adding an audit log layer ensures full traceability for regulatory compliance, which is a key requirement for standard CMMN 1.1 setups. Every state transition, data adjustment, or lifecycle event will be recorded in a dedicated table, isolated strictly by tenant.

   [ State Transition Call ] ──> Validates & Updates PlanItemInstance
              │
              ├── (Same DB Transaction)
              ▼
   [ Create Audit Log Entry ] ──> Captures Tenant, Case, Item, Old/New State, Timestamp

------------------------------
## Step 1: Updated JSON-Native Schema with Audit Logging
This prompt updates the database blueprint to include the tenant-isolated historical tracking table.

## 🤖 Claude Code Prompt: CMMN 1.1 Compliant Multi-Tenant Prisma Schema & Audit Engine

Create a TypeScript project structure for a headless, multi-tenant, JSON-driven case management system modeled strictly after the complete **OMG CMMN 1.1 specification** properties. The architecture must bypass XML serialization wrappers, translating the schema definitions into a highly relational and structured Prisma database layout.

### 1. Project Initialization & Tooling

Initialize a standard `package.json` with configuration scripts and required dependencies for an enterprise-ready headless engine:

* **Production Dependencies:** `express`, `@prisma/client`, `dotenv`, `zod` (for strict dynamic JSON validation matching the CMMN 1.1 model definitions).
* **Development Dependencies:** `typescript`, `@types/node`, `@types/express`, `prisma`, `tsx`.
* **TypeScript Configuration:** Standard `tsconfig.json` tuned for modern Node.js, forcing strict null checks, synthetic default imports, and decorator metadata support.

---

### 2. Multi-Tenant CMMN 1.1 Prisma Schema Design

Design a PostgreSQL/MySQL compatible `schema.prisma` file incorporating strict row-level multi-tenant isolation via a mandatory `tenantId` field on every execution table. The schema must mirror the properties and lifecycle mechanics of the provided CMMN 1.1 layout:

#### Core Multi-Tenant & Definition Tier

* **Tenant:** `id` (UUID), `name`, `createdAt`.
* **CaseDefinition:** `id` (UUID), `tenantId`, `name`, `targetNamespace` (Required per spec), `expressionLanguage` (Defaults to FEEL), `exporter`, `exporterVersion`, `author`, `jsonDefinition` (`Json` storing the root structural template), `createdAt`.

#### Case Runtime Engine Tier

* **CaseInstance:** * Identifiers: `id` (UUID), `tenantId`, `caseDefinitionId`.
* State: String enum capturing the case level lifecycle tracking.
* Structural Relations: Links to `CaseRole` maps, `CaseFileInstance`, and the root `CasePlanModelInstance`.


* **CaseFileItemInstance:** * Tracks runtime items matching `CaseFileItemDefinition` slots.
* Fields: `id`, `tenantId`, `caseInstanceId`, `definitionRef`, `multiplicity` (Matching `MultiplicityEnum`: `ZeroOrOne`, `ZeroOrMore`, `ExactlyOne`, `OneOrMore`, `Unspecified`, `Unknown`), `data` (`Json` representation of content payload).
* Associations: Self-referencing arrays/tables to handle graph structures like `sourceRef`, `targetRef`, and nested `children` properties.



#### Plan Item Runtime & Lifecycle Tier

* **PlanItemInstance:** * Fields: `id`, `tenantId`, `caseInstanceId`, `elementId` (maps to definition tracking ID), `name`, `parentId` (nullable link to a parent Stage block).
* Element Type Enum: Discriminator union matching concrete subtypes: `HUMAN_TASK`, `CASE_TASK`, `PROCESS_TASK`, `DECISION_TASK`, `STAGE`, `MILESTONE`, `TIMER_EVENT_LISTENER`, `USER_EVENT_LISTENER`.
* State Tracking Enum: Bound explicitly to `PlanItemTransition` enum values: `AVAILABLE`, `ENABLED`, `ACTIVE`, `COMPLETED`, `DISABLED`, `TERMINATED`, `SUSPENDED`, `FAILED`.
* Rules Overrides: `itemControl` (`Json` containing dynamic configuration rules for `RepetitionRule`, `RequiredRule`, `ManualActivationRule`).



#### Sentry Framework Tier

* **SentryInstance:** Tracks dynamic trigger requirements across structural elements.
* Fields: `id`, `tenantId`, `planItemInstanceId` (nullable, scoped to item or parent stage), `sentryRef` (definition tracker), `isFired` (boolean state flag for evaluation loops).



---

### 3. Tenant-Isolated Historical Audit Engine

To achieve compliance and historic replayability for unpredictable case paths, provide a detailed history block table:

* **CaseAuditLog:**
* **Identifiers:** `id` (BigInt/UUID), `tenantId` (Strict partition index), `caseInstanceId`, `planItemInstanceId` (Optional/Nullable if data-driven mutation), `caseFileItemInstanceId` (Optional/Nullable if lifecycle driven event).
* **Action / Event Type:** String enum capturing the core systemic boundary mutations:
* `PLAN_ITEM_TRANSITION` (e.g., `create`, `enable`, `start`, `complete`, `terminate`, `suspend`, `resume`)
* `CASE_FILE_ITEM_MUTATION` (e.g., `addChild`, `addReference`, `create`, `delete`, `update`)
* `SENTRY_FIRED` (capturing when a sentry evaluates true)


* **State Tracking:** `oldState` (String value prior to action), `newState` (String value after processing engine validation).
* **Context Logs:** `payload` (`Json` storing operational parameters, criteria match data, expressions processed, parameter mappings, or exact delta frames).
* **Identity Tracking:** `triggeredBy` (String tracking authentication ID / system process name), `createdAt` (Timestamp index).



---

### 4. Non-XML JSON Structural Schemas (Zod Types)

Instead of legacy XML modeling configurations, map definition payloads natively into programmatic structures matching the raw schema metadata properties:

* Build schema validation boundaries checking configuration parameters like `casePlanModel`, `planItems`, `sentries`, `inputs`, and `outputs` lists directly out of the `jsonDefinition` parameter blocks.
* Ensure task variations embed configuration components parameters directly natively—such as `isBlocking` boolean defaults, target binding parameters (`latest`, `deployment`, `version`), mapping inputs, and downstream output structures safely.

---

### 5. Initialization Engine & Prisma Connection Utility

* Provide code implementing a centralized Prisma Client initialization script utilizing **Prisma client middleware / extensions** to inject context-aware verification rules automatically.
* Force a global multi-tenant validation constraint across execution components ensuring query routines default implicitly to the working tenant identification key scope. Include an integration check verifying connectivity status against environmental configuration arrays on system start.
------------------------------


## Step 2: Tenant Context & Request Isolation
This establishes the request runtime boundary to ensure audit records can never bleed between distinct customer spaces.
## 🤖 Claude Code Prompt: Context Middleware

## 🤖 Claude Code Prompt: CMMN 1.1 Multi-Tenant Context and Reactive Query Isolation Layer

Implement a robust Express middleware and context tracking infrastructure in TypeScript tailored for a headless execution engine derived from the **OMG CMMN 1.1 Specification**. The solution must isolate execution pathways by trapping actor variables and forwarding multi-tenant identifiers safely down into automatic Prisma database routing hooks.

### 1. Context Engine (`TenantContext`)

Create an execution context management system using Node.js `async_hooks` (`AsyncLocalStorage`) designed to capture the structural identifiers of a runtime case execution thread.

* **Context Schema:** The transaction scope state payload must store:
* `tenantId`: A unique string/UUID establishing the strict multi-tenant barrier.
* `userId`: A string/actor identity tracking the current case worker, external supervisor, or automation routine.


* **API Utilities:** Expose static wrappers (`getTenantId()`, `getUserId()`, `runWith()`) to guarantee type-safe, boilerplate-free data access across downstream event handlers, Sentry evaluation pipelines, and lifecycle transition modules.

---

### 2. Multi-Tenant HTTP Layer (Express Middleware)

Write a centralized Express middleware to intercept inbound requests directing runtime operations against Case Models, Plan Items, or Case File updates.

* **Header Extraction:** Sniff inbound transactions for mandatory HTTP identification elements: `X-Tenant-ID` and `X-User-ID`.
* **Validation Guards:** Validate structural formats (e.g., throwing a `401 Unauthorized` or `400 Bad Request` payload if parameters are missing or invalid).
* **Context Binding:** Wrap the downstream pipeline execution path inside a `TenantContext.runWith(...)` encapsulation block, preserving scope boundaries across async operation chains.

---

### 3. Isolated Repository and Hook Architecture (Prisma Data Layer)

Build a reactive data repository tier that acts as a secure isolation sandbox. It must automatically enforce the active context across all data and case-lifecycle tables mapped out from the CMMN 1.1 model definitions.

```
                +-----------------------------------------+
                |         Express HTTP Request            |
                |  Headers: X-Tenant-ID & X-User-ID       |
                +--------------------+--------------------+
                                     |
                                     v
                +--------------------+--------------------+
                |       Multi-Tenant Middleware          |
                |   Binds variables to AsyncLocalStorage |
                +--------------------+--------------------+
                                     |
                                     v
                +--------------------+--------------------+
                |          TenantContext Scope            |
                |  Accessible via Thread Execution Path   |
                +--------------------+--------------------+
                                     |
                +--------------------+--------------------+
                |         Prisma Extension Layer          |
                |   Auto-injects tenantId to queries      |
                +--------------------+--------------------+
                   /                 |                 \
                  /                  |                  \
                 v                   v                   v
      +---------------------+ +--------------------+ +--------------------+
      |  PlanItemInstance   | |CaseFileItemInstance| |   CaseAuditLog     |
      |   Lifecycle Engine  | |   Mutation Engine  | |   Appends Context  |
      +---------------------+ +--------------------+ +--------------------+

```

* **Automatic Query Interception (Prisma Extensions):** Utilize Prisma Client extensions (`client.$extends`) to intercept query actions (`findMany`, `findFirst`, `update`, `delete`, etc.) targeting runtime elements. Automatically append a mandatory filter constraint mapping the active context variable directly to the data schema:

$$\text{Query Filter} \implies \text{Table}.\mathtt{tenantId} \equiv \mathtt{TenantContext.getTenantId()}$$


* **Transactional Auditing Enforcer:** Intercept all write operations to automatically inject `tenantId` and `triggeredBy` metadata. This applies across both core structural mutations and the historical tracking layers dictated by the specification schema:
* **Plan Item State Changes:** Mutations affecting `PlanItemInstance` tracking tables running valid lifecycle states like `AVAILABLE`, `ENABLED`, `ACTIVE`, or `COMPLETED`.
* **Case File Item Updates:** Mutations altering structural variables across tracking models like `CaseFileItemInstance` when triggering data state shifts (e.g., `create`, `update`, `addChild`).
* **Unified Audit Trail Output:** Every transactional mutation must seamlessly append a structured entity directly inside the `CaseAuditLog` database partition, mapping actor scopes without manual parameters in your application tier code.


* **Strict Safety Interlocks:** Throw a critical exception (e.g., `TenantContextMissingException`) if a write operation or state change query is executed outside an active multi-tenant context tracking thread. This prevents data leakage or unmapped system operations.

------------------------------
## Step 3: Audited Engine Core & State Transitions
This prompt updates the state machine to force database writes and audit additions into single, atomic database transactions.
## 🤖 Claude Code Prompt: Audited Engine State Machine

Here is the expanded, production-ready prompt tailored to the full scope of your **CMMN 1.1 JSON Schema**.

This rewrite introduces the structural dependencies discovered in your complete model—specifically separating the **PlanItem Lifecycle Engine** from the **CaseFileItem State Engine**, while laying out the evaluation architecture for **Sentries** (`OnParts` and `IfParts`).

---

### Revised Prompt

**Objective:** Implement a robust, type-safe Case Management Model and Notation (CMMN 1.1) execution engine in TypeScript. The implementation must process item state transitions, evaluate event/data dependencies (Sentries), handle structural planning constraints, and execute all database side effects within atomized Prisma transactions using contextual multi-tenant variables.

#### 1. Core Architecture & Domain Modeling

* **Database Schema Alignments:** Ensure domain types map directly to the uploaded CMMN 1.1 JSON Schema definitions.
* `PlanItemInstance` must represent runtime occurrences of `PlanItemDefinition` concrete union subtypes: `Task` (`HumanTask`, `CaseTask`, `ProcessTask`, `DecisionTask`), `Stage`, `Milestone`, and `EventListener` (`TimerEventListener`, `UserEventListener`).
* `CaseFileItemInstance` must track runtime data states matching a `CaseFileItemDefinition`.


* **Prisma Transactional Operations:** Wrap all runtime state updates, criterion checks, and audit trails within a singular Prisma `$transaction` block.
* **Tenant Isolation & Context Auditing:** Extract `tenantId` and `triggeredBy` metadata via a global or scoped execution context (e.g., `TenantContext` using AsyncLocalStorage) to populate a mandatory `CaseAuditLog` entry for *every* processed event.

#### 2. Engine 1: PlanItemEngine (`PlanItemTransition`)

Implement a service class `PlanItemEngine` governing lifecycle paths across all valid CMMN 1.1 `PlanItemTransition` enum values.

* **Transition Methods Required:** * `create()` $\rightarrow$ Transitions to `AVAILABLE`.
* `enable()` $\rightarrow$ Validates `AVAILABLE` state; moves to `ENABLED`.
* `start()` / `manualStart()` $\rightarrow$ Transitions instance to `ACTIVE`. If the underlying definition is a `Task` (e.g., `ProcessTask`, `DecisionTask`) or a `Stage`, trigger its execution boundary block. Account for the `isBlocking` boolean property.
* `complete()` $\rightarrow$ Transitions `ACTIVE` elements to `COMPLETED`. For `Stage` definitions, verify `autoComplete` logic against nested elements.
* `terminate()` / `exit()` $\rightarrow$ Forces an element from any non-terminal state to `TERMINATED`.
* *Extended Transitions:* Support `suspend()`, `resume()`, `fault()`, and `reactivate()` to ensure absolute specification alignment.


* **Lifecycle Guard Rails:** Enforce strict validation states. Throw explicit domain errors (e.g., `InvalidLifecycleTransitionException`) if a state change breaks standard CMMN routing topologies.

#### 3. Engine 2: CaseFileItemEngine (`CaseFileItemTransition`)

Data shifts drive case flows. Implement a secondary reactive engine `CaseFileItemEngine` to process mutations on data slots.

* **Transition Methods Required:** Implement structural modifications aligning with the spec's state transitions: `create()`, `update()`, `replace()`, `delete()`, `addChild()`, `removeChild()`, `addReference()`, and `removeReference()`.
* **Cascade Mechanics:** Propagate modifications when structural boundaries dictates change, following the `sourceRef` and `targetRef` data arrays defined inside the `CaseFileItem` structure.

#### 4. The Sentry Evaluation Matrix (Reactivity Hub)

Sentries stitch the lifecycle and data engines together. Whenever a transition occurs in either `PlanItemEngine` or `CaseFileItemEngine`, pass the event payload through a reactive Sentry Evaluator.

* **OnPart Interceptors (`PlanItemOnPart` & `CaseFileItemOnPart`):** * Intercept a matching `standardEvent` hitting a `sourceRef` target ID.
* Use **AND semantics** when evaluating Sentry compositions: A Sentry cannot step forward unless *all* tracked `onParts` evaluate to true within the execution scope.


* **IfPart Evaluation:** * If an `ifPart` is declared, evaluate its boolean guard `condition` body using a FEEL (Friendly Enough Expression Language) interpreter or a configured TypeScript sandbox fallback.
* **Criterion Resolution:**
* **EntryCriterion:** If a Sentry fires and satisfies an entry criterion, automatically advance the target `PlanItem` instance to `ENABLED` (or `ACTIVE` if automated activation overrides apply).
* **ExitCriterion:** If a Sentry fires and matches an exit criterion on an active item or the root `CasePlanModel`, terminate the target instance immediately.



#### 5. Planning Controls & Table Evaluation

* Evaluate runtime rules dictated by `PlanItemControl` primitives (`RepetitionRule`, `RequiredRule`, `ManualActivationRule`).
* Incorporate `PlanningTable` processing within `Stage` or `HumanTask` operations, matching runtime user criteria against `TableItem` structures, `applicabilityRuleRef` conditions, and authorized `CaseRoles`.

------------------------------
## Step 4: JSON Sentry Evaluation Engine
When a plan item transitions, dependencies are checked across peer instances. If automated transitions occur, they must generate separate audit logs noting they were system-triggered.
## 🤖 Claude Code Prompt: Criteria Evaluator & System Audits

## 🤖 Claude Code Prompt: CMMN 1.1 Sentry Evaluation Matrix & Automated Cascading Engine

Implement a JSON-driven Sentry evaluation framework and a reactive dependency resolution engine in TypeScript tailored for the provided **OMG CMMN 1.1 Specification schema**. The engine must handle deterministic event evaluation loops, evaluate structural conditions, and execute cascading lifecycle transitions within strict database boundaries using contextual metadata.

---

### 1. Unified Reactive Event Trigger: `evaluateSentries`

Design a centralized evaluation loop inside the case management hub that coordinates state changes across both structural and data domains.

* **Omnichannel Event Interception:** Trigger an internal, evaluation cycle (`evaluateSentries(caseInstanceId, transactionalContext)`) immediately after any transaction affects runtime variables:
* **Plan Item Mutations:** A `PlanItemInstance` processes any explicit `PlanItemTransition` state change (e.g., `complete` $\rightarrow$ `COMPLETED`, `close` $\rightarrow$ `CLOSED`, `occur` $\rightarrow$ `COMPLETED`).
* **Case File Mutations:** A `CaseFileItemInstance` processes data mutations or structural rearrangements aligning with a `CaseFileItemTransition` (e.g., `update`, `create`, `addChild`).


* **Database Pipeline Context:** The evaluator must execute within the *same* open Prisma transaction (`$transaction`) as the initiating lifecycle transition to prevent event loss or race conditions.

---

### 2. Spec-Compliant Abstract Structural Parsing

The evaluation module must navigate the live `CaseDefinition` graph using the provided JSON architecture without XML mapping tools.

* **Scope Traversal:** Query the structure of the active `CasePlanModel` or parent `Stage` (via its abstract `PlanFragment` base properties) to locate all `Sentry` instances defined in that execution block.
* **Strict Compound Evaluation (AND Semantics):** For each evaluated Sentry, evaluate its active tracking state across the database:
* **`onParts` Array Matrix:** Verify *every* declared `PlanItemOnPart` or `CaseFileItemOnPart`. A Sentry's `onParts` criteria are met if and only if **ALL** components have historically fired (AND semantics). The model establishes this link by checking if the tracked `sourceRef` matching target has registered the designated `standardEvent` value.
* **`ifPart` Guard Validation:** If an optional `ifPart` is defined, evaluate its boolean `condition` expression block against case variables and data properties. The Sentry is marked as fired only when the structural `onParts` have successfully resolved **AND** the boolean evaluation returns `true`.



---

### 3. Case Propagation & Operational Lifecycle Shifts

If a Sentry is successfully verified as fired within an active transaction loop, resolve the runtime dependencies across all peer elements leveraging that Sentry:

* **`EntryCriterion` Paths:** Find any peer `PlanItemInstance` in an `AVAILABLE` state that specifies this Sentry's unique identifier within its `entryCriteria` array. Transition that target item automatically to `ENABLED` (or directly to `ACTIVE` if automated activation overrides apply via the underlying `ManualActivationRule` constraints).
* **`ExitCriterion` Paths:** Find any `PlanItemInstance` or root `CasePlanModel` in a non-terminal state that references this Sentry within its `exitCriteria` array. Forcefully transition that target element directly to `TERMINATED` to model exceptional or forced termination flows.

---

### 4. Automated Transaction Isolation & System Auditing

All secondary downstream mutations driven by the evaluation engine must be committed atomically alongside the primary actor event while preserving history tracking boundaries.

```
+---------------------------------------------------------------------------------+
|                           PRISMA TRANSACTION SCOPE                              |
|                                                                                 |
|  1. Primary Action Commits                                                      |
|     - CaseWorker invokes PlanItemEngine.complete()                              |
|     - CaseAuditLog written (triggeredBy: "CaseWorker-123")                      |
|                                                                                 |
|  2. Reactive Event Loop Interception                                            |
|     - Internal evaluateSentries(caseInstanceId) fires within transaction scope  |
|                                                                                 |
|  3. Sentry Rule Resolution Engine                                               |
|     - Verifies ALL OnParts matched standardEvent criteria                       |
|     - Verifies IfPart Expression evaluates to true                              |
|                                                                                 |
|  4. Cascading Engine Side Effects Committed                                     |
|     - Target peer PlanItemInstance shifts state: AVAILABLE -> ENABLED           |
|     - System CaseAuditLog written (triggeredBy: "SYSTEM")                       |
+---------------------------------------------------------------------------------+

```

* **Atomic Propagation:** If an automated cascade fails validation checks or evaluation errors occur, roll back the entire transaction context safely.
* **Deterministic Identity Separation:** Write a distinct historic entry directly to the `CaseAuditLog` table for *every* cascading transition triggered by the evaluation engine.
* **System Actor Logging:** Unlike the primary entry (which inherits the user identity from the operational context), automated cascading logs must explicitly specify `"SYSTEM"` within the `triggeredBy` column. This ensures clean demarcation between human actions and automated case routing flows.

------------------------------
## Step 5: Headless REST API Integration with Audit Feeds
Expose clean routes to drive the case file state and fetch the execution timeline for any case instance.
## 🤖 Claude Code Prompt: API Layer with History Feed

Here is the expanded, production-ready Express API architecture blueprint tailored specifically to the structural constructs and constraints present in your **CMMN 1.1 JSON Schema**.

This rewrite transitions the generic routes into a strict headless specification engine—separating structural definitions from execution state records, ensuring reactive initialization trees, and enforcing deep validation rules through tenant-isolated context hooks.

---

## 🤖 Claude Code Prompt: CMMN 1.1 Multi-Tenant Headless REST API & Controller Layer

Implement a highly secure, headless, tenant-isolated Express REST API in TypeScript that exposes controllers managing the complete runtime execution path of the **OMG CMMN 1.1 Specification**.

All endpoints must run under a global `TenantContext` middleware that automatically extracts, validates, and scopes requests via `X-Tenant-ID` and `X-User-ID` headers to prevent cross-tenant data leakage.

### 1. Unified Endpoint Blueprint & Controller Contracts

#### 📂 Case Model Deployment

`POST /api/cases/deploy`

* **Behavior:** Processes and validates an inbound, raw JSON `CaseDefinition` schema.
* **Payload Constraints:** The body must conform directly to the CMMN 1.1 root object structure (enforcing `targetNamespace`, parsing optional attributes like `expressionLanguage`, and mapping structural components safely).
* **Business Rules:** Ensure structural schema integrity (e.g., using a schema validator like Zod matching the model parameters). Reject duplicates within the active tenant partition. Save the entity to the `CaseDefinition` table.
* **Response:** Code `201 Created` with `id`, `key`, `version`, and validation summary metadata.

#### 🏁 Case Instance Initialization

`POST /api/cases/instance`

* **Behavior:** Provisions a live instance of a designated version-mapped `CaseDefinition`.
* **Transactional Mechanics:** Executes completely within a singular Prisma transaction block (`$transaction`):
1. Creates a `CaseInstance` base record tracking the current tenant state.
2. Provisions any primary root tracking objects matching the definitions `CaseFileItem` requirements.
3. Resolves the root `CasePlanModel` definition to generate the initial execution hierarchy. All top-level plan items lacking blocking entry criteria must be instantiated and transitioned to an initial state (e.g., `AVAILABLE` or automated defaults).
4. Automatically commits a structural initialization payload entry directly into the `CaseAuditLog`.


* **Payload:** `{ "caseDefinitionId": "string" }`
* **Response:** Code `201 Created` returning the generated `CaseInstance` details and its current subcomponent tree.

#### 🌲 Live Status Graph Retrieval

`GET /api/cases/instance/:id`

* **Behavior:** Returns a comprehensive runtime graph tracking a singular case execution scope.
* **Payload Isolation:** Returns a composite data object containing:
* The root `CaseInstance` lifecycle status.
* A complete hierarchical collection of nested runtime elements (`PlanItemInstance` array displaying individual execution tracking states: `AVAILABLE`, `ENABLED`, `ACTIVE`, `COMPLETED`, `DISABLED`, `TERMINATED`, `SUSPENDED`, `FAILED`).
* Current data values mapped to individual state tracking indexes inside the `CaseFileItemInstance` table.


* **Response:** Code `200 OK` with the combined hierarchical JSON tree. If the ID is invalid or belongs to another tenant partition, throw a `404 Not Found` response.

#### ⚙️ Runtime PlanItem Lifecycle Transitions

`POST /api/cases/tasks/:planItemId/transition`

* **Behavior:** Explicitly invokes a manual lifecycle state modification event on an existing `PlanItemInstance` target.
* **Payload:** `{ "action": "enable" | "start" | "manualStart" | "complete" | "terminate" | "suspend" | "resume" }`
* **Execution Logic:** Passes parameters down to the core engine layers. It checks transition rules, applies target parameters (handling execution parameters like `isBlocking` attributes on downstream jobs), adjusts item states, executes reactive Sentry matrices, and appends a human-attributed log to the `CaseAuditLog` table using the active `userId` context string.
* **Response:** Code `200 OK` containing the updated `PlanItemInstance` data and an array showing any side effects or automatic peer item states adjusted by the Sentry evaluator.

#### 📜 Chronological Audit Trail Replays

`GET /api/cases/instance/:id/history`

* **Behavior:** Replays the operational footprints left during a case execution lifetime.
* **Output Specifications:** Returns an ordered array from the `CaseAuditLog` tracking table partitioned strictly by the active `tenantId`.
* **Data Fields Returned:** Replay entries must disclose historical details including `id`, `planItemInstanceId`, `caseFileItemInstanceId`, the specific operational event type (`PLAN_ITEM_TRANSITION`, `CASE_FILE_ITEM_MUTATION`, `SENTRY_FIRED`), the transitional state values (`oldState` $\rightarrow$ `newState`), any dynamic patch arrays, and explicit actor metadata flags (`triggeredBy`: either an authenticated operator key string or `"SYSTEM"`).
* **Response:** Code `200 OK` with the historical ledger payload.

---

### 2. Error Handling & Validation Matrix

All routes must pipe execution failures through a global Express error-handler utility. Ensure error responses use standard HTTP status codes mapped to typed structural formats:

| Exception Class / Operational Scenario | HTTP Code | JSON Error Response Body Structure |
| --- | --- | --- |
| **Missing Tenant/User Context** <br>

<br>*(Headers absent or malformed)* | `401 Unauthorized` | `{ "error": "UNAUTHORIZED", "message": "Missing context headers." }` |
| **CMMN 1.1 Invalid Transition** <br>

<br>*(e.g., trying to complete an `AVAILABLE` task)* | `400 Bad Request` | `{ "error": "INVALID_TRANSITION", "message": "Cannot transition from AVAILABLE to COMPLETED.", "itemState": "AVAILABLE" }` |
| **Cross-Tenant Access / Not Found** <br>

<br>*(Instance belongs to another tenant or doesn't exist)* | `404 Not Found` | `{ "error": "INSTANCE_NOT_FOUND", "message": "Requested case instance does not exist." }` |
| **Sentry Expression Parse Failure** <br>

<br>*(Invalid criteria condition payload parsing)* | `422 Unprocessable` | `{ "error": "EXPRESSION_ERROR", "message": "FEEL script interpretation failed.", "details": "..." }` |

------------------------------
## Complete Verification Setup
## 🤖 Claude Code Prompt: CMMN 1.1 Specification Compliant Integration Testing & Scalability Strategy

Generate a comprehensive, production-grade Jest integration test suite in TypeScript to validate the multi-tenant isolation, lifecycle mechanics, data containment, and automated auditing boundaries of the case management engine based on the provided **OMG CMMN 1.1 Specification JSON Schema**.

### 1. Test Setup, Fixtures, & Context Mocking

* Setup a clean, transactional database seed-and-reset lifecycle loop before and after individual test runs (`beforeAll`, `afterEach`).
* Create structural test mock fixtures representing valid, schema-compliant JSON representations of a `CaseDefinition`. The payload must feature:
* Top-level spec properties (`targetNamespace`, `expressionLanguage`).
* A `CasePlanModel` container containing multiple explicit `PlanItem` nodes mapped to concrete definitions (e.g., a `HumanTask` with `isBlocking: true`, a `Milestone`, and an `EventListener`).
* A structured `Sentry` containing a `PlanItemOnPart` configured to monitor a peer item's completion event.
* A `CaseFileItemDefinition` structure to test data-driven boundaries.



---

### 2. Multi-Tenant Cross-Contamination Test Matrix

Establish two structurally distinct corporate boundaries: **Tenant A** and **Tenant B**. Deploy the identical `CaseDefinition` schema to both tenant partitions using appropriate request routing headers.

#### 🧪 Test Phase 1: Tenant A Execution & Granular Lifecycle Replay

Execute the target operations against **Tenant A** by mocking HTTP headers `X-Tenant-ID: "tenant-a-uuid"` and `X-User-ID: "case-worker-alpha"`.

1. **Instantiation:** Trigger a `POST /api/cases/instance` call. Assert that the engine returns `201 Created` and successfully provisions the initial state tree (e.g., target items initialize to `AVAILABLE`).
2. **Transition 1 (Manual Start):** Dispatch a transition payload (`action: "manualStart"` or `"start"`) against a targeted `PlanItemInstance`. Assert that its runtime tracking state moves securely to `ACTIVE`.
3. **Transition 2 (Completion & Cascade):** Dispatch a transition payload (`action: "complete"`) to complete the active item.
4. **Assert Sentry Reaction:** Verify that completing the first task triggers the internal `evaluateSentries` engine loop within the current transaction boundary. Ensure the peer milestone or task linked to the entry criteria evaluates to true, automatically shifting its status from `AVAILABLE` to `ENABLED` (or `ACTIVE`).

#### 🧪 Test Phase 2: Transactional Audit Trail Assertions

Query the chronological ledger endpoint for Tenant A (`GET /api/cases/instance/:id/history`). Assert that:

* The history block contains exactly the expected sequence of transactional records (e.g., `INITIALIZATION`, `PLAN_ITEM_TRANSITION` for manual start, `PLAN_ITEM_TRANSITION` for manual completion, and a subsequent `PLAN_ITEM_TRANSITION` or `SENTRY_FIRED` entry for the automated cascade).
* The manual action logs contain the accurate actor string tracking property (`triggeredBy: "case-worker-alpha"`).
* The automated cascade log entries generated by the Sentry rule matrix strictly isolate systemic attribution by assigning `"SYSTEM"` to the `triggeredBy` field.
* Every single history record features `tenantId: "tenant-a-uuid"`.

#### 🧪 Test Phase 3: Zero-Leakage Security Verification

Attempt to execute data reads from the context of **Tenant B** by injecting headers `X-Tenant-ID: "tenant-b-uuid"` and `X-User-ID: "auditor-bravo"`.

* **Graph Leak Check:** Target a fetch request (`GET /api/cases/instance/:id`) pointing directly to Tenant A's runtime instance ID. Assert that the request is strictly blocked, returning a `404 Not Found` or `403 Forbidden` status code.
* **History Leak Check:** Target a history replay request (`GET /api/cases/instance/:id/history`) pointing directly to Tenant A's instance ID. Assert that the engine returns a `404 Not Found` or `403 Forbidden` status code, ensuring no structural leakage occurs across the partition line.

---

### 3. Engine Architecture & Performance Calibration Strategy

To optimize the schema definitions and query paths for the `CaseAuditLog`, `PlanItemInstance`, and `CaseFileItemInstance` tables under heavy multi-tenant loads, clarify your architectural operational profile:

* **Read-Heavy vs. Write-Heavy Demands:** Will case workers continuously poll the runtime status trees and audit timelines to view case histories, or is the historical audit trail primarily captured for compliance, regulatory replays, and fallback debugging? *(If it is read-heavy, we will output optimized indexes combining `tenantId`, `caseInstanceId`, and `createdAt` alongside optional read-caches; if write-heavy, we will optimize for fast inserts.)*
* **Audit Granularity & Data Diffing:** Should mutations affecting the dynamic structural parameters of a `CaseFileItemInstance` track flat, monolithic state snapshots of the data body payload, or do you require the engine to calculate and record granular JSON diffs (e.g., RFC 6902 JSON Patches) inside the `CaseAuditLog.payload` property to track exactly what fields or child elements changed?


