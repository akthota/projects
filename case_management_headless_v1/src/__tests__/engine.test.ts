/**
 * engine.test.ts — Unit tests for the CMMN 1.1 engine core.
 *
 * Tests cover:
 *  1. TRANSITION_TABLE — completeness and correctness
 *  2. PlanItemEngine — state machine validation, audit log writes
 *  3. SentryEvaluator — condition (IfPart) evaluation
 *  4. Exception hierarchy — HTTP status codes, error codes, context fields
 *
 * All Prisma interactions are mocked via jest.fn() — no real DB required.
 */

import {
  InvalidLifecycleTransitionException,
  ResourceNotFoundException,
  MultiplicityViolationException,
  SentryEvaluationException,
  TenantContextMissingException,
  ConcurrentModificationException,
  UnexpectedEngineException,
  InvalidCaseLifecycleTransitionException,
  CaseHasActiveRequiredItemsException,
  ForbiddenException,
  DefinitionNameExistsException,
  DefinitionDeprecatedException,
  DefinitionHasActiveInstancesException,
} from '../exceptions/CMMNExceptions';
import {
  TRANSITION_TABLE,
  TERMINAL_STATES,
  CASE_INSTANCE_TRANSITION_TABLE,
} from '../types/cmmn.zod';
import { SentryEvaluator } from '../core/SentryEvaluator';
import { PlanItemEngine } from '../core/PlanItemEngine';
import { CaseInstanceEngine } from '../core/CaseInstanceEngine';
import { TenantContext } from '../context/TenantContext';

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

function makePrismaMock() {
  const caseAuditLog = { create: jest.fn().mockResolvedValue({}) };
  const planItemInstance = {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
  };
  const caseInstance = { findFirst: jest.fn() };
  const caseFileItemInstance = {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  const sentryPartState = {
    upsert: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const $transaction = jest.fn(async (fn: (tx: any) => Promise<unknown>) =>
    fn({ planItemInstance, caseAuditLog, caseInstance, caseFileItemInstance, sentryPartState }),
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { planItemInstance, caseAuditLog, caseInstance, caseFileItemInstance, sentryPartState, $transaction } as any;
}

function withTenant<T>(tenantId: string, fn: () => Promise<T>, userId = 'test-user'): Promise<T> {
  // TenantContext.runWith() since session 3 rename
  const { TenantContext } = require('../context/TenantContext') as {
    TenantContext: { runWith: <R>(id: string, fn: () => R, uid: string) => R };
  };
  return TenantContext.runWith(tenantId, fn, userId);
}

// ─────────────────────────────────────────────────────────────
// 1. TRANSITION TABLE
// ─────────────────────────────────────────────────────────────

describe('TRANSITION_TABLE', () => {
  test('covers all documented CMMN 1.1 transitions', () => {
    const expectedKeys = [
      'null:create',
      'AVAILABLE:enable', 'AVAILABLE:start', 'AVAILABLE:manualStart',
      'AVAILABLE:terminate', 'AVAILABLE:exit',
      'ENABLED:start', 'ENABLED:disable', 'ENABLED:terminate', 'ENABLED:exit',
      'DISABLED:reenable',
      'ACTIVE:complete', 'ACTIVE:fault', 'ACTIVE:terminate', 'ACTIVE:exit', 'ACTIVE:suspend',
      'SUSPENDED:resume',
      'COMPLETED:reactivate', 'FAILED:reactivate',
    ];
    for (const key of expectedKeys) {
      expect(TRANSITION_TABLE).toHaveProperty(key);
    }
  });

  test('AVAILABLE:enable → ENABLED', () => expect(TRANSITION_TABLE['AVAILABLE:enable']).toBe('ENABLED'));
  test('ACTIVE:complete → COMPLETED', () => expect(TRANSITION_TABLE['ACTIVE:complete']).toBe('COMPLETED'));
  test('DISABLED:reenable → ENABLED', () => expect(TRANSITION_TABLE['DISABLED:reenable']).toBe('ENABLED'));
  test('SUSPENDED:resume → ACTIVE', () => expect(TRANSITION_TABLE['SUSPENDED:resume']).toBe('ACTIVE'));
  test('ACTIVE:fault → FAILED', () => expect(TRANSITION_TABLE['ACTIVE:fault']).toBe('FAILED'));
  test('COMPLETED:reactivate → AVAILABLE', () => expect(TRANSITION_TABLE['COMPLETED:reactivate']).toBe('AVAILABLE'));
  test('FAILED:reactivate → AVAILABLE', () => expect(TRANSITION_TABLE['FAILED:reactivate']).toBe('AVAILABLE'));

  test('TERMINAL_STATES includes DISABLED', () => {
    expect(TERMINAL_STATES).toContain('DISABLED');
    expect(TERMINAL_STATES).toContain('COMPLETED');
    expect(TERMINAL_STATES).toContain('TERMINATED');
    expect(TERMINAL_STATES).toContain('FAILED');
  });
});

// ─────────────────────────────────────────────────────────────
// 2. PlanItemEngine
// ─────────────────────────────────────────────────────────────

describe('PlanItemEngine.transition', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let sentryEvaluator: SentryEvaluator;
  let engine: PlanItemEngine;

  beforeEach(() => {
    prisma = makePrismaMock();
    sentryEvaluator = new SentryEvaluator(prisma);
    // Stub the within-tx evaluation methods — no real DB in unit tests
    jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
    engine = new PlanItemEngine(prisma, sentryEvaluator);
  });

  test('throws ResourceNotFoundException when plan item not found', async () => {
    prisma.planItemInstance.findFirst.mockResolvedValue(null);
    await expect(
      withTenant('t1', () => engine.transition('missing-id', 'start')),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  test('throws InvalidLifecycleTransitionException for illegal event', async () => {
    prisma.planItemInstance.findFirst.mockResolvedValue({
      id: 'p1', tenantId: 't1', state: 'COMPLETED',
      caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
    });
    await expect(
      withTenant('t1', () => engine.transition('p1', 'start')),
    ).rejects.toBeInstanceOf(InvalidLifecycleTransitionException);
  });

  test('succeeds for AVAILABLE → ACTIVE (start)', async () => {
    const planItem = {
      id: 'p1', tenantId: 't1', state: 'AVAILABLE',
      caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
    };
    prisma.planItemInstance.findFirst.mockResolvedValue(planItem);

    const updatedItem = { ...planItem, state: 'ACTIVE' };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          findFirst: jest.fn().mockResolvedValue(planItem),
          update: jest.fn().mockResolvedValue(updatedItem),
        },
        caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    const result = await withTenant('t1', () => engine.transition('p1', 'start'));
    expect(result.state).toBe('ACTIVE');
  });

  test('writes PLAN_ITEM_TRANSITION audit log with correct fields', async () => {
    const planItem = {
      id: 'p1', tenantId: 't1', state: 'AVAILABLE',
      caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
    };
    prisma.planItemInstance.findFirst.mockResolvedValue(planItem);

    const auditCreate = jest.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          findFirst: jest.fn().mockResolvedValue(planItem),
          update: jest.fn().mockResolvedValue({ ...planItem, state: 'ACTIVE' }),
        },
        caseAuditLog: { create: auditCreate },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    await withTenant('t1', () => engine.transition('p1', 'start'));

    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'PLAN_ITEM_TRANSITION',
          action: 'start',
          oldState: 'AVAILABLE',
          newState: 'ACTIVE',
        }),
      }),
    );
  });

  test('calls sentryEvaluator.evaluateOnPlanItemTransition inside tx', async () => {
    const planItem = {
      id: 'p1', tenantId: 't1', state: 'AVAILABLE',
      caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
    };
    prisma.planItemInstance.findFirst.mockResolvedValue(planItem);

    const mockTx = {
      planItemInstance: {
        findFirst: jest.fn().mockResolvedValue(planItem),
        update: jest.fn().mockResolvedValue({ ...planItem, state: 'ACTIVE' }),
      },
      caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
      sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
      caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) => fn(mockTx));

    await withTenant('t1', () => engine.transition('p1', 'start'));

    // The sentry evaluator should be called with the tx client (first arg)
    expect(sentryEvaluator.evaluateOnPlanItemTransition).toHaveBeenCalledWith(
      mockTx,   // tx passed in
      'elem1',  // elementId
      'start',  // event
      'c1',     // caseInstanceId
      't1',     // tenantId
      0,        // depth
    );
  });
});

