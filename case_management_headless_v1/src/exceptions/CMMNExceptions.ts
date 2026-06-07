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

// ─────────────────────────────────────────────────────────────
// Base class
// ─────────────────────────────────────────────────────────────

export abstract class CMMNException extends Error {
  abstract readonly httpStatus: number;
  abstract readonly code: string;

  /**
   * Operational metadata included in error responses.
   * Carry entity IDs, state names, tenant keys, and other
   * context that helps diagnose issues in production.
   */
  readonly context: Record<string, unknown>;

  constructor(message: string, context: Record<string, unknown> = {}) {
    super(message);
    this.name = this.constructor.name;
    this.context = context;
    // Fix prototype chain for instanceof checks in transpiled JS
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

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
export class InvalidLifecycleTransitionException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'INVALID_LIFECYCLE_TRANSITION';

  constructor(params: {
    planItemId: string;
    elementId?: string;
    elementType?: string;
    caseInstanceId?: string;
    currentState: string;
    event: string;
  }) {
    super(
      `PlanItem '${params.planItemId}': event '${params.event}' is not a valid ` +
      `transition from state '${params.currentState}'.`,
      {
        planItemId:     params.planItemId,
        elementId:      params.elementId ?? null,
        elementType:    params.elementType ?? null,
        caseInstanceId: params.caseInstanceId ?? null,
        currentState:   params.currentState,
        event:          params.event,
      },
    );
  }
}

/**
 * Thrown when a CaseInstance-level lifecycle event is applied from a state
 * that does not permit the transition (per the case-instance transition table).
 *
 * Context fields:
 *  caseInstanceId — runtime instance ID
 *  currentState   — the state the case was in when the event was rejected
 *  event          — the lifecycle event that was attempted
 */
export class InvalidCaseLifecycleTransitionException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'INVALID_CASE_LIFECYCLE_TRANSITION';

  constructor(params: {
    caseInstanceId: string;
    currentState: string;
    event: string;
  }) {
    super(
      `CaseInstance '${params.caseInstanceId}': event '${params.event}' is not a valid ` +
      `transition from state '${params.currentState}'.`,
      {
        caseInstanceId: params.caseInstanceId,
        currentState:   params.currentState,
        event:          params.event,
      },
    );
  }
}

/**
 * Thrown when `complete` is invoked on a CaseInstance that still has required
 * plan items in non-terminal states.
 *
 * Context fields:
 *  caseInstanceId    — runtime instance ID
 *  openRequiredItems — array of {id, elementId, state} for the blocking items
 */
export class CaseHasActiveRequiredItemsException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'CASE_HAS_ACTIVE_REQUIRED_ITEMS';

  constructor(params: {
    caseInstanceId: string;
    openRequiredItems: Array<{ id: string; elementId: string; state: string }>;
  }) {
    super(
      `CaseInstance '${params.caseInstanceId}' cannot complete: ${params.openRequiredItems.length} ` +
      `required plan item(s) are still in non-terminal states.`,
      {
        caseInstanceId:    params.caseInstanceId,
        openRequiredItems: params.openRequiredItems,
      },
    );
  }
}

/**
 * Thrown when POST /case-definitions is called with a name that already exists
 * in the tenant but without an explicit `versionOf` to indicate forking intent.
 * Forces the caller to either pick a different name or supply versionOf.
 *
 * Context fields:
 *  tenantId — active tenant
 *  name     — the colliding definition name
 *  existingVersions — array of {id, version} for the existing lineage
 */
export class DefinitionNameExistsException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'DEFINITION_NAME_EXISTS';

  constructor(params: {
    tenantId: string;
    name: string;
    existingVersions: Array<{ id: string; version: number }>;
  }) {
    super(
      `CaseDefinition name '${params.name}' already exists in this tenant. ` +
      `Supply 'versionOf' to fork an existing lineage, or choose a different name.`,
      {
        tenantId: params.tenantId,
        name: params.name,
        existingVersions: params.existingVersions,
      },
    );
  }
}

/**
 * Thrown when POST /cases targets a CaseDefinition marked `deprecated=true`.
 * The deprecated definition's existing instances continue running; only new
 * instance creation is blocked.
 *
 * Context fields:
 *  caseDefinitionId — the deprecated definition id
 *  name             — the definition name (for operator-friendly messages)
 *  version          — the deprecated version number
 */
export class DefinitionDeprecatedException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'DEFINITION_DEPRECATED';

  constructor(params: {
    caseDefinitionId: string;
    name: string;
    version: number;
  }) {
    super(
      `CaseDefinition '${params.name}' v${params.version} (${params.caseDefinitionId}) is deprecated. ` +
      `New CaseInstances cannot be created against it.`,
      {
        caseDefinitionId: params.caseDefinitionId,
        name: params.name,
        version: params.version,
      },
    );
  }
}

/**
 * Thrown when POST /case-definitions/:id/deprecate is called without
 * `force=true` and the definition still has non-terminal CaseInstance rows
 * pinned to it.
 *
 * Context fields:
 *  caseDefinitionId   — the definition id
 *  activeInstanceCount — number of non-terminal instances still pinned
 */
