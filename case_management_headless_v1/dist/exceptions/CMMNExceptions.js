"use strict";
/**
 * CMMNExceptions — structured domain exception hierarchy for the CMMN engine.
 *
 * Every exception:
 *  - Extends the abstract `CMMNException` base.
 *  - Carries an `httpStatus` hint used by the error handler.
 *  - Carries a machine-readable `code` for client-side handling.
 *  - Carries an optional `context` map with operational metadata
 *    (entity IDs, state names, expression strings, etc.) included
 *    in the structured error response for operational tracking.
 *
 * Exception taxonomy:
 *  ┌── InvalidLifecycleTransitionException  (409) — illegal state machine event
 *  ├── MultiplicityViolationException        (409) — schema constraint breach
 *  ├── ConcurrentModificationException       (409) — optimistic lock failure
 *  ├── SentryEvaluationException             (422) — guard condition parse/eval failure
 *  ├── TenantContextMissingException         (401) — no active execution scope
 *  ├── TenantMismatchException               (404) — cross-tenant access attempt
 *  ├── ResourceNotFoundException             (404) — entity not found
 *  ├── ValidationException                   (400) — request schema violation
 *  └── UnexpectedEngineException             (500) — unclassified internal error
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.UnexpectedEngineException = exports.ValidationException = exports.ResourceNotFoundException = exports.TenantMismatchException = exports.TenantContextMissingException = exports.SentryEvaluationException = exports.ConcurrentModificationException = exports.MultiplicityViolationException = exports.InvalidLifecycleTransitionException = exports.CMMNException = void 0;
// ─────────────────────────────────────────────────────────────
// Base class
// ─────────────────────────────────────────────────────────────
class CMMNException extends Error {
    /**
     * Operational metadata included in error responses.
     * Carry entity IDs, state names, tenant keys, and other
     * context that helps diagnose issues in production.
     */
    context;
    constructor(message, context = {}) {
        super(message);
        this.name = this.constructor.name;
        this.context = context;
        // Fix prototype chain for instanceof checks in transpiled JS
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.CMMNException = CMMNException;
// ─────────────────────────────────────────────────────────────
// 409 — State / Schema Conflicts
// ─────────────────────────────────────────────────────────────
/**
 * Thrown when a lifecycle event is applied to a plan item in a state
 * that does not permit that transition per the CMMN 1.1 §7 transition table.
 *
 * Context fields:
 *  planItemId     — runtime instance ID
 *  elementId      — definition element ID (from jsonDefinition)
 *  elementType    — HUMAN_TASK | STAGE | MILESTONE | etc.
 *  caseInstanceId — parent case instance
 *  currentState   — the state the item was in when the event was rejected
 *  event          — the lifecycle event that was attempted
 */
class InvalidLifecycleTransitionException extends CMMNException {
    httpStatus = 409;
    code = 'INVALID_LIFECYCLE_TRANSITION';
    constructor(params) {
        super(`PlanItem '${params.planItemId}': event '${params.event}' is not a valid ` +
            `transition from state '${params.currentState}'.`, {
            planItemId: params.planItemId,
            elementId: params.elementId ?? null,
            elementType: params.elementType ?? null,
            caseInstanceId: params.caseInstanceId ?? null,
            currentState: params.currentState,
            event: params.event,
        });
    }
}
exports.InvalidLifecycleTransitionException = InvalidLifecycleTransitionException;
/**
 * Thrown when a CaseFileItem mutation violates a CMMN multiplicity constraint.
 *
 * Context fields:
 *  definitionRef  — the CaseFileItem definition reference
 *  multiplicity   — the constraint that was violated
 *  operation      — create | addChild | delete | reparent
 *  caseInstanceId — parent case instance
 *  parentId       — parent item ID (for child operations)
 */
class MultiplicityViolationException extends CMMNException {
    httpStatus = 409;
    code = 'MULTIPLICITY_VIOLATION';
    constructor(params) {
        super(`CaseFileItem '${params.definitionRef}' (multiplicity=${params.multiplicity}, ` +
            `op=${params.operation}): ${params.detail}`, {
            definitionRef: params.definitionRef,
            multiplicity: params.multiplicity,
            operation: params.operation,
            caseInstanceId: params.caseInstanceId ?? null,
            parentId: params.parentId ?? null,
        });
    }
}
exports.MultiplicityViolationException = MultiplicityViolationException;
/**
 * Thrown when a Prisma transaction serialization failure (P2034) or
 * an optimistic concurrency conflict is detected.
 *
 * Context fields:
 *  resourceType  — model name (PlanItemInstance, CaseFileItemInstance, etc.)
 *  resourceId    — ID of the conflicting resource
 */
class ConcurrentModificationException extends CMMNException {
    httpStatus = 409;
    code = 'CONCURRENT_MODIFICATION';
    constructor(resourceType, resourceId) {
        super(`${resourceType} '${resourceId}' was modified concurrently. Retry the operation.`, { resourceType, resourceId });
    }
}
exports.ConcurrentModificationException = ConcurrentModificationException;
// ─────────────────────────────────────────────────────────────
// 422 — Unprocessable Content
// ─────────────────────────────────────────────────────────────
/**
 * Thrown when a sentry guard condition (IfPart) cannot be parsed or
 * evaluated, or when the evaluation pipeline encounters an unexpected error.
 *
 * Context fields:
 *  sentryRef      — sentry definition ID (if available)
 *  expression     — the FEEL expression string that failed
 *  caseInstanceId — parent case instance (if available)
 *  cause          — human-readable parse/eval error
 *  cascadeDepth   — recursion depth at time of failure (if in a cascade)
 */
class SentryEvaluationException extends CMMNException {
    httpStatus = 422;
    code = 'SENTRY_EVALUATION_FAILED';
    constructor(params) {
        super(`Sentry condition '${params.expression}' failed to evaluate: ${params.cause}`, {
            sentryRef: params.sentryRef ?? null,
            expression: params.expression,
            caseInstanceId: params.caseInstanceId ?? null,
            cascadeDepth: params.cascadeDepth ?? 0,
            cause: params.cause,
        });
    }
}
exports.SentryEvaluationException = SentryEvaluationException;
// ─────────────────────────────────────────────────────────────
// 401 — Unauthorized / Context Missing
// ─────────────────────────────────────────────────────────────
/**
 * Thrown when a database operation is attempted outside an active
 * TenantContext.runWith() execution scope.
 *
 * Context fields:
 *  operation  — the DB operation that was blocked (optional)
 *  model      — the Prisma model name (optional)
 */
class TenantContextMissingException extends CMMNException {
    httpStatus = 401;
    code = 'TENANT_CONTEXT_MISSING';
    constructor(params = {}) {
        super('No active tenant execution context. All database operations must run inside a ' +
            'TenantContext.runWith() scope established by the tenantMiddleware.', {
            operation: params.operation ?? null,
            model: params.model ?? null,
        });
    }
}
exports.TenantContextMissingException = TenantContextMissingException;
// ─────────────────────────────────────────────────────────────
// 404 — Not Found / Access Denied
// ─────────────────────────────────────────────────────────────
/**
 * Returns 404 intentionally — do not leak existence of cross-tenant records.
 *
 * Context fields:
 *  resourceType  — model name
 *  resourceId    — attempted resource ID
 */
class TenantMismatchException extends CMMNException {
    httpStatus = 404;
    code = 'RESOURCE_NOT_FOUND';
    constructor(resourceType, resourceId) {
        super(`${resourceType} '${resourceId}' not found.`, { resourceType, resourceId });
    }
}
exports.TenantMismatchException = TenantMismatchException;
/**
 * Context fields:
 *  resourceType  — model name
 *  resourceId    — looked-up ID
 *  tenantId      — active tenant (redacted in non-debug environments)
 */
class ResourceNotFoundException extends CMMNException {
    httpStatus = 404;
    code = 'RESOURCE_NOT_FOUND';
    constructor(resourceType, resourceId, tenantId) {
        super(`${resourceType} '${resourceId}' not found.`, {
            resourceType,
            resourceId,
            // Omit tenantId from context in prod to avoid leaking tenant info
            ...(process.env.NODE_ENV === 'development' ? { tenantId: tenantId ?? null } : {}),
        });
    }
}
exports.ResourceNotFoundException = ResourceNotFoundException;
// ─────────────────────────────────────────────────────────────
// 400 — Bad Request
// ─────────────────────────────────────────────────────────────
/**
 * Thrown when request body validation (Zod) fails or domain-level
 * input rules are violated.
 *
 * Context fields:
 *  field  — the failing field path (if extractable)
 */
class ValidationException extends CMMNException {
    httpStatus = 400;
    code = 'VALIDATION_ERROR';
    constructor(message, field) {
        super(message, field ? { field } : {});
    }
}
exports.ValidationException = ValidationException;
// ─────────────────────────────────────────────────────────────
// 500 — Unexpected Engine Error
// ─────────────────────────────────────────────────────────────
/**
 * Wraps unclassified errors that escape the engine.
 * The wrapping ensures the open transaction is always rolled back
 * (Prisma rolls back automatically when an error propagates out of
 * a `$transaction` callback) and returns a structured error response
 * rather than leaking raw stack traces.
 *
 * Context fields:
 *  originalError  — constructor name of the original error
 *  operation      — the engine method that threw (optional)
 *  caseInstanceId — active case instance (optional)
 */
class UnexpectedEngineException extends CMMNException {
    httpStatus = 500;
    code = 'UNEXPECTED_ENGINE_ERROR';
    constructor(originalError, params = {}) {
        const msg = originalError instanceof Error
            ? originalError.message
            : String(originalError);
        super(`An unexpected engine error occurred: ${msg}`, {
            originalError: originalError instanceof Error
                ? originalError.constructor.name
                : typeof originalError,
            operation: params.operation ?? null,
            caseInstanceId: params.caseInstanceId ?? null,
        });
        // Preserve the original stack trace when available
        if (originalError instanceof Error && originalError.stack) {
            this.stack = originalError.stack;
        }
    }
}
exports.UnexpectedEngineException = UnexpectedEngineException;