// ─────────────────────────────────────────────────────────────
// 3. SentryEvaluator — condition evaluation
// ─────────────────────────────────────────────────────────────

describe('SentryEvaluator.evaluateCondition', () => {
  let evaluator: SentryEvaluator;

  beforeEach(() => {
    evaluator = new SentryEvaluator(makePrismaMock());
  });

  test('evaluates simple true expression', () => expect(evaluator.evaluateCondition('1 == 1', {})).toBe(true));
  test('evaluates simple false expression', () => expect(evaluator.evaluateCondition('1 == 2', {})).toBe(false));

  test('evaluates with variable substitution', () => {
    expect(evaluator.evaluateCondition('amount > 100', { amount: 200 })).toBe(true);
    expect(evaluator.evaluateCondition('amount > 100', { amount: 50 })).toBe(false);
  });

  test('evaluates compound AND expression', () => {
    expect(evaluator.evaluateCondition('approved == 1 and amount > 0', { approved: 1, amount: 500 })).toBe(true);
  });

  test('throws SentryEvaluationException for invalid syntax', () => {
    expect(() => evaluator.evaluateCondition('???invalid???', {})).toThrow(SentryEvaluationException);
  });

  test('SentryEvaluationException carries expression in context', () => {
    let caught: SentryEvaluationException | null = null;
    try { evaluator.evaluateCondition('???', {}); } catch (e) { caught = e as SentryEvaluationException; }
    expect(caught).not.toBeNull();
    expect(caught?.context['expression']).toBe('???');
    expect(caught?.context['cause']).toBeTruthy();
  });

  test('numeric non-zero is truthy', () => expect(evaluator.evaluateCondition('42', {})).toBe(true));
  test('numeric zero is falsy', () => expect(evaluator.evaluateCondition('0', {})).toBe(false));

  // ── Security boundary (jsep allow-list walker) ──────────────
  // These would have been exploitable under expr-eval. The custom AST walker
  // rejects them by node type or operator before any code runs.

  test('rejects function calls (CallExpression)', () => {
    expect(() => evaluator.evaluateCondition('toString()', {})).toThrow(SentryEvaluationException);
  });

  test('rejects member access (MemberExpression) — closes __proto__ chain', () => {
    expect(() => evaluator.evaluateCondition('foo.bar', { foo: { bar: 1 } })).toThrow(SentryEvaluationException);
    expect(() => evaluator.evaluateCondition('a.__proto__', {})).toThrow(SentryEvaluationException);
  });

  test('rejects array literals', () => {
    expect(() => evaluator.evaluateCondition('[1, 2, 3]', {})).toThrow(SentryEvaluationException);
  });

  test('identifier lookup does not traverse prototype chain', () => {
    // `toString` exists on Object.prototype; the hasOwn guard must return undefined.
    expect(evaluator.evaluateCondition('toString == 1', {})).toBe(false);
    // Comparing undefined identifier loosely to null returns true (JS semantics);
    // important is that we don't return Object.prototype.toString itself.
    expect(evaluator.evaluateCondition('toString == null', {})).toBe(true);
  });

  test('supports `not` keyword unary operator', () => {
    expect(evaluator.evaluateCondition('not 0', {})).toBe(true);
    expect(evaluator.evaluateCondition('not 1', {})).toBe(false);
  });

  test('supports `or` keyword binary operator with short-circuit', () => {
    expect(evaluator.evaluateCondition('1 == 1 or 1 == 2', {})).toBe(true);
    expect(evaluator.evaluateCondition('1 == 2 or 1 == 3', {})).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────
// 4. Exception hierarchy — status, codes, context fields
// ─────────────────────────────────────────────────────────────

describe('InvalidLifecycleTransitionException', () => {
  test('httpStatus 409, code INVALID_LIFECYCLE_TRANSITION', () => {
    const err = new InvalidLifecycleTransitionException({
      planItemId: 'p1', currentState: 'COMPLETED', event: 'start',
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('INVALID_LIFECYCLE_TRANSITION');
  });

  test('context contains planItemId, currentState, event', () => {
    const err = new InvalidLifecycleTransitionException({
      planItemId: 'p1', elementId: 'elem1', elementType: 'HUMAN_TASK',
      caseInstanceId: 'c1', currentState: 'COMPLETED', event: 'start',
    });
    expect(err.context['planItemId']).toBe('p1');
    expect(err.context['elementId']).toBe('elem1');
    expect(err.context['elementType']).toBe('HUMAN_TASK');
    expect(err.context['caseInstanceId']).toBe('c1');
    expect(err.context['currentState']).toBe('COMPLETED');
    expect(err.context['event']).toBe('start');
  });

  test('message describes the failed transition', () => {
    const err = new InvalidLifecycleTransitionException({
      planItemId: 'p42', currentState: 'SUSPENDED', event: 'complete',
    });
    expect(err.message).toContain('SUSPENDED');
    expect(err.message).toContain('complete');
  });
});

describe('MultiplicityViolationException', () => {
  test('httpStatus 409, code MULTIPLICITY_VIOLATION', () => {
    const err = new MultiplicityViolationException({
      definitionRef: 'doc', multiplicity: 'ZeroOrOne', operation: 'create', detail: 'duplicate',
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('MULTIPLICITY_VIOLATION');
  });

  test('context contains all params', () => {
    const err = new MultiplicityViolationException({
      definitionRef: 'doc', multiplicity: 'ZeroOrOne', operation: 'create',
      detail: 'duplicate', caseInstanceId: 'c1', parentId: 'p1',
    });
    expect(err.context['definitionRef']).toBe('doc');
    expect(err.context['multiplicity']).toBe('ZeroOrOne');
    expect(err.context['operation']).toBe('create');
    expect(err.context['caseInstanceId']).toBe('c1');
    expect(err.context['parentId']).toBe('p1');
  });

  test('ExactlyOne delete carries correct context', () => {
    const err = new MultiplicityViolationException({
      definitionRef: 'contract', multiplicity: 'ExactlyOne',
      operation: 'delete', detail: 'ExactlyOne items cannot be deleted.',
    });
    expect(err.context['multiplicity']).toBe('ExactlyOne');
    expect(err.context['operation']).toBe('delete');
  });
});

describe('SentryEvaluationException', () => {
  test('httpStatus 422, code SENTRY_EVALUATION_FAILED', () => {
    const err = new SentryEvaluationException({ expression: 'x ?? y', cause: 'unknown op' });
    expect(err.httpStatus).toBe(422);
    expect(err.code).toBe('SENTRY_EVALUATION_FAILED');
  });

  test('context includes sentryRef and cascadeDepth', () => {
    const err = new SentryEvaluationException({
      expression: 'foo > 0', cause: 'parse fail',
      sentryRef: 's1', caseInstanceId: 'c1', cascadeDepth: 3,
    });
    expect(err.context['sentryRef']).toBe('s1');
    expect(err.context['caseInstanceId']).toBe('c1');
    expect(err.context['cascadeDepth']).toBe(3);
  });
});

describe('TenantContextMissingException', () => {
  test('httpStatus 401, code TENANT_CONTEXT_MISSING', () => {
    const err = new TenantContextMissingException();
    expect(err.httpStatus).toBe(401);
    expect(err.code).toBe('TENANT_CONTEXT_MISSING');
  });

  test('context carries operation and model when provided', () => {
    const err = new TenantContextMissingException({ operation: 'create', model: 'PlanItemInstance' });
    expect(err.context['operation']).toBe('create');
    expect(err.context['model']).toBe('PlanItemInstance');
  });
});

describe('ConcurrentModificationException', () => {
  test('httpStatus 409, code CONCURRENT_MODIFICATION', () => {
    const err = new ConcurrentModificationException('PlanItemInstance', 'p1');
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('CONCURRENT_MODIFICATION');
    expect(err.context['resourceType']).toBe('PlanItemInstance');
    expect(err.context['resourceId']).toBe('p1');
  });
});

describe('UnexpectedEngineException', () => {
  test('httpStatus 500, code UNEXPECTED_ENGINE_ERROR', () => {
    const original = new Error('something broke');
    const err = new UnexpectedEngineException(original, { operation: 'transition' });
    expect(err.httpStatus).toBe(500);
    expect(err.code).toBe('UNEXPECTED_ENGINE_ERROR');
    expect(err.context['originalError']).toBe('Error');
    expect(err.context['operation']).toBe('transition');
  });

  test('preserves original stack trace', () => {
    const original = new Error('root cause');
    const err = new UnexpectedEngineException(original);
    expect(err.stack).toBe(original.stack);
  });

  test('handles non-Error throwables', () => {
    const err = new UnexpectedEngineException('string error');
    expect(err.context['originalError']).toBe('string');
    expect(err.message).toContain('string error');
  });
});

describe('ResourceNotFoundException', () => {
  test('httpStatus 404, code RESOURCE_NOT_FOUND', () => {
    const err = new ResourceNotFoundException('PlanItemInstance', 'p1');
    expect(err.httpStatus).toBe(404);
    expect(err.code).toBe('RESOURCE_NOT_FOUND');
    expect(err.context['resourceType']).toBe('PlanItemInstance');
    expect(err.context['resourceId']).toBe('p1');
  });
});

// ─────────────────────────────────────────────────────────────
// 5. Validation Matrix (CLAUDE.md §7)
// ─────────────────────────────────────────────────────────────

describe('Validation Matrix §7.1 — Strict Multi-Tenant Partitioning', () => {
  test('Tenant_B cannot read or transition a PlanItem inserted under Tenant_A', async () => {
    const prisma = makePrismaMock();
    const sentryEvaluator = new SentryEvaluator(prisma);
    jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
    const engine = new PlanItemEngine(prisma, sentryEvaluator);

    const tenantA_item = {
      id: 'p1', tenantId: 't_A', state: 'AVAILABLE',
      caseInstanceId: 'c1', elementId: 'elem1',
      parentId: null, type: 'HUMAN_TASK', itemControl: null,
    };

    // Engine queries always include tenantId in the where clause.
    // The mock only returns the row when the query tenant matches the row's tenant.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.planItemInstance.findFirst.mockImplementation((args: any) =>
      Promise.resolve(args.where.tenantId === 't_A' ? tenantA_item : null),
    );

    // Sanity: Tenant_A can read it.
    const readByA = await withTenant('t_A', () => engine.getPlanItem('p1'));
    expect(readByA.tenantId).toBe('t_A');

    // Tenant_B read → 404
    await expect(
      withTenant('t_B', () => engine.getPlanItem('p1')),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);

    // Tenant_B transition → 404 (security boundary returns not-found, not access-denied)
    await expect(
      withTenant('t_B', () => engine.transition('p1', 'start')),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });
});

describe('Validation Matrix §7.2 — Deterministic Multi-Part Sentry AND Semantics', () => {
  test('sentry with two OnParts only fires after both onParts satisfied', async () => {
    const prisma = makePrismaMock();
    const evaluator = new SentryEvaluator(prisma);
    const transitionFn = jest.fn().mockResolvedValue(undefined);
    evaluator.setPlanItemTransition(transitionFn);

    const sentryDef = {
      id: 's1',
      criteriaType: 'EntryCriteria',
      planItemId: 'targetElem',
      onParts: [
        { id: 'op1', type: 'PlanItemOnPart', sourceRef: 'task1', standardEvent: 'complete' },
        { id: 'op2', type: 'PlanItemOnPart', sourceRef: 'task2', standardEvent: 'complete' },
      ],
    };

    const sentryPartState = {
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest.fn(),
    };
    const tx = {
      sentryPartState,
      caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
      planItemInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pTarget', state: 'AVAILABLE', itemControl: null,
        }),
      },
      caseInstance: {
        findFirst: jest.fn().mockResolvedValue({
          definition: { jsonDefinition: { sentries: [sentryDef], planItems: [] } },
        }),
      },
      caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
    };

    // ── First trigger: Task 1 complete — only op1 satisfied
    sentryPartState.findMany.mockResolvedValueOnce([
      { partId: 'op1', isSatisfied: true },
    ]);
    await withTenant('t1', () =>
      evaluator.evaluateOnPlanItemTransition(tx, 'task1', 'complete', 'c1', 't1', 0),
    );
    expect(transitionFn).not.toHaveBeenCalled();

    // ── Second trigger: Task 2 complete — both op1 and op2 satisfied
    sentryPartState.findMany.mockResolvedValueOnce([
      { partId: 'op1', isSatisfied: true },
      { partId: 'op2', isSatisfied: true },
    ]);
    await withTenant('t1', () =>
      evaluator.evaluateOnPlanItemTransition(tx, 'task2', 'complete', 'c1', 't1', 0),
    );

    // Target plan item transitioned via injected callback at depth+1, within same tx.
    expect(transitionFn).toHaveBeenCalledTimes(1);
    expect(transitionFn).toHaveBeenCalledWith(tx, 'pTarget', 'start', 1);
  });
});

describe('Validation Matrix §7.3 — Automated Stage AutoComplete Cascade', () => {
  test('parent STAGE auto-completes when last required child completes', async () => {
    const prisma = makePrismaMock();
    const sentryEvaluator = new SentryEvaluator(prisma);
    jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
    const engine = new PlanItemEngine(prisma, sentryEvaluator);

    const childItem = {
      id: 'child1', tenantId: 't1', state: 'ACTIVE',
      caseInstanceId: 'c1', elementId: 'eChild1',
      parentId: 'stage1', type: 'HUMAN_TASK',
      itemControl: { required: true },
    };
    const stageItem = {
      id: 'stage1', tenantId: 't1', state: 'ACTIVE',
      caseInstanceId: 'c1', elementId: 'eStage', parentId: null,
      type: 'STAGE', itemControl: { autoComplete: true },
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.planItemInstance.findFirst.mockImplementation((args: any) => {
      if (args.where.id === 'child1') return Promise.resolve(childItem);
      if (args.where.id === 'stage1') return Promise.resolve(stageItem);
      return Promise.resolve(null);
    });

    // After child1 completes, listing children returns the now-COMPLETED child only.
    prisma.planItemInstance.findMany.mockResolvedValue([
      { ...childItem, state: 'COMPLETED' },
    ]);

    // tx mock — supports lookups for both child and stage so the recursive
    // engine.transition('stage1', 'complete', ...) inside checkAutoComplete also succeeds.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          findFirst: jest.fn().mockImplementation((args: any) => {
            if (args.where.id === 'child1') return Promise.resolve(childItem);
            if (args.where.id === 'stage1') return Promise.resolve(stageItem);
            return Promise.resolve(null);
          }),
          update: jest.fn().mockImplementation(({ data }: { data: { state: string } }) =>
            Promise.resolve({ ...childItem, state: data.state }),
          ),
        },
        caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    const transitionSpy = jest.spyOn(engine, 'transition');

    await withTenant('t1', () => engine.transition('child1', 'complete'));

    // Cascade assertion: parent stage was auto-transitioned with 'complete' by SYSTEM_ENGINE
    expect(transitionSpy).toHaveBeenCalledWith('stage1', 'complete', 'SYSTEM_ENGINE');
  });
});

describe('Validation Matrix §7.4 — Transactional Audit Logging Integrity', () => {
  test('ExitCriterion firing writes SENTRY_FIRED + SYSTEM_CASCADE entries within tx', async () => {
    const prisma = makePrismaMock();
    const evaluator = new SentryEvaluator(prisma);
    const transitionFn = jest.fn().mockResolvedValue(undefined);
    evaluator.setPlanItemTransition(transitionFn);

    const sentryDef = {
      id: 'sExit',
      criteriaType: 'ExitCriteria',
      planItemId: 'targetElem',
      onParts: [
        { id: 'op1', type: 'PlanItemOnPart', sourceRef: 'trigger', standardEvent: 'complete' },
      ],
    };

    const auditCreate = jest.fn().mockResolvedValue({});
    const tx = {
      sentryPartState: {
        upsert: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([{ partId: 'op1', isSatisfied: true }]),
      },
      caseAuditLog: { create: auditCreate },
      planItemInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pTarget', state: 'ACTIVE', itemControl: null,
        }),
      },
      caseInstance: {
        findFirst: jest.fn().mockResolvedValue({
          definition: { jsonDefinition: { sentries: [sentryDef], planItems: [] } },
        }),
      },
      caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
    };

    await withTenant('t1', () =>
      evaluator.evaluateOnPlanItemTransition(tx, 'trigger', 'complete', 'c1', 't1', 0),
    );

    // ── (1) SENTRY_FIRED audit entry
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'SENTRY_FIRED',
          newState: 'ExitCriteria',
          payload: expect.objectContaining({
            sentryRef: 'sExit',
            criteriaType: 'ExitCriteria',
            guardedElementId: 'targetElem',
          }),
        }),
      }),
    );

    // ── (2) SYSTEM_CASCADE audit entry — oldState/newState/triggeredBy correctly recorded
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'SYSTEM_CASCADE',
          action: 'terminate',
          oldState: 'ACTIVE',
          newState: 'TERMINATED',
          triggeredBy: 'SYSTEM_ENGINE',
          payload: expect.objectContaining({
            sentryRef: 'sExit',
            causedByCriteria: 'ExitCriteria',
          }),
        }),
      }),
    );

    // ── (3) Cascade transition dispatched with 'terminate' via injected callback
    expect(transitionFn).toHaveBeenCalledWith(tx, 'pTarget', 'terminate', 1);
  });
});

