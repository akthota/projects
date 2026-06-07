"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
const cmmn_zod_1 = require("../types/cmmn.zod");
const SentryEvaluator_1 = require("../core/SentryEvaluator");
const PlanItemEngine_1 = require("../core/PlanItemEngine");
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
    const $transaction = jest.fn(async (fn) => fn({ planItemInstance, caseAuditLog, caseInstance, caseFileItemInstance, sentryPartState }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { planItemInstance, caseAuditLog, caseInstance, caseFileItemInstance, sentryPartState, $transaction };
}
function withTenant(tenantId, fn, userId = 'test-user') {
    // TenantContext.runWith() since session 3 rename
    const { TenantContext } = require('../context/TenantContext');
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
            expect(cmmn_zod_1.TRANSITION_TABLE).toHaveProperty(key);
        }
    });
    test('AVAILABLE:enable → ENABLED', () => expect(cmmn_zod_1.TRANSITION_TABLE['AVAILABLE:enable']).toBe('ENABLED'));
    test('ACTIVE:complete → COMPLETED', () => expect(cmmn_zod_1.TRANSITION_TABLE['ACTIVE:complete']).toBe('COMPLETED'));
    test('DISABLED:reenable → ENABLED', () => expect(cmmn_zod_1.TRANSITION_TABLE['DISABLED:reenable']).toBe('ENABLED'));
    test('SUSPENDED:resume → ACTIVE', () => expect(cmmn_zod_1.TRANSITION_TABLE['SUSPENDED:resume']).toBe('ACTIVE'));
    test('ACTIVE:fault → FAILED', () => expect(cmmn_zod_1.TRANSITION_TABLE['ACTIVE:fault']).toBe('FAILED'));
    test('COMPLETED:reactivate → AVAILABLE', () => expect(cmmn_zod_1.TRANSITION_TABLE['COMPLETED:reactivate']).toBe('AVAILABLE'));
    test('FAILED:reactivate → AVAILABLE', () => expect(cmmn_zod_1.TRANSITION_TABLE['FAILED:reactivate']).toBe('AVAILABLE'));
    test('TERMINAL_STATES includes DISABLED', () => {
        expect(cmmn_zod_1.TERMINAL_STATES).toContain('DISABLED');
        expect(cmmn_zod_1.TERMINAL_STATES).toContain('COMPLETED');
        expect(cmmn_zod_1.TERMINAL_STATES).toContain('TERMINATED');
        expect(cmmn_zod_1.TERMINAL_STATES).toContain('FAILED');
    });
});
// ─────────────────────────────────────────────────────────────
// 2. PlanItemEngine
// ─────────────────────────────────────────────────────────────
describe('PlanItemEngine.transition', () => {
    let prisma;
    let sentryEvaluator;
    let engine;
    beforeEach(() => {
        prisma = makePrismaMock();
        sentryEvaluator = new SentryEvaluator_1.SentryEvaluator(prisma);
        // Stub the within-tx evaluation methods — no real DB in unit tests
        jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
        engine = new PlanItemEngine_1.PlanItemEngine(prisma, sentryEvaluator);
    });
    test('throws ResourceNotFoundException when plan item not found', async () => {
        prisma.planItemInstance.findFirst.mockResolvedValue(null);
        await expect(withTenant('t1', () => engine.transition('missing-id', 'start'))).rejects.toBeInstanceOf(CMMNExceptions_1.ResourceNotFoundException);
    });
    test('throws InvalidLifecycleTransitionException for illegal event', async () => {
        prisma.planItemInstance.findFirst.mockResolvedValue({
            id: 'p1', tenantId: 't1', state: 'COMPLETED',
            caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
        });
        await expect(withTenant('t1', () => engine.transition('p1', 'start'))).rejects.toBeInstanceOf(CMMNExceptions_1.InvalidLifecycleTransitionException);
    });
    test('succeeds for AVAILABLE → ACTIVE (start)', async () => {
        const planItem = {
            id: 'p1', tenantId: 't1', state: 'AVAILABLE',
            caseInstanceId: 'c1', elementId: 'elem1', parentId: null, type: 'HUMAN_TASK', itemControl: null,
        };
        prisma.planItemInstance.findFirst.mockResolvedValue(planItem);
        const updatedItem = { ...planItem, state: 'ACTIVE' };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        prisma.$transaction.mockImplementation(async (fn) => fn({
            planItemInstance: {
                findFirst: jest.fn().mockResolvedValue(planItem),
                update: jest.fn().mockResolvedValue(updatedItem),
            },
            caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
            sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
            caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
            caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
        }));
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
        prisma.$transaction.mockImplementation(async (fn) => fn({
            planItemInstance: {
                findFirst: jest.fn().mockResolvedValue(planItem),
                update: jest.fn().mockResolvedValue({ ...planItem, state: 'ACTIVE' }),
            },
            caseAuditLog: { create: auditCreate },
            sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
            caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
            caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
        }));
        await withTenant('t1', () => engine.transition('p1', 'start'));
        expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventType: 'PLAN_ITEM_TRANSITION',
                action: 'start',
                oldState: 'AVAILABLE',
                newState: 'ACTIVE',
            }),
        }));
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
        prisma.$transaction.mockImplementation(async (fn) => fn(mockTx));
        await withTenant('t1', () => engine.transition('p1', 'start'));
        // The sentry evaluator should be called with the tx client (first arg)
        expect(sentryEvaluator.evaluateOnPlanItemTransition).toHaveBeenCalledWith(mockTx, // tx passed in
        'elem1', // elementId
        'start', // event
        'c1', // caseInstanceId
        't1', // tenantId
        0);
    });
});
// ─────────────────────────────────────────────────────────────
// 3. SentryEvaluator — condition evaluation
// ─────────────────────────────────────────────────────────────
describe('SentryEvaluator.evaluateCondition', () => {
    let evaluator;
    beforeEach(() => {
        evaluator = new SentryEvaluator_1.SentryEvaluator(makePrismaMock());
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
        expect(() => evaluator.evaluateCondition('???invalid???', {})).toThrow(CMMNExceptions_1.SentryEvaluationException);
    });
    test('SentryEvaluationException carries expression in context', () => {
        let caught = null;
        try {
            evaluator.evaluateCondition('???', {});
        }
        catch (e) {
            caught = e;
        }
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
        expect(() => evaluator.evaluateCondition('toString()', {})).toThrow(CMMNExceptions_1.SentryEvaluationException);
    });
    test('rejects member access (MemberExpression) — closes __proto__ chain', () => {
        expect(() => evaluator.evaluateCondition('foo.bar', { foo: { bar: 1 } })).toThrow(CMMNExceptions_1.SentryEvaluationException);
        expect(() => evaluator.evaluateCondition('a.__proto__', {})).toThrow(CMMNExceptions_1.SentryEvaluationException);
    });
    test('rejects array literals', () => {
        expect(() => evaluator.evaluateCondition('[1, 2, 3]', {})).toThrow(CMMNExceptions_1.SentryEvaluationException);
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
        const err = new CMMNExceptions_1.InvalidLifecycleTransitionException({
            planItemId: 'p1', currentState: 'COMPLETED', event: 'start',
        });
        expect(err.httpStatus).toBe(409);
        expect(err.code).toBe('INVALID_LIFECYCLE_TRANSITION');
    });
    test('context contains planItemId, currentState, event', () => {
        const err = new CMMNExceptions_1.InvalidLifecycleTransitionException({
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
        const err = new CMMNExceptions_1.InvalidLifecycleTransitionException({
            planItemId: 'p42', currentState: 'SUSPENDED', event: 'complete',
        });
        expect(err.message).toContain('SUSPENDED');
        expect(err.message).toContain('complete');
    });
});
describe('MultiplicityViolationException', () => {
    test('httpStatus 409, code MULTIPLICITY_VIOLATION', () => {
        const err = new CMMNExceptions_1.MultiplicityViolationException({
            definitionRef: 'doc', multiplicity: 'ZeroOrOne', operation: 'create', detail: 'duplicate',
        });
        expect(err.httpStatus).toBe(409);
        expect(err.code).toBe('MULTIPLICITY_VIOLATION');
    });
    test('context contains all params', () => {
        const err = new CMMNExceptions_1.MultiplicityViolationException({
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
        const err = new CMMNExceptions_1.MultiplicityViolationException({
            definitionRef: 'contract', multiplicity: 'ExactlyOne',
            operation: 'delete', detail: 'ExactlyOne items cannot be deleted.',
        });
        expect(err.context['multiplicity']).toBe('ExactlyOne');
        expect(err.context['operation']).toBe('delete');
    });
});
describe('SentryEvaluationException', () => {
    test('httpStatus 422, code SENTRY_EVALUATION_FAILED', () => {
        const err = new CMMNExceptions_1.SentryEvaluationException({ expression: 'x ?? y', cause: 'unknown op' });
        expect(err.httpStatus).toBe(422);
        expect(err.code).toBe('SENTRY_EVALUATION_FAILED');
    });
    test('context includes sentryRef and cascadeDepth', () => {
        const err = new CMMNExceptions_1.SentryEvaluationException({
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
        const err = new CMMNExceptions_1.TenantContextMissingException();
        expect(err.httpStatus).toBe(401);
        expect(err.code).toBe('TENANT_CONTEXT_MISSING');
    });
    test('context carries operation and model when provided', () => {
        const err = new CMMNExceptions_1.TenantContextMissingException({ operation: 'create', model: 'PlanItemInstance' });
        expect(err.context['operation']).toBe('create');
        expect(err.context['model']).toBe('PlanItemInstance');
    });
});
describe('ConcurrentModificationException', () => {
    test('httpStatus 409, code CONCURRENT_MODIFICATION', () => {
        const err = new CMMNExceptions_1.ConcurrentModificationException('PlanItemInstance', 'p1');
        expect(err.httpStatus).toBe(409);
        expect(err.code).toBe('CONCURRENT_MODIFICATION');
        expect(err.context['resourceType']).toBe('PlanItemInstance');
        expect(err.context['resourceId']).toBe('p1');
    });
});
describe('UnexpectedEngineException', () => {
    test('httpStatus 500, code UNEXPECTED_ENGINE_ERROR', () => {
        const original = new Error('something broke');
        const err = new CMMNExceptions_1.UnexpectedEngineException(original, { operation: 'transition' });
        expect(err.httpStatus).toBe(500);
        expect(err.code).toBe('UNEXPECTED_ENGINE_ERROR');
        expect(err.context['originalError']).toBe('Error');
        expect(err.context['operation']).toBe('transition');
    });
    test('preserves original stack trace', () => {
        const original = new Error('root cause');
        const err = new CMMNExceptions_1.UnexpectedEngineException(original);
        expect(err.stack).toBe(original.stack);
    });
    test('handles non-Error throwables', () => {
        const err = new CMMNExceptions_1.UnexpectedEngineException('string error');
        expect(err.context['originalError']).toBe('string');
        expect(err.message).toContain('string error');
    });
});
describe('ResourceNotFoundException', () => {
    test('httpStatus 404, code RESOURCE_NOT_FOUND', () => {
        const err = new CMMNExceptions_1.ResourceNotFoundException('PlanItemInstance', 'p1');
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
        const sentryEvaluator = new SentryEvaluator_1.SentryEvaluator(prisma);
        jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
        const engine = new PlanItemEngine_1.PlanItemEngine(prisma, sentryEvaluator);
        const tenantA_item = {
            id: 'p1', tenantId: 't_A', state: 'AVAILABLE',
            caseInstanceId: 'c1', elementId: 'elem1',
            parentId: null, type: 'HUMAN_TASK', itemControl: null,
        };
        // Engine queries always include tenantId in the where clause.
        // The mock only returns the row when the query tenant matches the row's tenant.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        prisma.planItemInstance.findFirst.mockImplementation((args) => Promise.resolve(args.where.tenantId === 't_A' ? tenantA_item : null));
        // Sanity: Tenant_A can read it.
        const readByA = await withTenant('t_A', () => engine.getPlanItem('p1'));
        expect(readByA.tenantId).toBe('t_A');
        // Tenant_B read → 404
        await expect(withTenant('t_B', () => engine.getPlanItem('p1'))).rejects.toBeInstanceOf(CMMNExceptions_1.ResourceNotFoundException);
        // Tenant_B transition → 404 (security boundary returns not-found, not access-denied)
        await expect(withTenant('t_B', () => engine.transition('p1', 'start'))).rejects.toBeInstanceOf(CMMNExceptions_1.ResourceNotFoundException);
    });
});
describe('Validation Matrix §7.2 — Deterministic Multi-Part Sentry AND Semantics', () => {
    test('sentry with two OnParts only fires after both onParts satisfied', async () => {
        const prisma = makePrismaMock();
        const evaluator = new SentryEvaluator_1.SentryEvaluator(prisma);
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
        await withTenant('t1', () => evaluator.evaluateOnPlanItemTransition(tx, 'task1', 'complete', 'c1', 't1', 0));
        expect(transitionFn).not.toHaveBeenCalled();
        // ── Second trigger: Task 2 complete — both op1 and op2 satisfied
        sentryPartState.findMany.mockResolvedValueOnce([
            { partId: 'op1', isSatisfied: true },
            { partId: 'op2', isSatisfied: true },
        ]);
        await withTenant('t1', () => evaluator.evaluateOnPlanItemTransition(tx, 'task2', 'complete', 'c1', 't1', 0));
        // Target plan item transitioned via injected callback at depth+1, within same tx.
        expect(transitionFn).toHaveBeenCalledTimes(1);
        expect(transitionFn).toHaveBeenCalledWith(tx, 'pTarget', 'start', 1);
    });
});
describe('Validation Matrix §7.3 — Automated Stage AutoComplete Cascade', () => {
    test('parent STAGE auto-completes when last required child completes', async () => {
        const prisma = makePrismaMock();
        const sentryEvaluator = new SentryEvaluator_1.SentryEvaluator(prisma);
        jest.spyOn(sentryEvaluator, 'evaluateOnPlanItemTransition').mockResolvedValue();
        const engine = new PlanItemEngine_1.PlanItemEngine(prisma, sentryEvaluator);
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
        prisma.planItemInstance.findFirst.mockImplementation((args) => {
            if (args.where.id === 'child1')
                return Promise.resolve(childItem);
            if (args.where.id === 'stage1')
                return Promise.resolve(stageItem);
            return Promise.resolve(null);
        });
        // After child1 completes, listing children returns the now-COMPLETED child only.
        prisma.planItemInstance.findMany.mockResolvedValue([
            { ...childItem, state: 'COMPLETED' },
        ]);
        // tx mock — supports lookups for both child and stage so the recursive
        // engine.transition('stage1', 'complete', ...) inside checkAutoComplete also succeeds.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        prisma.$transaction.mockImplementation(async (fn) => fn({
            planItemInstance: {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                findFirst: jest.fn().mockImplementation((args) => {
                    if (args.where.id === 'child1')
                        return Promise.resolve(childItem);
                    if (args.where.id === 'stage1')
                        return Promise.resolve(stageItem);
                    return Promise.resolve(null);
                }),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...childItem, state: data.state })),
            },
            caseAuditLog: { create: jest.fn().mockResolvedValue({}) },
            sentryPartState: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
            caseInstance: { findFirst: jest.fn().mockResolvedValue({ definition: { jsonDefinition: {} } }) },
            caseFileItemInstance: { findMany: jest.fn().mockResolvedValue([]) },
        }));
        const transitionSpy = jest.spyOn(engine, 'transition');
        await withTenant('t1', () => engine.transition('child1', 'complete'));
        // Cascade assertion: parent stage was auto-transitioned with 'complete' by SYSTEM_ENGINE
        expect(transitionSpy).toHaveBeenCalledWith('stage1', 'complete', 'SYSTEM_ENGINE');
    });
});
describe('Validation Matrix §7.4 — Transactional Audit Logging Integrity', () => {
    test('ExitCriterion firing writes SENTRY_FIRED + SYSTEM_CASCADE entries within tx', async () => {
        const prisma = makePrismaMock();
        const evaluator = new SentryEvaluator_1.SentryEvaluator(prisma);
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
        await withTenant('t1', () => evaluator.evaluateOnPlanItemTransition(tx, 'trigger', 'complete', 'c1', 't1', 0));
        // ── (1) SENTRY_FIRED audit entry
        expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventType: 'SENTRY_FIRED',
                newState: 'ExitCriteria',
                payload: expect.objectContaining({
                    sentryRef: 'sExit',
                    criteriaType: 'ExitCriteria',
                    guardedElementId: 'targetElem',
                }),
            }),
        }));
        // ── (2) SYSTEM_CASCADE audit entry — oldState/newState/triggeredBy correctly recorded
        expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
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
        }));
        // ── (3) Cascade transition dispatched with 'terminate' via injected callback
        expect(transitionFn).toHaveBeenCalledWith(tx, 'pTarget', 'terminate', 1);
    });
});
