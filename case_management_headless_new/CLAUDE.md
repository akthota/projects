# Claude Code Project Context: Headless Multi-Tenant CMMN Engine

## Tech Stack

* **Runtime**: Node.js (TypeScript)
* **API Layer**: Express.js (Headless REST API, purely transactional, returns JSON)
* **Persistence**: Prisma ORM with PostgreSQL (Shared Database, Tenant-ID Discriminator Column strategy)
* **Expression Language**: FEEL (Friendly Enough Expression Language) implementation for rule evaluation

---

## Architecture Guidelines

### 1. Multi-Tenancy Strategy

* **Data Isolation**: Every single database table/schema entity **must** contain a `tenantId: String` column.
* **Query Isolation**: Every database query handled by Prisma must explicitly filter by `tenantId` inside its `where` clause.
* **Security Guardrail**: Do not store context-sensitive data or cross-tenant evaluation states in global application memory space. State evaluation must fetch records directly scoped to the client tenant context.

### 2. Core Domain Data Model (Mapping CMMN 1.1 JSON Schema)

Your data layer must represent and ingest definitions compliant with the provided C:\Users\Aruna\projects\cmmn-json-model-1-1\cmmn-1-1-model.json JSON schema. The core persistent engine data models map to the schema components as follows:

```
[Case Definition] ──> [CaseInstance]
                         │
                         ├──> [CaseFile] ──> [CaseFileItem] (Variables / Documents)
                         │
                         └──> [PlanItem] (Lifecycle state tracker)
                                 │
                                 └──> [Sentry] (DYNAMIC EVALUATION: OnParts + IfParts)

```

* **CaseInstance (The Root)**: Represents the runtime container of a modeled `Case`. Tracks global operational states: `ACTIVE`, `COMPLETED`, `TERMINATED`, `SUSPENDED`.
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
* `/src/controllers`: Maps REST routes, extracts `tenantId` from authorization context (e.g., JWT header), and forwards payloads.
* `/src/engine`: Core engine business rules, conditional logic evaluators, and lifecycle transition state machinery.
* `/src/middlewares`: Global authentication layer, transactional multi-tenant payload parsing, and error interception.
* `/src/prisma`: Prisma DB clients, multi-tenant initialization handles, schema definitions, and migration files.


* **Asynchronous Concurrency Handlers**: Leverage atomic isolation locks via standard relational transactions (`prisma.$transaction`) to systematically guarantee state integrity during asynchronous webhook callbacks or parallel automated step resolutions.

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