// ─────────────────────────────────────────────────────────────
// 5b. PlanItemEngine.transitionBatch — bulk transitions
// ─────────────────────────────────────────────────────────────

describe('PlanItemEngine.transitionBatch', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let sentryEvaluator: SentryEvaluator;
  let engine: PlanItemEngine;

  beforeEach(() => {
    prisma = makePrismaMock();
    sentryEvaluator = new SentryEvaluator(prisma);
    jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
    engine = new PlanItemEngine(prisma, sentryEvaluator);
  });

  test('throws ResourceNotFoundException when case not in tenant', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue(null);
    await expect(
      withTenant('t1', () => engine.transitionBatch('missing', {
        transitions: [{ planItemId: 'p1', event: 'complete' }],
      })),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  test('applies multiple transitions in a single tx; results + summary correct', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    const itemA = { id: 'pA', state: 'ACTIVE',    elementId: 'eA', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };
    const itemB = { id: 'pB', state: 'AVAILABLE', elementId: 'eB', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };

    const planItemUpdate = jest.fn().mockImplementation(({ data }: { data: { state: string } }) => Promise.resolve(data));
    const auditCreate = jest.fn().mockResolvedValue({});

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          findFirst: jest.fn().mockImplementation((args: any) => {
            if (args.where.id === 'pA') return Promise.resolve(itemA);
            if (args.where.id === 'pB') return Promise.resolve(itemB);
            return Promise.resolve(null);
          }),
          update: planItemUpdate,
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: auditCreate },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    const out = await withTenant('t1', () => engine.transitionBatch('c1', {
      transitions: [
        { planItemId: 'pA', event: 'complete' },
        { planItemId: 'pB', event: 'start' },
      ],
    }));

    expect(out.summary).toEqual({ requested: 2, applied: 2, idempotent: 0 });
    expect(out.results).toHaveLength(2);
    expect(out.results[0]).toMatchObject({ planItemId: 'pA', oldState: 'ACTIVE',    newState: 'COMPLETED', idempotent: false });
    expect(out.results[1]).toMatchObject({ planItemId: 'pB', oldState: 'AVAILABLE', newState: 'ACTIVE',    idempotent: false });

    // Both items updated, two audit rows written
    expect(planItemUpdate).toHaveBeenCalledTimes(2);
    expect(auditCreate).toHaveBeenCalledTimes(2);
    // Audit rows carry batch=true marker
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'PLAN_ITEM_TRANSITION',
          payload: expect.objectContaining({ batch: true }),
        }),
      }),
    );
  });

  test('idempotent skip when item already in target state (cascade scenario)', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    // pB is already ACTIVE (e.g. cascaded into ACTIVE by an earlier sentry firing).
    // The batch requests 'start' on it — the engine should skip as idempotent.
    const itemA = { id: 'pA', state: 'AVAILABLE', elementId: 'eA', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };
    const itemB = { id: 'pB', state: 'ACTIVE',    elementId: 'eB', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };

    const planItemUpdate = jest.fn().mockImplementation(({ data }: { data: { state: string } }) => Promise.resolve(data));
    const auditCreate = jest.fn().mockResolvedValue({});

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          findFirst: jest.fn().mockImplementation((args: any) =>
            Promise.resolve(args.where.id === 'pA' ? itemA : args.where.id === 'pB' ? itemB : null),
          ),
          update: planItemUpdate,
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: auditCreate },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    const out = await withTenant('t1', () => engine.transitionBatch('c1', {
      transitions: [
        { planItemId: 'pA', event: 'start' },
        { planItemId: 'pB', event: 'start' },   // already ACTIVE → idempotent
      ],
    }));

    expect(out.summary).toEqual({ requested: 2, applied: 1, idempotent: 1 });
    expect(out.results[0]).toMatchObject({ planItemId: 'pA', newState: 'ACTIVE',  idempotent: false });
    expect(out.results[1]).toMatchObject({ planItemId: 'pB', newState: 'ACTIVE',  idempotent: true,  oldState: null });

    // Only ONE update + ONE audit row (pB skipped)
    expect(planItemUpdate).toHaveBeenCalledTimes(1);
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  test('throws InvalidLifecycleTransitionException when an event is illegal and not idempotent', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    // pA is COMPLETED — `start` is neither legal nor idempotent (target ACTIVE != COMPLETED)
    const itemA = { id: 'pA', state: 'COMPLETED', elementId: 'eA', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          findFirst: jest.fn().mockResolvedValue(itemA),
          update: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: jest.fn() },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    await expect(
      withTenant('t1', () => engine.transitionBatch('c1', {
        transitions: [{ planItemId: 'pA', event: 'start' }],
      })),
    ).rejects.toBeInstanceOf(InvalidLifecycleTransitionException);
  });

  test('throws ResourceNotFoundException when a batch plan-item is missing', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          update: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: jest.fn() },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    await expect(
      withTenant('t1', () => engine.transitionBatch('c1', {
        transitions: [{ planItemId: 'missing', event: 'complete' }],
      })),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  test('records per-item payload in audit row when supplied', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    const itemA = { id: 'pA', state: 'ACTIVE', elementId: 'eA', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };
    const auditCreate = jest.fn().mockResolvedValue({});

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        planItemInstance: {
          findFirst: jest.fn().mockResolvedValue(itemA),
          update: jest.fn().mockResolvedValue({ ...itemA, state: 'COMPLETED' }),
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: auditCreate },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      }),
    );

    await withTenant('t1', () => engine.transitionBatch('c1', {
      transitions: [{ planItemId: 'pA', event: 'complete', payload: { result: 'approved', reviewerId: 'u9' } }],
    }));

    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            batch: true,
            batchPayload: { result: 'approved', reviewerId: 'u9' },
          }),
        }),
      }),
    );
  });

  test('rollback on mid-batch failure — Prisma tx propagates the throw', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({ id: 'c1', tenantId: 't1' });

    const itemA = { id: 'pA', state: 'ACTIVE',    elementId: 'eA', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };
    const itemB = { id: 'pB', state: 'COMPLETED', elementId: 'eB', tenantId: 't1', caseInstanceId: 'c1', type: 'HUMAN_TASK', parentId: null, itemControl: null };

    const updateSpy = jest.fn().mockImplementation(({ data }: { data: { state: string } }) => Promise.resolve(data));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) => {
      // Real prisma would roll back the whole tx if fn throws. We simulate by NOT swallowing.
      return fn({
        planItemInstance: {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          findFirst: jest.fn().mockImplementation((args: any) =>
            Promise.resolve(args.where.id === 'pA' ? itemA : args.where.id === 'pB' ? itemB : null),
          ),
          update: updateSpy,
          findMany: jest.fn().mockResolvedValue([]),
        },
        caseAuditLog: { create: jest.fn() },
        sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        caseInstance: { findFirst: jest.fn() },
        caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
      });
    });

    // First transition succeeds, second fails (COMPLETED:start is illegal AND not idempotent)
    await expect(
      withTenant('t1', () => engine.transitionBatch('c1', {
        transitions: [
          { planItemId: 'pA', event: 'complete' },
          { planItemId: 'pB', event: 'start' },
        ],
      })),
    ).rejects.toBeInstanceOf(InvalidLifecycleTransitionException);

    // pA's update was attempted before pB's failure (in real Prisma this would be rolled back);
    // here we just verify the call ordering — the rollback is Prisma's responsibility.
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pA' } }),
    );
  });
});

