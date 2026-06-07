/**
 * cmmn.zod.ts
 *
 * Zod schemas and inferred TypeScript types for all CMMN 1.1 runtime
 * domain objects used by the engine layer.
 *
 * These schemas serve two purposes:
 *  1. Validate inbound API payloads at the controller boundary.
 *  2. Provide canonical TypeScript types throughout the codebase.
 */

import { z } from 'zod';

// ─── Shared Enums ─────────────────────────────────────────────────────────────

export const PlanItemStateSchema = z.enum([
  'AVAILABLE',
  'ENABLED',
  'DISABLED',
  'ACTIVE',
  'COMPLETED',
  'FAILED',
  'TERMINATED',
  'SUSPENDED',
]);
export type PlanItemState = z.infer<typeof PlanItemStateSchema>;

export const PlanItemElementTypeSchema = z.enum([
  'HUMAN_TASK',
  'CASE_TASK',
  'PROCESS_TASK',
  'DECISION_TASK',
  'STAGE',
  'MILESTONE',
  'TIMER_EVENT_LISTENER',
  'USER_EVENT_LISTENER',
]);
export type PlanItemElementType = z.infer<typeof PlanItemElementTypeSchema>;

export const CaseInstanceStateSchema = z.enum([
  'ACTIVE',
  'COMPLETED',
  'TERMINATED',
  'SUSPENDED',
]);
export type CaseInstanceState = z.infer<typeof CaseInstanceStateSchema>;

export const CaseFileItemStateSchema = z.enum([
  'UNDEFINED',
  'AVAILABLE',
  'DISCARDED',
]);
export type CaseFileItemState = z.infer<typeof CaseFileItemStateSchema>;

export const MultiplicitySchema = z.enum([
  'ZeroOrOne',
  'ExactlyOne',
  'ZeroOrMore',
  'OneOrMore',
  'Unspecified',
  'Unknown',
]);
export type Multiplicity = z.infer<typeof MultiplicitySchema>;

export const StandardEventSchema = z.enum([
  'create',
  'enable',
  'manualStart',
  'start',
  'disable',
  'reenable',
  'complete',
  'fault',
  'terminate',
  'exit',
  'suspend',
  'resume',
  'addChild',
  'addReference',
  'removeChild',
  'removeReference',
  'replace',
  'update',
  'delete',
]);
export type StandardEvent = z.infer<typeof StandardEventSchema>;

export const OnPartTypeSchema = z.enum(['PlanItemOnPart', 'CaseFileItemOnPart']);
export type OnPartType = z.infer<typeof OnPartTypeSchema>;

// ─── PlanItem Transition Events ───────────────────────────────────────────────

/**
 * The subset of StandardEvents that are valid PlanItem lifecycle transition
 * triggers. Kept as its own enum to prevent misuse of file-item events.
 */
export const PlanItemEventSchema = z.enum([
  'create',
  'enable',
  'manualStart',
  'start',
  'disable',
  'reenable',
  'complete',
  'fault',
  'terminate',
  'exit',
  'suspend',
  'resume',
]);
export type PlanItemEvent = z.infer<typeof PlanItemEventSchema>;

// ─── Transition Map ───────────────────────────────────────────────────────────

/**
 * Canonical CMMN 1.1 transition table.
 * Key: current state. Value: map of { event → target state }.
 */
export const PLAN_ITEM_TRANSITIONS: Record<
  PlanItemState,
  Partial<Record<PlanItemEvent, PlanItemState>>
> = {
  AVAILABLE: {
    enable: 'ENABLED',
    start: 'ACTIVE',
    manualStart: 'ACTIVE',
    terminate: 'TERMINATED',
    exit: 'TERMINATED',
  },
  ENABLED: {
    start: 'ACTIVE',
    disable: 'DISABLED',
    terminate: 'TERMINATED',
    exit: 'TERMINATED',
  },
  DISABLED: {
    reenable: 'ENABLED',
  },
  ACTIVE: {
    complete: 'COMPLETED',
    fault: 'FAILED',
    terminate: 'TERMINATED',
    exit: 'TERMINATED',
    suspend: 'SUSPENDED',
  },
  SUSPENDED: {
    resume: 'ACTIVE',
    terminate: 'TERMINATED',
    exit: 'TERMINATED',
  },
  // Terminal states — no further transitions.
  COMPLETED: {},
  FAILED: {},
  TERMINATED: {},
};

// ─── Request / Input Schemas ──────────────────────────────────────────────────

export const TransitionPlanItemRequestSchema = z.object({
  event: PlanItemEventSchema,
  triggeredBy: z.string().optional(), // userId override; falls back to JWT sub
});
export type TransitionPlanItemRequest = z.infer<typeof TransitionPlanItemRequestSchema>;

export const CreateCaseInstanceRequestSchema = z.object({
  caseDefinitionId: z.string().uuid(),
  name: z.string().optional(),
  initialData: z.record(z.unknown()).optional(),
});
export type CreateCaseInstanceRequest = z.infer<typeof CreateCaseInstanceRequestSchema>;

export const UpdateCaseFileItemRequestSchema = z.object({
  data: z.unknown(),
  transition: StandardEventSchema.optional(), // e.g. 'update', 'addChild', 'delete'
});
export type UpdateCaseFileItemRequest = z.infer<typeof UpdateCaseFileItemRequestSchema>;

// ─── Runtime Snapshot Types ───────────────────────────────────────────────────

/** Lightweight view returned by the engine after a transition. */
export const PlanItemTransitionResultSchema = z.object({
  planItemId: z.string().uuid(),
  fromState: PlanItemStateSchema,
  toState: PlanItemStateSchema,
  event: PlanItemEventSchema,
  firedSentries: z.array(z.string()), // sentry IDs that fired as a result
});
export type PlanItemTransitionResult = z.infer<typeof PlanItemTransitionResultSchema>;

/** Context bag passed into SentryEvaluator for IfPart evaluation. */
export const SentryEvalContextSchema = z.object({
  caseFileItems: z.record(z.unknown()), // keyed by CaseFileItem name
  planItemStates: z.record(PlanItemStateSchema), // keyed by PlanItem elementId
});
export type SentryEvalContext = z.infer<typeof SentryEvalContextSchema>;
