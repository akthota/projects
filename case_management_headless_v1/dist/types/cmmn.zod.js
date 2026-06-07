"use strict";
/**
 * cmmn.zod.ts — Zod runtime type definitions for all CMMN 1.1 engine inputs.
 * Enum values are aligned to the Prisma schema enums.
 * Inferred TypeScript types are re-exported alongside each schema.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TERMINAL_STATES = exports.TRANSITION_TABLE = exports.AddReferenceSchema = exports.ReplaceCaseFileItemSchema = exports.UpdateCaseFileItemSchema = exports.CreateCaseFileItemSchema = exports.TransitionPlanItemSchema = exports.CreatePlanItemSchema = exports.CreateCaseInstanceSchema = exports.CreateCaseDefinitionSchema = exports.AuditEventTypeSchema = exports.CaseFileItemMultiplicitySchema = exports.CaseInstanceStateSchema = exports.PlanItemTypeSchema = exports.PlanItemEventSchema = exports.PlanItemStateSchema = void 0;
const zod_1 = require("zod");
// ─────────────────────────────────────────────────────────────
// Shared enums — must mirror prisma/schema.prisma exactly
// ─────────────────────────────────────────────────────────────
exports.PlanItemStateSchema = zod_1.z.enum([
    'AVAILABLE',
    'ENABLED',
    'ACTIVE',
    'COMPLETED',
    'DISABLED',
    'TERMINATED',
    'SUSPENDED',
    'FAILED',
]);
exports.PlanItemEventSchema = zod_1.z.enum([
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
    'reactivate', // CMMN 1.1 §7.4.2 — re-enter from COMPLETED or FAILED
]);
exports.PlanItemTypeSchema = zod_1.z.enum([
    'HUMAN_TASK',
    'CASE_TASK',
    'PROCESS_TASK',
    'DECISION_TASK',
    'STAGE',
    'MILESTONE',
    'TIMER_EVENT_LISTENER',
    'USER_EVENT_LISTENER',
]);
exports.CaseInstanceStateSchema = zod_1.z.enum([
    'ACTIVE',
    'COMPLETED',
    'TERMINATED',
    'SUSPENDED',
    'CLOSED',
]);
exports.CaseFileItemMultiplicitySchema = zod_1.z.enum([
    'ZeroOrOne',
    'ZeroOrMore',
    'ExactlyOne',
    'OneOrMore',
    'Unspecified',
    'Unknown',
]);
exports.AuditEventTypeSchema = zod_1.z.enum([
    'PLAN_ITEM_TRANSITION',
    'CASE_FILE_ITEM_MUTATION',
    'SENTRY_FIRED',
    'SYSTEM_CASCADE',
]);
// ─────────────────────────────────────────────────────────────
// Request bodies
// ─────────────────────────────────────────────────────────────
/** POST /case-definitions */
exports.CreateCaseDefinitionSchema = zod_1.z.object({
    name: zod_1.z.string().min(1),
    targetNamespace: zod_1.z.string().url(),
    expressionLanguage: zod_1.z.string().default('FEEL'),
    exporter: zod_1.z.string().optional(),
    exporterVersion: zod_1.z.string().optional(),
    jsonDefinition: zod_1.z.record(zod_1.z.unknown()),
});
/** POST /cases */
exports.CreateCaseInstanceSchema = zod_1.z.object({
    caseDefinitionId: zod_1.z.string().min(1),
});
/** POST /cases/:caseId/plan-items */
exports.CreatePlanItemSchema = zod_1.z.object({
    elementId: zod_1.z.string().min(1),
    name: zod_1.z.string().min(1),
    type: exports.PlanItemTypeSchema,
    parentId: zod_1.z.string().optional(),
    itemControl: zod_1.z.record(zod_1.z.unknown()).optional(),
});
/** POST /cases/:caseId/plan-items/:planItemId/transition */
exports.TransitionPlanItemSchema = zod_1.z.object({
    event: exports.PlanItemEventSchema,
    triggeredBy: zod_1.z.string().default('SYSTEM_ENGINE'),
});
/** POST /cases/:caseId/case-file-items */
exports.CreateCaseFileItemSchema = zod_1.z.object({
    definitionRef: zod_1.z.string().min(1),
    multiplicity: exports.CaseFileItemMultiplicitySchema.default('Unspecified'),
    data: zod_1.z.unknown().optional(),
    parentId: zod_1.z.string().optional(),
    sourceRefs: zod_1.z.array(zod_1.z.string()).optional(),
    targetRefs: zod_1.z.array(zod_1.z.string()).optional(),
});
/** PATCH /cases/:caseId/case-file-items/:itemId — partial update */
exports.UpdateCaseFileItemSchema = zod_1.z.object({
    data: zod_1.z.unknown().optional(),
    parentId: zod_1.z.string().nullable().optional(),
    sourceRefs: zod_1.z.array(zod_1.z.string()).optional(),
    targetRefs: zod_1.z.array(zod_1.z.string()).optional(),
});
/** PUT /cases/:caseId/case-file-items/:itemId — full data replacement */
exports.ReplaceCaseFileItemSchema = zod_1.z.object({
    data: zod_1.z.unknown(),
});
/** POST /cases/:caseId/case-file-items/:itemId/references */
exports.AddReferenceSchema = zod_1.z.object({
    refType: zod_1.z.enum(['source', 'target']),
    ref: zod_1.z.string().min(1),
});
// ─────────────────────────────────────────────────────────────
// State machine transition table (used by PlanItemEngine)
// Key: `${fromState}:${event}`, value: target PlanItemState.
// null fromState represents initial creation (no prior state).
// ─────────────────────────────────────────────────────────────
exports.TRANSITION_TABLE = {
    // initial creation
    'null:create': 'AVAILABLE',
    'AVAILABLE:enable': 'ENABLED',
    'AVAILABLE:start': 'ACTIVE',
    'AVAILABLE:manualStart': 'ACTIVE',
    'AVAILABLE:terminate': 'TERMINATED',
    'AVAILABLE:exit': 'TERMINATED',
    'ENABLED:start': 'ACTIVE',
    'ENABLED:disable': 'DISABLED',
    'ENABLED:terminate': 'TERMINATED',
    'ENABLED:exit': 'TERMINATED',
    'DISABLED:reenable': 'ENABLED',
    'ACTIVE:complete': 'COMPLETED',
    'ACTIVE:fault': 'FAILED',
    'ACTIVE:terminate': 'TERMINATED',
    'ACTIVE:exit': 'TERMINATED',
    'ACTIVE:suspend': 'SUSPENDED',
    'SUSPENDED:resume': 'ACTIVE',
    // Reactivation — re-enter lifecycle from terminal states (CMMN 1.1 §7.4.2)
    'COMPLETED:reactivate': 'AVAILABLE',
    'FAILED:reactivate': 'AVAILABLE',
};
// ─────────────────────────────────────────────────────────────
// Terminal states — used by autoComplete and cascade logic
// ─────────────────────────────────────────────────────────────
exports.TERMINAL_STATES = [
    'COMPLETED',
    'TERMINATED',
    'DISABLED',
    'FAILED',
];