// ─────────────────────────────────────────────────────────────
// 6. CASE_INSTANCE_TRANSITION_TABLE
// ─────────────────────────────────────────────────────────────

describe('CASE_INSTANCE_TRANSITION_TABLE', () => {
  test('covers all documented case-instance transitions', () => {
    const expectedKeys = [
      'ACTIVE:complete', 'ACTIVE:suspend', 'ACTIVE:terminate',
      'SUSPENDED:resume', 'SUSPENDED:terminate',
      'COMPLETED:close', 'TERMINATED:close',
    ];
    for (const key of expectedKeys) {
      expect(CASE_INSTANCE_TRANSITION_TABLE).toHaveProperty(key);
    }
  });

  test('ACTIVE:complete → COMPLETED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['ACTIVE:complete']).toBe('COMPLETED'));
  test('ACTIVE:suspend → SUSPENDED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['ACTIVE:suspend']).toBe('SUSPENDED'));
  test('SUSPENDED:resume → ACTIVE', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['SUSPENDED:resume']).toBe('ACTIVE'));
  test('ACTIVE:terminate → TERMINATED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['ACTIVE:terminate']).toBe('TERMINATED'));
  test('SUSPENDED:terminate → TERMINATED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['SUSPENDED:terminate']).toBe('TERMINATED'));
  test('COMPLETED:close → CLOSED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['COMPLETED:close']).toBe('CLOSED'));
  test('TERMINATED:close → CLOSED', () =>
    expect(CASE_INSTANCE_TRANSITION_TABLE['TERMINATED:close']).toBe('CLOSED'));

  test('rejects illegal pairs by absence', () => {
    // close from ACTIVE is not allowed — case must be COMPLETED/TERMINATED first
    expect(CASE_INSTANCE_TRANSITION_TABLE['ACTIVE:close']).toBeUndefined();
    // complete from SUSPENDED is not allowed
    expect(CASE_INSTANCE_TRANSITION_TABLE['SUSPENDED:complete']).toBeUndefined();
    // resume from ACTIVE is meaningless
    expect(CASE_INSTANCE_TRANSITION_TABLE['ACTIVE:resume']).toBeUndefined();
    // No transitions out of CLOSED
    expect(CASE_INSTANCE_TRANSITION_TABLE['CLOSED:reactivate']).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────
// 7. CaseInstanceEngine
// ─────────────────────────────────────────────────────────────

/**
 * Helper builder for a tx mock used by CaseInstanceEngine.applyEvent.
 * Returns a tuple of [tx, spies] so individual tests can assert call args.
 */
function makeCaseInstanceTxMock(opts: {
  caseInstance: { id: string; tenantId: string; state: string };
  planItems?: Array<Record<string, unknown>>;
  updatedCaseInstance?: Record<string, unknown>;
}) {
  const auditCreate = jest.fn().mockResolvedValue({});
  const planItemUpdate = jest.fn().mockImplementation(
    ({ data }: { data: Record<string, unknown> }) => Promise.resolve(data),
  );
  const caseInstanceUpdate = jest.fn().mockResolvedValue(
    opts.updatedCaseInstance ?? { ...opts.caseInstance, state: 'UPDATED' },
  );
  const tx = {
    caseInstance: {
      findFirst: jest.fn().mockResolvedValue(opts.caseInstance),
      update: caseInstanceUpdate,
    },
    planItemInstance: {
      findMany: jest.fn().mockResolvedValue(opts.planItems ?? []),
      update: planItemUpdate,
    },
    caseAuditLog: { create: auditCreate },
  };
  return { tx, auditCreate, planItemUpdate, caseInstanceUpdate };
}

describe('CaseInstanceEngine', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let sentryEvaluator: SentryEvaluator;
  let engine: CaseInstanceEngine;

  beforeEach(() => {
    prisma = makePrismaMock();
    // Add caseInstance.update which the base mock doesn't include
    prisma.caseInstance.update = jest.fn();
    sentryEvaluator = new SentryEvaluator(prisma);
    engine = new CaseInstanceEngine(prisma, sentryEvaluator);
  });

  // ── Not found ────────────────────────────────────────────────
  test('throws ResourceNotFoundException when case not found', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue(null);
    await expect(
      withTenant('t1', () => engine.suspend('missing-case')),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  // ── Invalid transition ───────────────────────────────────────
  test('throws InvalidCaseLifecycleTransitionException for illegal (state, event) pair', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({
      id: 'c1', tenantId: 't1', state: 'CLOSED',
    });
    await expect(
      withTenant('t1', () => engine.suspend('c1')),
    ).rejects.toBeInstanceOf(InvalidCaseLifecycleTransitionException);
  });

  test('rejects complete from SUSPENDED', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({
      id: 'c1', tenantId: 't1', state: 'SUSPENDED',
    });
    await expect(
      withTenant('t1', () => engine.complete('c1')),
    ).rejects.toBeInstanceOf(InvalidCaseLifecycleTransitionException);
  });

  test('rejects close from ACTIVE', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({
      id: 'c1', tenantId: 't1', state: 'ACTIVE',
    });
    await expect(
      withTenant('t1', () => engine.close('c1')),
    ).rejects.toBeInstanceOf(InvalidCaseLifecycleTransitionException);
  });

  // ── suspend: cascade + flag ──────────────────────────────────
  test('suspend cascades ACTIVE plan items to SUSPENDED with suspendedByCase=true', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'ACTIVE' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    const activePlanItems = [
      { id: 'p1', state: 'ACTIVE', elementId: 'e1', caseInstanceId: 'c1', tenantId: 't1' },
      { id: 'p2', state: 'ACTIVE', elementId: 'e2', caseInstanceId: 'c1', tenantId: 't1' },
    ];
    const { tx, planItemUpdate, auditCreate } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: activePlanItems,
      updatedCaseInstance: { ...caseInstance, state: 'SUSPENDED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    const result = await withTenant('t1', () => engine.suspend('c1', 'maintenance window'));
    expect(result.state).toBe('SUSPENDED');

    // Both ACTIVE items updated to SUSPENDED with the flag set
    expect(planItemUpdate).toHaveBeenCalledTimes(2);
    expect(planItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({ state: 'SUSPENDED', suspendedByCase: true }),
      }),
    );
    expect(planItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p2' },
        data: expect.objectContaining({ state: 'SUSPENDED', suspendedByCase: true }),
      }),
    );

    // CASE_LIFECYCLE_TRANSITION audit row written with cascade count + reason
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'CASE_LIFECYCLE_TRANSITION',
          action: 'suspend',
          oldState: 'ACTIVE',
          newState: 'SUSPENDED',
          payload: expect.objectContaining({
            cascadedPlanItems: 2,
            reason: 'maintenance window',
          }),
        }),
      }),
    );

    // Per-cascaded-item SYSTEM_CASCADE rows
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'SYSTEM_CASCADE',
          action: 'suspend',
          oldState: 'ACTIVE',
          newState: 'SUSPENDED',
          planItemInstanceId: 'p1',
          payload: expect.objectContaining({ source: 'CASE_LIFECYCLE' }),
        }),
      }),
    );
  });

  // ── resume: only suspendedByCase=true ────────────────────────
  test('resume only touches plan items where suspendedByCase=true', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'SUSPENDED' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    // Mock filters by suspendedByCase=true — only the matching ones are returned
    const suspendedByCaseItems = [
      { id: 'p1', state: 'SUSPENDED', elementId: 'e1', caseInstanceId: 'c1', tenantId: 't1' },
    ];
    const { tx, planItemUpdate, auditCreate } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: suspendedByCaseItems,
      updatedCaseInstance: { ...caseInstance, state: 'ACTIVE' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    await withTenant('t1', () => engine.resume('c1'));

    // The findMany call MUST include the suspendedByCase: true filter
    expect(tx.planItemInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          state: 'SUSPENDED',
          suspendedByCase: true,
        }),
      }),
    );

    // Update clears the flag and restores ACTIVE
    expect(planItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({ state: 'ACTIVE', suspendedByCase: false }),
      }),
    );

    // CASE_LIFECYCLE_TRANSITION audit row
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'CASE_LIFECYCLE_TRANSITION',
          action: 'resume',
          oldState: 'SUSPENDED',
          newState: 'ACTIVE',
        }),
      }),
    );
  });

  // ── terminate: cascade to all non-terminal ───────────────────
  test('terminate cascades all non-terminal plan items to TERMINATED', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'ACTIVE' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    const nonTerminalItems = [
      { id: 'p1', state: 'ACTIVE',    elementId: 'e1', caseInstanceId: 'c1', tenantId: 't1' },
      { id: 'p2', state: 'ENABLED',   elementId: 'e2', caseInstanceId: 'c1', tenantId: 't1' },
      { id: 'p3', state: 'AVAILABLE', elementId: 'e3', caseInstanceId: 'c1', tenantId: 't1' },
    ];
    const { tx, planItemUpdate } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: nonTerminalItems,
      updatedCaseInstance: { ...caseInstance, state: 'TERMINATED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    await withTenant('t1', () => engine.terminate('c1'));

    // findMany filters by state NOT IN terminal states
    expect(tx.planItemInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          state: expect.objectContaining({ notIn: expect.any(Array) }),
        }),
      }),
    );

    // All three items terminated
    expect(planItemUpdate).toHaveBeenCalledTimes(3);
    for (const id of ['p1', 'p2', 'p3']) {
      expect(planItemUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id },
          data: expect.objectContaining({ state: 'TERMINATED' }),
        }),
      );
    }
  });

  test('terminate is allowed from SUSPENDED', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'SUSPENDED' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    const { tx } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: [],
      updatedCaseInstance: { ...caseInstance, state: 'TERMINATED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    const result = await withTenant('t1', () => engine.terminate('c1'));
    expect(result.state).toBe('TERMINATED');
  });

  // ── complete: precondition check ─────────────────────────────
  test('complete rejects when a required plan item is non-terminal', async () => {
    prisma.caseInstance.findFirst.mockResolvedValue({
      id: 'c1', tenantId: 't1', state: 'ACTIVE',
    });
    // assertNoOpenRequiredItems queries plan items NOT IN terminal states
    prisma.planItemInstance.findMany.mockResolvedValue([
      { id: 'p1', state: 'ACTIVE', elementId: 'e1', itemControl: { required: true } },
    ]);

    let caught: CaseHasActiveRequiredItemsException | null = null;
    try {
      await withTenant('t1', () => engine.complete('c1'));
    } catch (e) {
      caught = e as CaseHasActiveRequiredItemsException;
    }
    expect(caught).toBeInstanceOf(CaseHasActiveRequiredItemsException);
    expect(caught?.context['caseInstanceId']).toBe('c1');
    const openItems = caught?.context['openRequiredItems'] as Array<Record<string, string>>;
    expect(openItems).toHaveLength(1);
    expect(openItems[0]).toMatchObject({ id: 'p1', elementId: 'e1', state: 'ACTIVE' });
  });

  test('complete succeeds when all non-terminal items are not required', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'ACTIVE' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);
    // Two non-terminal items, neither marked required → precondition passes
    prisma.planItemInstance.findMany.mockResolvedValue([
      { id: 'p1', state: 'ACTIVE', elementId: 'e1', itemControl: null },
      { id: 'p2', state: 'ENABLED', elementId: 'e2', itemControl: { required: false } },
    ]);

    const { tx, auditCreate } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: [],
      updatedCaseInstance: { ...caseInstance, state: 'COMPLETED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    const result = await withTenant('t1', () => engine.complete('c1'));
    expect(result.state).toBe('COMPLETED');

    // complete does NOT cascade plan items — cascadedPlanItems should be 0
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'CASE_LIFECYCLE_TRANSITION',
          action: 'complete',
          payload: expect.objectContaining({ cascadedPlanItems: 0 }),
        }),
      }),
    );
  });

  test('complete succeeds when no plan items exist', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'ACTIVE' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);
    prisma.planItemInstance.findMany.mockResolvedValue([]);

    const { tx } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: [],
      updatedCaseInstance: { ...caseInstance, state: 'COMPLETED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    const result = await withTenant('t1', () => engine.complete('c1'));
    expect(result.state).toBe('COMPLETED');
  });

  // ── close: no cascade, no precondition ───────────────────────
  test('close transitions COMPLETED → CLOSED without touching plan items', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'COMPLETED' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    const { tx, planItemUpdate, auditCreate } = makeCaseInstanceTxMock({
      caseInstance,
      planItems: [],
      updatedCaseInstance: { ...caseInstance, state: 'CLOSED' },
    });
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) => fn(tx),
    );

    const result = await withTenant('t1', () => engine.close('c1'));
    expect(result.state).toBe('CLOSED');

    // No plan-item updates for close
    expect(planItemUpdate).not.toHaveBeenCalled();

    // Audit row written with action=close, cascade count=0
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'CASE_LIFECYCLE_TRANSITION',
          action: 'close',
          oldState: 'COMPLETED',
          newState: 'CLOSED',
          payload: expect.objectContaining({ cascadedPlanItems: 0 }),
        }),
      }),
    );
  });

  // ── Optimistic concurrency ───────────────────────────────────
  test('throws ConcurrentModificationException if case state shifted between pre-read and tx', async () => {
    const caseInstance = { id: 'c1', tenantId: 't1', state: 'ACTIVE' };
    prisma.caseInstance.findFirst.mockResolvedValue(caseInstance);

    // Inside the tx, the re-read returns a DIFFERENT state → concurrent change detected
    prisma.$transaction.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (fn: (tx: any) => Promise<unknown>) =>
        fn({
          caseInstance: {
            findFirst: jest.fn().mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'SUSPENDED' }),
            update: jest.fn(),
          },
          planItemInstance: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
          caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
        }),
    );

    await expect(
      withTenant('t1', () => engine.suspend('c1')),
    ).rejects.toBeInstanceOf(ConcurrentModificationException);
  });

  // ── Multi-tenant isolation ───────────────────────────────────
  test('Tenant_B cannot suspend a case belonging to Tenant_A', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.caseInstance.findFirst.mockImplementation((args: any) =>
      Promise.resolve(args.where.tenantId === 't_A'
        ? { id: 'c1', tenantId: 't_A', state: 'ACTIVE' }
        : null),
    );
    await expect(
      withTenant('t_B', () => engine.suspend('c1')),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });
});

