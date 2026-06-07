/**
 * cmmn.zod.ts — Zod runtime type definitions for all CMMN 1.1 engine inputs.
 * Enum values are aligned to the Prisma schema enums.
 * Inferred TypeScript types are re-exported alongside each schema.
 */

import { z } from 'zod';

// ─────────────────────────────────────────────────────────────
// Shared enums — must mirror prisma/schema.prisma exactly
// ─────────────────────────────────────────────────────────────

export const PlanItemStateSchema = z.enum([
  'AVAILABLE',
  'ENABLED',
  'ACTIVE',
  'COMPLETED',
  'DISABLED',
  'TERMINATED',
  'SUSPENDED',
  'FAILED',
]);
export type PlanItemState = z.infer<typeof PlanItemStateSchema>;

export const PlanItemEventSchema = z.enum([
  'create',
  'enable',
  'start',
  'manualStart',
  'disable',
  'reenable',
  'complete',
  'fault',
  'terminate',
  'exit',
  'suspend',
  'resume',
  'reactivate',   // CMMN 1.1 §7.4.2 — re-enter from COMPLETED or FAILED
]);
export type PlanItemEvent = z.infer<typeof PlanItemEventSchema>;

export const PlanItemTypeSchema = z.enum([
  'HUMAN_TASK',
  'CASE_TASK',
  'PROCESS_TASK',
  'DECISION_TASK',
  'STAGE',
  'MILESTONE',
  'TIMER_EVENT_LISTENER',
  'USER_EVENT_LISTENER',
]);
export type PlanItemType = z.infer<typeof PlanItemTypeSchema>;

export const CaseInstanceStateSchema = z.enum([
  'ACTIVE',
  'COMPLETED',
  'TERMINATED',
  'SUSPENDED',
  'CLOSED',
]);
export type CaseInstanceState = z.infer<typeof CaseInstanceStateSchema>;

export const CaseFileItemMultiplicitySchema = z.enum([
  'ZeroOrOne',
  'ZeroOrMore',
  'ExactlyOne',
  'OneOrMore',
  'Unspecified',
  'Unknown',
]);
export type CaseFileItemMultiplicity = z.infer<typeof CaseFileItemMultiplicitySchema>;

export const AuditEventTypeSchema = z.enum([
  'PLAN_ITEM_TRANSITION',
  'CASE_FILE_ITEM_MUTATION',
  'SENTRY_FIRED',
  'SYSTEM_CASCADE',
  'CASE_LIFECYCLE_TRANSITION',
]);
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;

// ─────────────────────────────────────────────────────────────
// CaseInstance lifecycle events + transition table
// ─────────────────────────────────────────────────────────────

export const CaseInstanceEventSchema = z.enum([
  'complete',
  'suspend',
  'resume',
  'terminate',
  'close',
]);
export type CaseInstanceEvent = z.infer<typeof CaseInstanceEventSchema>;

/**
 * Key: `${fromState}:${event}`, value: target CaseInstanceState.
 * Mirrors the per-PlanItem TRANSITION_TABLE but operates at the case-instance
 * level. Engine rejects any (state, event) pair not present here.
 */
export const CASE_INSTANCE_TRANSITION_TABLE: Record<string, CaseInstanceState> = {
  'ACTIVE:complete':    'COMPLETED',
  'ACTIVE:suspend':     'SUSPENDED',
  'ACTIVE:terminate':   'TERMINATED',

  'SUSPENDED:resume':   'ACTIVE',
  'SUSPENDED:terminate':'TERMINATED',

  'COMPLETED:close':    'CLOSED',
  'TERMINATED:close':   'CLOSED',
};

// ─────────────────────────────────────────────────────────────
// Request bodies
// ─────────────────────────────────────────────────────────────

/** POST /case-definitions */
export const CreateCaseDefinitionSchema = z.object({
  name: z.string().min(1),
  targetNamespace: z.string().url(),
  expressionLanguage: z.string().default('FEEL'),
  exporter: z.string().optional(),
  exporterVersion: z.string().optional(),
  jsonDefinition: z.record(z.unknown()),
  /** Optional: fork an existing definition. Pass the id of ANY row in the lineage
   *  (root or any version) — the engine resolves the lineage root automatically. */
  versionOf: z.string().min(1).optional(),
});
export type CreateCaseDefinitionInput = z.infer<typeof CreateCaseDefinitionSchema>;

/** POST /case-definitions/:id/deprecate */
export const DeprecateCaseDefinitionSchema = z.object({
  /** Force deprecation even if non-terminal CaseInstances are pinned to this id. */
  force: z.boolean().optional().default(false),
});
export type DeprecateCaseDefinitionInput = z.infer<typeof DeprecateCaseDefinitionSchema>;

/** POST /feel/evaluate */
export const FeelEvaluateSchema = z.object({
  expression: z.string().min(1),
  context: z.record(z.unknown()).optional().default({}),
});
export type FeelEvaluateInput = z.infer<typeof FeelEvaluateSchema>;

/** POST /cases/:caseId/plan-items/transition-batch */
export const TransitionBatchSchema = z.object({
  transitions: z.array(
    z.object({
      planItemId: z.string().min(1),
      event:      PlanItemEventSchema,
      payload:    z.unknown().optional(),       // pass-through to audit row
    }),
  ).min(1).max(100),                            // hard cap prevents tx-lock abuse
});
export type TransitionBatchInput = z.infer<typeof TransitionBatchSchema>;

/** POST /cases */
export const CreateCaseInstanceSchema = z.object({
  caseDefinitionId: z.string().min(1),
});
export type CreateCaseInstanceInput = z.infer<typeof CreateCaseInstanceSchema>;

