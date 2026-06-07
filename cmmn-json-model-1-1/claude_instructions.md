Here are the instructions you can provide to **Claude Cowork** to build the CMMN 1.1 JSON Schema, utilizing a `CLAUDE.md` file to maintain development guidelines, commands, and code quality standards.

---

## Part 1: The `CLAUDE.md` File

Create and place this file in the root directory of your workspace. It will serve as Claude’s operational guide throughout the generation process.

```markdown
# CLAUDE.md - CMMN 1.1 JSON Schema Development Guide

## Project Overview
This project targets the creation of a comprehensive, production-grade JSON Schema (Draft 7 or higher) that accurately mirrors the OMG Case Management Model and Notation (CMMN 1.1) specification.

## Core Commands
* Validate Schema: `npx ajv-cli validate -s schema.json -d mock-case.json`
* Format Schema: `npx prettier --write schema.json`
* Run Schema Tests: `npm test`

## JSON Schema Design Requirements
* **Root Definition**: The root must represent the `Definitions` element (the ultimate wrapper for CMMN models).
* **Base Core**: Implement `CMMNElement` inside `$defs` containing `id`, `name`, and `documentation` to allow inheritance via `allOf`.
* **Polymorphism**: Use `anyOf` or `oneOf` to manage class hierarchies (e.g., `PlanItemDefinition` branching into `Task`, `Stage`, `Milestone`, `EventListener`).
* **Enums**: Strictly implement specification-defined enums for transitions (`PlanItemTransition`, `CaseFileItemTransition`) and Multiplicity.
* **References**: Use semantic `$ref` referencing rather than repeating properties. Ensure `definitionRef` patterns are strictly typed.
* **Visual Layer**: Include full mapping for `CMMNDI` (`CMMNDiagram`, `CMMNShape`, `CMMNEdge`, `Bounds`).

## Code Style & Constraints
* **Draft**: Target JSON Schema Draft-07 for maximum compatibility across enterprise toolchains.
* **Naming**: Use camelCase for properties, PascalCase for `$defs` tokens.
* **Descriptions**: Every complex object/definition must include a brief `description` explaining its role according to the CMMN specification.
* **Strictness**: Avoid `additionalProperties: true` on finalized objects to enforce strict validation.

```

---

## Part 2: Instructions for Claude Cowork

Copy and paste the prompt below into your Claude Cowork session to kick off the development sequentially.

```text
Act as an expert enterprise architect and JSON Schema developer. We are going to build a comprehensive JSON Schema for the CMMN 1.1 (Case Management Model and Notation) specification.

Please look at the CLAUDE.md file in the root directory for our strict formatting guidelines, schema requirements, and validation commands. 

We will build the schema incrementally to ensure total accuracy without hitting context limits. Let's start with Step 1.

### Step 1: Base Infrastructure and Root
Please generate the root structure of the schema representing the `Definitions` element. Include:
1. Standard Draft-07 boilerplate ($schema, $id, title).
2. Root properties: id, name, targetNamespace, expressionLanguage, exporter, author.
3. The `$defs` map containing the base `CMMNElement` type (handling id, name, documentation, and extensibility hooks) which other objects will inherit via `allOf`.

Show me the structural JSON code for Step 1 when you are ready.

```

---

## Part 3: Sequential Prompts for the Rest of the Schema

Once Claude completes Step 1, feed it these prompts one by one to build out the remaining modules:

### Step 2: Information Model & Case Structure

```text
Excellent. Now let's implement the core Case and Information Model structural components inside `$defs`. Please add definitions for:
1. `Case`: Containing caseRoles (Array of Roles), caseFileModel (CaseFile), casePlanModel (Stage), and inputs/outputs (CaseParameter arrays).
2. `CaseFile` and `CaseFileItem`.
3. An enum for `MultiplicityEnum` containing: ZeroOrOne, ZeroOrMore, ExactlyOne, OneOrMore, Unspecified, Unknown.

Ensure all types cleanly extend `CMMNElement` via `allOf`.

```

### Step 3: Plan Item Definitions & Polymorphism

```text
Great. Now let's build out the PlanItemDefinition class hierarchy. Create a polymorphic setup using `anyOf`/`oneOf` for `PlanItemDefinition` that branches into:
1. `Task` (and its explicit subtypes: HumanTask, CaseTask, ProcessTask, DecisionTask).
2. `Stage` (which inherits from PlanFragment).
3. `Milestone`.
4. `EventListener` (and its subtypes: TimerEventListener, UserEventListener).

Ensure that HumanTask and Stage explicitly support the `planningTable` property.

```

### Step 4: Sentries, Criteria, and Enums

```text
Let's add the behavioral logic layer: Sentries and Criteria. Define:
1. `Sentry`: Containing properties for `onParts` (array) and `ifPart` (object with an Expression).
2. `OnPart`: Supporting both `PlanItemOnPart` and `CaseFileItemOnPart`.
3. Explicit `enum` blocks for `PlanItemTransition` (active, complete, terminate, suspend, etc.) and `CaseFileItemTransition` (create, update, delete, addChild, removeChild).

```

### Step 5: Diagram Interchange (CMMNDI)

```text
Finally, let's append the visual visualization layer (`CMMNDI`). Define:
1. `CMMNDiagram`: The wrapper containing an array of diagram elements.
2. `CMMNShape` and `CMMNEdge`: Utilizing standard references.
3. `Bounds`: Requiring x, y, width, and height as numbers.

Combine all of these pieces into one complete, cohesive, formatted JSON Schema file and double-check it against the criteria in CLAUDE.md.

```