// ─────────────────────────────────────────────────────────────
// 8. New exceptions — status, code, context
// ─────────────────────────────────────────────────────────────

describe('InvalidCaseLifecycleTransitionException', () => {
  test('httpStatus 409, code INVALID_CASE_LIFECYCLE_TRANSITION', () => {
    const err = new InvalidCaseLifecycleTransitionException({
      caseInstanceId: 'c1', currentState: 'CLOSED', event: 'suspend',
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('INVALID_CASE_LIFECYCLE_TRANSITION');
  });

  test('context carries caseInstanceId, currentState, event', () => {
    const err = new InvalidCaseLifecycleTransitionException({
      caseInstanceId: 'c1', currentState: 'CLOSED', event: 'suspend',
    });
    expect(err.context['caseInstanceId']).toBe('c1');
    expect(err.context['currentState']).toBe('CLOSED');
    expect(err.context['event']).toBe('suspend');
  });

  test('message describes the failed transition', () => {
    const err = new InvalidCaseLifecycleTransitionException({
      caseInstanceId: 'c42', currentState: 'COMPLETED', event: 'suspend',
    });
    expect(err.message).toContain('COMPLETED');
    expect(err.message).toContain('suspend');
  });
});

describe('CaseHasActiveRequiredItemsException', () => {
  test('httpStatus 409, code CASE_HAS_ACTIVE_REQUIRED_ITEMS', () => {
    const err = new CaseHasActiveRequiredItemsException({
      caseInstanceId: 'c1',
      openRequiredItems: [{ id: 'p1', elementId: 'e1', state: 'ACTIVE' }],
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('CASE_HAS_ACTIVE_REQUIRED_ITEMS');
  });

  test('context carries openRequiredItems list', () => {
    const err = new CaseHasActiveRequiredItemsException({
      caseInstanceId: 'c1',
      openRequiredItems: [
        { id: 'p1', elementId: 'e1', state: 'ACTIVE' },
        { id: 'p2', elementId: 'e2', state: 'ENABLED' },
      ],
    });
    expect(err.context['caseInstanceId']).toBe('c1');
    const items = err.context['openRequiredItems'] as Array<Record<string, string>>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: 'p1', elementId: 'e1', state: 'ACTIVE' });
  });

  test('message includes count of blocking items', () => {
    const err = new CaseHasActiveRequiredItemsException({
      caseInstanceId: 'c1',
      openRequiredItems: [
        { id: 'p1', elementId: 'e1', state: 'ACTIVE' },
        { id: 'p2', elementId: 'e2', state: 'ACTIVE' },
        { id: 'p3', elementId: 'e3', state: 'ENABLED' },
      ],
    });
    expect(err.message).toContain('3');
  });
});

describe('ForbiddenException', () => {
  test('httpStatus 403, code FORBIDDEN', () => {
    const err = new ForbiddenException('platform-admin');
    expect(err.httpStatus).toBe(403);
    expect(err.code).toBe('FORBIDDEN');
  });

  test('context carries requiredRole and actualRoles', () => {
    const err = new ForbiddenException('tenant-admin', ['case-operator', 'auditor']);
    expect(err.context['requiredRole']).toBe('tenant-admin');
    expect(err.context['actualRoles']).toEqual(['case-operator', 'auditor']);
  });

  test('defaults actualRoles to empty array when omitted', () => {
    const err = new ForbiddenException('platform-admin');
    expect(err.context['actualRoles']).toEqual([]);
  });

  test('message names the required role', () => {
    const err = new ForbiddenException('platform-admin');
    expect(err.message).toContain('platform-admin');
  });
});

// ─────────────────────────────────────────────────────────────
// 9. TenantContext — roles propagation
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// 10. Definition-versioning exceptions
// ─────────────────────────────────────────────────────────────

describe('DefinitionNameExistsException', () => {
  test('httpStatus 409, code DEFINITION_NAME_EXISTS', () => {
    const err = new DefinitionNameExistsException({
      tenantId: 't1', name: 'LoanApproval',
      existingVersions: [{ id: 'd1', version: 1 }],
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('DEFINITION_NAME_EXISTS');
  });

  test('context lists existing versions', () => {
    const err = new DefinitionNameExistsException({
      tenantId: 't1', name: 'X',
      existingVersions: [
        { id: 'd1', version: 1 },
        { id: 'd2', version: 2 },
      ],
    });
    const v = err.context['existingVersions'] as Array<{ version: number }>;
    expect(v).toHaveLength(2);
    expect(v.map((x) => x.version)).toEqual([1, 2]);
  });
});

describe('DefinitionDeprecatedException', () => {
  test('httpStatus 409, code DEFINITION_DEPRECATED', () => {
    const err = new DefinitionDeprecatedException({
      caseDefinitionId: 'd1', name: 'X', version: 3,
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('DEFINITION_DEPRECATED');
    expect(err.context['caseDefinitionId']).toBe('d1');
    expect(err.context['version']).toBe(3);
  });

  test('message includes name and version', () => {
    const err = new DefinitionDeprecatedException({
      caseDefinitionId: 'd1', name: 'LoanApproval', version: 5,
    });
    expect(err.message).toContain('LoanApproval');
    expect(err.message).toContain('v5');
  });
});

describe('DefinitionHasActiveInstancesException', () => {
  test('httpStatus 409, code DEFINITION_HAS_ACTIVE_INSTANCES', () => {
    const err = new DefinitionHasActiveInstancesException({
      caseDefinitionId: 'd1', activeInstanceCount: 7,
    });
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('DEFINITION_HAS_ACTIVE_INSTANCES');
    expect(err.context['activeInstanceCount']).toBe(7);
  });

  test('message describes the force escape hatch', () => {
    const err = new DefinitionHasActiveInstancesException({
      caseDefinitionId: 'd1', activeInstanceCount: 2,
    });
    expect(err.message).toContain('force');
  });
});

// ─────────────────────────────────────────────────────────────
// 11. TenantContext roles
// (existing block — number bumped for the new sections above)
// ─────────────────────────────────────────────────────────────

describe('TenantContext roles', () => {
  test('getRoles() returns [] outside any scope', () => {
    expect(TenantContext.getRoles()).toEqual([]);
  });

  test('runWith() propagates roles into scope', () => {
    const observed = TenantContext.runWith('t1', () => TenantContext.getRoles(), 'u1', ['platform-admin', 'tenant-admin']);
    expect(observed).toEqual(['platform-admin', 'tenant-admin']);
  });

  test('runWith() defaults roles to [] when omitted (backward compatibility)', () => {
    const observed = TenantContext.runWith('t1', () => TenantContext.getRoles(), 'u1');
    expect(observed).toEqual([]);
  });

  test('getRoles() returns [] for SYSTEM_ENGINE default user', () => {
    const observed = TenantContext.runWith('t1', () => TenantContext.getRoles());
    expect(observed).toEqual([]);
  });

  test('roles are isolated across concurrent scopes', async () => {
    const results = await Promise.all([
      Promise.resolve().then(() =>
        TenantContext.runWith('t1', () => TenantContext.getRoles(), 'u1', ['role-a']),
      ),
      Promise.resolve().then(() =>
        TenantContext.runWith('t2', () => TenantContext.getRoles(), 'u2', ['role-b']),
      ),
    ]);
    expect(results[0]).toEqual(['role-a']);
    expect(results[1]).toEqual(['role-b']);
  });
});