/** POST /cases/:caseId/plan-items */
export const CreatePlanItemSchema = z.object({
  elementId: z.string().min(1),
  name: z.string().min(1),
  type: PlanItemTypeSchema,
  parentId: z.string().optional(),
  itemControl: z.record(z.unknown()).optional(),
});
export type CreatePlanItemInput = z.infer<typeof CreatePlanItemSchema>;

/** POST /cases/:caseId/plan-items/:planItemId/transition */
export const TransitionPlanItemSchema = z.object({
  event: PlanItemEventSchema,
  triggeredBy: z.string().default('SYSTEM_ENGINE'),
});
export type TransitionPlanItemInput = z.infer<typeof TransitionPlanItemSchema>;

/** POST /cases/:caseId/case-file-items */
export const CreateCaseFileItemSchema = z.object({
  definitionRef: z.string().min(1),
  multiplicity: CaseFileItemMultiplicitySchema.default('Unspecified'),
  data: z.unknown().optional(),
  parentId: z.string().optional(),
  sourceRefs: z.array(z.string()).optional(),
  targetRefs: z.array(z.string()).optional(),
});
export type CreateCaseFileItemInput = z.infer<typeof CreateCaseFileItemSchema>;

/** PATCH /cases/:caseId/case-file-items/:itemId — partial update */
export const UpdateCaseFileItemSchema = z.object({
  data: z.unknown().optional(),
  parentId: z.string().nullable().optional(),
  sourceRefs: z.array(z.string()).optional(),
  targetRefs: z.array(z.string()).optional(),
});
export type UpdateCaseFileItemInput = z.infer<typeof UpdateCaseFileItemSchema>;

/** PUT /cases/:caseId/case-file-items/:itemId — full data replacement */
export const ReplaceCaseFileItemSchema = z.object({
  data: z.unknown(),
});
export type ReplaceCaseFileItemInput = z.infer<typeof ReplaceCaseFileItemSchema>;

/** POST /cases/:caseId/case-file-items/:itemId/references */
export const AddReferenceSchema = z.object({
  refType: z.enum(['source', 'target']),
  ref: z.string().min(1),
});
export type AddReferenceInput = z.infer<typeof AddReferenceSchema>;

// ─────────────────────────────────────────────────────────────
// State machine transition table (used by PlanItemEngine)
// Key: `${fromState}:${event}`, value: target PlanItemState.
// null fromState represents initial creation (no prior state).
// ─────────────────────────────────────────────────────────────

export const TRANSITION_TABLE: Record<string, PlanItemState> = {
  // initial creation
  'null:create': 'AVAILABLE',

  'AVAILABLE:enable':      'ENABLED',
  'AVAILABLE:start':       'ACTIVE',
  'AVAILABLE:manualStart': 'ACTIVE',
  'AVAILABLE:terminate':   'TERMINATED',
  'AVAILABLE:exit':        'TERMINATED',

  'ENABLED:start':     'ACTIVE',
  'ENABLED:disable':   'DISABLED',
  'ENABLED:terminate': 'TERMINATED',
  'ENABLED:exit':      'TERMINATED',

  'DISABLED:reenable': 'ENABLED',

  'ACTIVE:complete':   'COMPLETED',
  'ACTIVE:fault':      'FAILED',
  'ACTIVE:terminate':  'TERMINATED',
  'ACTIVE:exit':       'TERMINATED',
  'ACTIVE:suspend':    'SUSPENDED',

  'SUSPENDED:resume':  'ACTIVE',

  // Reactivation — re-enter lifecycle from terminal states (CMMN 1.1 §7.4.2)
  'COMPLETED:reactivate': 'AVAILABLE',
  'FAILED:reactivate':    'AVAILABLE',
};

// ─────────────────────────────────────────────────────────────
// Terminal states — used by autoComplete and cascade logic
// ─────────────────────────────────────────────────────────────

export const TERMINAL_STATES: PlanItemState[] = [
  'COMPLETED',
  'TERMINATED',
  'DISABLED',
  'FAILED',
];

// ─────────────────────────────────────────────────────────────
// Tenant CRUD payloads (platform-admin scope)
// ─────────────────────────────────────────────────────────────

/** POST /tenants */
export const CreateTenantSchema = z.object({
  slug: z.string().min(1).regex(/^[a-z0-9-]+$/, 'slug must be lowercase alphanumeric with hyphens'),
  name: z.string().min(1),
  settings: z.record(z.unknown()).optional(),
});
export type CreateTenantInput = z.infer<typeof CreateTenantSchema>;

/** PATCH /tenants/:id — partial update; slug and id immutable */
export const UpdateTenantSchema = z.object({
  name: z.string().min(1).optional(),
  settings: z.record(z.unknown()).optional(),
  active: z.boolean().optional(),
});
export type UpdateTenantInput = z.infer<typeof UpdateTenantSchema>;

// ─────────────────────────────────────────────────────────────
// User CRUD payloads (tenant-scoped)
// ─────────────────────────────────────────────────────────────

/** POST /users */
export const CreateUserSchema = z.object({
  externalId: z.string().min(1),
  email: z.string().email(),
  displayName: z.string().min(1),
  roles: z.array(z.string()).default([]),
});
export type CreateUserInput = z.infer<typeof CreateUserSchema>;

/** PATCH /users/:id — partial update; externalId immutable */
export const UpdateUserSchema = z.object({
  email: z.string().email().optional(),
  displayName: z.string().min(1).optional(),
  roles: z.array(z.string()).optional(),
  active: z.boolean().optional(),
});
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
