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