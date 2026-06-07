# Claude Code Project Context: Headless Multi-Tenant CMMN Engine

## Tech Stack
- Runtime: Node.js (TypeScript)
- API Layer: Express.js (Headless, REST)
- Persistence: Prisma ORM with PostgreSQL (Shared DB, Tenant-ID Discriminator column)

## Architecture Guidelines
1. **Multi-Tenancy**: Every database record must feature a `tenantId` field. All queries must strictly pass `tenantId` within the `where` clause. Do not rely on application memory for tenancy isolation.
2. **CMMN 1.1 Model Specifications**:
   - **CaseInstance**: Root entity tracking global status (`ACTIVE`, `COMPLETED`, `TERMINATED`, `SUSPENDED`).
   - **PlanItem**: Concrete instances of Stages, Tasks, or Milestones.
   - **PlanItem Transitions**: Track Lifecycle states (`AVAILABLE`, `ENABLED`, `ACTIVE`, `COMPLETED`, `DISABLED`, `FAILED`).
   - **Sentries**: Evaluated dynamically based on standard entry/exit criteria when case data variables change.

## Code Style Requirements
- Avoid bloated frameworks; write clean, modular TypeScript.
- Group logic cleanly: `/src/controllers`, `/src/engine`, `/src/middlewares`, `/src/prisma`.
- Implement rigorous validation for state transitions to handle asynchronous case execution cleanly.