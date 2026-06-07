/**
 * CMMN 1.1 PlanItem Lifecycle State Machine
 *
 * Enforces the state transition table from the CLAUDE.md spec.
 * Throws InvalidTransitionError before any DB write for invalid jumps.
 */

import { InvalidTransitionError } from '../middleware/error';

// ─── Types ────────────────────────────────────────────────────────────────────

export type PlanItemState =
  | 'AVAILABLE' | 'ENABLED' | 'DISABLED'
  | 'ACTIVE' | 'COMPLETED' | 'FAILED'
  | 'TERMINATED' | 'SUSPENDED';

export type PlanItemEvent =
  | 'create' | 'enable' | 'start' | 'manualStart'
  | 'disable' | 'reenable' | 'complete' | 'fault'
  | 'terminate' | 'exit' | 'suspend' | 'resume';

export type CaseInstanceState = 'ACTIVE' | 'COMPLETED' | 'TERMINATED' | 'SUSPENDED';

export type CaseInstanceEvent = 'complete' | 'terminate' | 'suspend' | 'resume';

// ─── PlanItem transition table ────────────────────────────────────────────────
// Maps: fromState → event → toState
// Undefined entries = invalid transition.

const PLAN_ITEM_TRANSITIONS: Partial<
  Record<PlanItemState, Partial<Record<PlanItemEvent, PlanItemState>>>
> = {
  AVAILABLE: {
    enable:      'ENABLED',
    start:       'ACTIVE',
    manualStart: 'ACTIVE',
    terminate:   'TERMINATED',
    exit:        'TERMINATED',
  },
  ENABLED: {
    start:     'ACTIVE',
    disable:   'DISABLED',
    terminate: 'TERMINATED',
    exit:      'TERMINATED',
  },
  DISABLED: {
    reenable:  'ENABLED',
    terminate: 'TERMINATED',
    exit:      'TERMINATED',
  },
  ACTIVE: {
    complete:  'COMPLETED',
    fault:     'FAILED',
    terminate: 'TERMINATED',
    exit:      'TERMINATED',
    suspend:   'SUSPENDED',
  },
  SUSPENDED: {
    resume:    'ACTIVE',
    terminate: 'TERMINATED',
    exit:      'TERMINATED',
  },
  // COMPLETED, FAILED, TERMINATED are terminal — no transitions
};

// ─── CaseInstance transition table ───────────────────────────────────────────

const CASE_TRANSITIONS: Partial<
  Record<CaseInstanceState, Partial<Record<CaseInstanceEvent, CaseInstanceState>>>
> = {
  ACTIVE: {
    complete:  'COMPLETED',
    terminate: 'TERMINATED',
    suspend:   'SUSPENDED',
  },
  SUSPENDED: {
    resume:    'ACTIVE',
    terminate: 'TERMINATED',
  },
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Validates and returns the next PlanItem state for the given event.
 * Throws InvalidTransitionError if the transition is not permitted.
 */
export function applyPlanItemEvent(
  currentState: PlanItemState,
  event: PlanItemEvent
): PlanItemState {
  const transitions = PLAN_ITEM_TRANSITIONS[currentState];
  const nextState = transitions?.[event];

  if (!nextState) {
    throw new InvalidTransitionError(currentState, event);
  }

  return nextState;
}

/**
 * Validates and returns the next CaseInstance state.
 * Throws InvalidTransitionError if not permitted.
 */
export function applyCaseEvent(
  currentState: CaseInstanceState,
  event: CaseInstanceEvent
): CaseInstanceState {
  const transitions = CASE_TRANSITIONS[currentState];
  const nextState = transitions?.[event];

  if (!nextState) {
    throw new InvalidTransitionError(currentState, event);
  }

  return nextState;
}

/**
 * Returns all valid events from the given PlanItem state.
 */
export function validPlanItemEvents(state: PlanItemState): PlanItemEvent[] {
  const transitions = PLAN_ITEM_TRANSITIONS[state];
  if (!transitions) return [];
  return Object.keys(transitions) as PlanItemEvent[];
}

/**
 * Returns true if the PlanItem state is terminal (no further transitions).
 */
export function isPlanItemTerminal(state: PlanItemState): boolean {
  return state === 'COMPLETED' || state === 'FAILED' || state === 'TERMINATED';
}
