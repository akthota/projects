/**
 * CMMNExceptions.ts
 * Custom error hierarchy for the CMMN 1.1 engine.
 * All errors carry an HTTP-friendly statusCode for controller-layer mapping.
 */

export class CMMNError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    Error.captureStackTrace(this, this.constructor);
  }
}

// ─── Tenant Isolation ─────────────────────────────────────────────────────────

/** Thrown when a request carries no resolvable tenantId. */
export class TenantContextMissingError extends CMMNError {
  constructor() {
    super('No tenant context found on the current execution thread.', 401);
  }
}

/** Thrown when a record belongs to a different tenant than the caller. */
export class TenantIsolationViolationError extends CMMNError {
  constructor(resourceType: string, resourceId: string) {
    super(
      `Tenant isolation violation: ${resourceType} "${resourceId}" does not belong to the calling tenant.`,
      403,
    );
  }
}

// ─── Case Instance ────────────────────────────────────────────────────────────

export class CaseInstanceNotFoundError extends CMMNError {
  constructor(id: string) {
    super(`CaseInstance "${id}" not found.`, 404);
  }
}

export class CaseDefinitionNotFoundError extends CMMNError {
  constructor(id: string) {
    super(`CaseDefinition "${id}" not found.`, 404);
  }
}

export class InvalidCaseStateTransitionError extends CMMNError {
  constructor(fromState: string, event: string) {
    super(
      `Cannot apply event "${event}" to a case in state "${fromState}".`,
      409,
    );
  }
}

// ─── PlanItem Lifecycle ───────────────────────────────────────────────────────

export class PlanItemNotFoundError extends CMMNError {
  constructor(id: string) {
    super(`PlanItemInstance "${id}" not found.`, 404);
  }
}

/**
 * Thrown before any DB mutation when an attempted lifecycle event is
 * illegal for the current PlanItem state.
 */
export class InvalidPlanItemTransitionError extends CMMNError {
  public readonly planItemId: string;
  public readonly fromState: string;
  public readonly event: string;

  constructor(planItemId: string, fromState: string, event: string) {
    super(
      `Invalid transition on PlanItemInstance "${planItemId}": ` +
        `event "${event}" is not allowed from state "${fromState}".`,
      409,
    );
    this.planItemId = planItemId;
    this.fromState = fromState;
    this.event = event;
  }
}

// ─── CaseFileItem ─────────────────────────────────────────────────────────────

export class CaseFileItemNotFoundError extends CMMNError {
  constructor(id: string) {
    super(`CaseFileItemInstance "${id}" not found.`, 404);
  }
}

export class CaseFileItemMultiplicityError extends CMMNError {
  constructor(name: string, multiplicity: string) {
    super(
      `CaseFileItem "${name}" violates multiplicity constraint "${multiplicity}".`,
      422,
    );
  }
}

// ─── Sentry / Criteria ───────────────────────────────────────────────────────

export class SentryNotFoundError extends CMMNError {
  constructor(id: string) {
    super(`SentryInstance "${id}" not found.`, 404);
  }
}

export class SentryIfPartEvaluationError extends CMMNError {
  constructor(sentryId: string, expression: string, cause: string) {
    super(
      `IfPart expression evaluation failed for sentry "${sentryId}". ` +
        `Expression: [${expression}]. Cause: ${cause}`,
      422,
    );
  }
}

// ─── Definition / Schema ──────────────────────────────────────────────────────

export class InvalidCMMNDefinitionError extends CMMNError {
  constructor(detail: string) {
    super(`Invalid CMMN definition: ${detail}`, 422);
  }
}