export class DefinitionHasActiveInstancesException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'DEFINITION_HAS_ACTIVE_INSTANCES';

  constructor(params: {
    caseDefinitionId: string;
    activeInstanceCount: number;
  }) {
    super(
      `CaseDefinition '${params.caseDefinitionId}' cannot be deprecated: ` +
      `${params.activeInstanceCount} non-terminal CaseInstance(s) still pinned to it. ` +
      `Pass {force:true} to deprecate anyway (existing instances continue running).`,
      {
        caseDefinitionId: params.caseDefinitionId,
        activeInstanceCount: params.activeInstanceCount,
      },
    );
  }
}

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
export class MultiplicityViolationException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'MULTIPLICITY_VIOLATION';

  constructor(params: {
    definitionRef: string;
    multiplicity: string;
    operation: string;
    detail: string;
    caseInstanceId?: string;
    parentId?: string;
  }) {
    super(
      `CaseFileItem '${params.definitionRef}' (multiplicity=${params.multiplicity}, ` +
      `op=${params.operation}): ${params.detail}`,
      {
        definitionRef:  params.definitionRef,
        multiplicity:   params.multiplicity,
        operation:      params.operation,
        caseInstanceId: params.caseInstanceId ?? null,
        parentId:       params.parentId ?? null,
      },
    );
  }
}

/**
 * Thrown when a Prisma transaction serialization failure (P2034) or
 * an optimistic concurrency conflict is detected.
 *
 * Context fields:
 *  resourceType  — model name (PlanItemInstance, CaseFileItemInstance, etc.)
 *  resourceId    — ID of the conflicting resource
 */
export class ConcurrentModificationException extends CMMNException {
  readonly httpStatus = 409;
  readonly code = 'CONCURRENT_MODIFICATION';

  constructor(resourceType: string, resourceId: string) {
    super(
      `${resourceType} '${resourceId}' was modified concurrently. Retry the operation.`,
      { resourceType, resourceId },
    );
  }
}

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
export class SentryEvaluationException extends CMMNException {
  readonly httpStatus = 422;
  readonly code = 'SENTRY_EVALUATION_FAILED';

  constructor(params: {
    expression: string;
    cause: string;
    sentryRef?: string;
    caseInstanceId?: string;
    cascadeDepth?: number;
  }) {
    super(
      `Sentry condition '${params.expression}' failed to evaluate: ${params.cause}`,
      {
        sentryRef:      params.sentryRef ?? null,
        expression:     params.expression,
        caseInstanceId: params.caseInstanceId ?? null,
        cascadeDepth:   params.cascadeDepth ?? 0,
        cause:          params.cause,
      },
    );
  }
}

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
export class TenantContextMissingException extends CMMNException {
  readonly httpStatus = 401;
  readonly code = 'TENANT_CONTEXT_MISSING';

  constructor(params: { operation?: string; model?: string } = {}) {
    super(
      'No active tenant execution context. All database operations must run inside a ' +
      'TenantContext.runWith() scope established by the tenantMiddleware.',
      {
        operation: params.operation ?? null,
        model:     params.model ?? null,
      },
    );
  }
}

// ─────────────────────────────────────────────────────────────
// 403 — Forbidden (authenticated but lacks required role)
// ─────────────────────────────────────────────────────────────

/**
 * Thrown when an authenticated caller lacks a role required for the route.
 * Distinct from TenantContextMissingException (401, no scope) and
 * TenantMismatchException (404, cross-tenant access).
 *
 * Context fields:
 *  requiredRole  — the role the route demanded
 *  actualRoles   — the roles the caller actually had (for ops debugging)
 */
export class ForbiddenException extends CMMNException {
  readonly httpStatus = 403;
  readonly code = 'FORBIDDEN';

  constructor(requiredRole: string, actualRoles: string[] = []) {
    super(
      `Caller lacks required role '${requiredRole}'.`,
      { requiredRole, actualRoles },
    );
  }
}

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
export class TenantMismatchException extends CMMNException {
  readonly httpStatus = 404;
  readonly code = 'RESOURCE_NOT_FOUND';

  constructor(resourceType: string, resourceId: string) {
    super(
      `${resourceType} '${resourceId}' not found.`,
      { resourceType, resourceId },
    );
  }
}

/**
 * Context fields:
 *  resourceType  — model name
 *  resourceId    — looked-up ID
 *  tenantId      — active tenant (redacted in non-debug environments)
 */
export class ResourceNotFoundException extends CMMNException {
  readonly httpStatus = 404;
  readonly code = 'RESOURCE_NOT_FOUND';

  constructor(resourceType: string, resourceId: string, tenantId?: string) {
    super(
      `${resourceType} '${resourceId}' not found.`,
      {
        resourceType,
        resourceId,
        // Omit tenantId from context in prod to avoid leaking tenant info
        ...(process.env.NODE_ENV === 'development' ? { tenantId: tenantId ?? null } : {}),
      },
    );
  }
}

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
export class ValidationException extends CMMNException {
  readonly httpStatus = 400;
  readonly code = 'VALIDATION_ERROR';

  constructor(message: string, field?: string) {
    super(message, field ? { field } : {});
  }
}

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
export class UnexpectedEngineException extends CMMNException {
  readonly httpStatus = 500;
  readonly code = 'UNEXPECTED_ENGINE_ERROR';

  constructor(
    originalError: unknown,
    params: { operation?: string; caseInstanceId?: string } = {},
  ) {
    const msg =
      originalError instanceof Error
        ? originalError.message
        : String(originalError);

    super(
      `An unexpected engine error occurred: ${msg}`,
      {
        originalError:
          originalError instanceof Error
            ? originalError.constructor.name
            : typeof originalError,
        operation:      params.operation ?? null,
        caseInstanceId: params.caseInstanceId ?? null,
      },
    );

    // Preserve the original stack trace when available
    if (originalError instanceof Error && originalError.stack) {
      this.stack = originalError.stack;
    }
  }
}
