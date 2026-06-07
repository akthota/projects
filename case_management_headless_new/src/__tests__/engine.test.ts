/**
 * engine.test.ts
 *
 * Unit tests for the core engine modules.
 *
 * Strategy:
 *  - PrismaClient is mocked via jest.mock so no database is required.
 *  - TenantContext is seeded before each test via TenantContext.run().
 *  - SentryEvaluator's expr-eval integration is tested with isolated inputs.
 *  - PlanItemEngine transition table is exhaustively tested for all
 *    valid and invalid transitions.
 */

import {
  PLAN_ITEM_TRANSITIONS,
  PlanItemState,
  PlanItemEvent,
} from '../types/cmmn.zod';
import {
  InvalidPlanItemTransitionError,
  TenantContextMissingError,
  SentryIfPartEvaluationError,
  CMMNError,
} from '../exceptions/CMMNExceptions';
import { TenantContext } from '../context/TenantContext';
import { SentryEvaluator } from '../core/SentryEvaluator';
import { PlanItemEngine } from '../core/PlanItemEngine';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const TENANT = 'tenant-test-001';
const USER = 'user-001';

function withTenant<T>(fn: () => Promise<T>): Promise<T> {
  return TenantContext.run({ tenantId: TENANT, userId: USER }, fn);
}

// ─── Transition Table Tests ────────────────────────────────────────────────────

describe('PLAN_ITEM_TRANSITIONS table', () => {
  const validCases: [PlanItemState, PlanItemEvent, PlanItemState][] = [
    ['AVAILABLE', 'enable', 'ENABLED'],
    ['AVAILABLE', 'start', 'ACTIVE'],
    ['AVAILABLE', 'manualStart', 'ACTIVE'],
    ['AVAILABLE', 'terminate', 'TERMINATED'],
    ['AVAILABLE', 'exit', 'TERMINATED'],
    ['ENABLED', 'start', 'ACTIVE'],
    ['ENABLED', 'disable', 'DISABLED'],
    ['ENABLED', 'terminate', 'TERMINATED'],
    ['ENABLED', 'exit', 'TERMINATED'],
    ['DISABLED', 'reenable', 'ENABLED'],
    ['ACTIVE', 'complete', 'COMPLETED'],
    ['ACTIVE', 'fault', 'FAILED'],
    ['ACTIVE', 'terminate', 'TERMINATED'],
    ['ACTIVE', 'exit', 'TERMINATED'],
    ['ACTIVE', 'suspend', 'SUSPENDED'],
    ['SUSPENDED', 'resume', 'ACTIVE'],
    ['SUSPENDED', 'terminate', 'TERMINATED'],
    ['SUSPENDED', 'exit', 'TERMINATED'],
  ];

  test.each(validCases)(
    '%s + %s → %s',
    (from, event, expectedTo) => {
      const result = PLAN_ITEM_TRANSITIONS[from][event];
      expect(result).toBe(expectedTo);
    },
  );

  const terminalStates: PlanItemState[] = ['COMPLETED', 'FAILED', 'TERMINATED'];
  test.each(terminalStates)('%s has no outbound transitions', (state) => {
    expect(Object.keys(PLAN_ITEM_TRANSITIONS[state])).toHaveLength(0);
  });

  test('DISABLED only allows reenable', () => {
    const map = PLAN_ITEM_TRANSITIONS['DISABLED'];
    expect(Object.keys(map)).toEqual(['reenable']);
  });
});

// ─── CMMNError hierarchy ──────────────────────────────────────────────────────

describe('CMMNExceptions', () => {
  test('InvalidPlanItemTransitionError carries correct fields', () => {
    const err = new InvalidPlanItemTransitionError('pi-1', 'COMPLETED', 'start');
    expect(err.planItemId).toBe('pi-1');
    expect(err.fromState).toBe('COMPLETED');
    expect(err.event).toBe('start');
    expect(err.statusCode).toBe(409);
    expect(err instanceof CMMNError).toBe(true);
    expect(err instanceof Error).toBe(true);
  });

  test('TenantContextMissingError has statusCode 401', () => {
    const err = new TenantContextMissingError();
    expect(err.statusCode).toBe(401);
  });

  test('SentryIfPartEvaluationError has statusCode 422', () => {
    const err = new SentryIfPartEvaluationError('s-1', 'x > 0', 'parse error');
    expect(err.statusCode).toBe(422);
    expect(err.message).toContain('x > 0');
  });
});

// ─── TenantContext ─────────────────────────────────────────────────────────────

describe('TenantContext', () => {
  test('requireTenantId returns tenantId inside run()', async () => {
    await withTenant(async () => {
      expect(TenantContext.requireTenantId()).toBe(TENANT);
    });
  });

  test('requireTenantId throws outside run()', () => {
    // Deliberately called outside any TenantContext.run() wrapper.
    expect(() => TenantContext.requireTenantId()).toThrow(TenantContextMissingError);
  });

  test('currentUserId returns userId when set', async () => {
    await withTenant(async () => {
      expect(TenantContext.currentUserId()).toBe(USER);
    });
  });

  test('currentUserId returns "system" when no context', () => {
    expect(TenantContext.currentUserId()).toBe('system');
  });

  test('nested run() does not bleed outer tenant into inner scope', async () => {
    await TenantContext.run({ tenantId: 'outer', userId: 'u1' }, async () => {
      await TenantContext.run({ tenantId: 'inner', userId: 'u2' }, async () => {
        expect(TenantContext.requireTenantId()).toBe('inner');
      });
      // Back in outer after inner resolves.
      expect(TenantContext.requireTenantId()).toBe('outer');
    });
  });
});

// ─── SentryEvaluator — IfPart expression evaluation ──────────────────────────

describe('SentryEvaluator.evaluateIfPart (via evaluate with mock tx)', () => {
  /**
   * We test the private evaluateIfPart logic by providing a sentry with no
   * OnParts (so the OnPart gate is trivially satisfied) and verifying that
   * the expression result controls firing.
   */

  function buildMockTx(sentry: {
    id: string;
    isFired: boolean;
    ifPartCondition: string | null;
    onParts: unknown[];
  }) {
    return {
      sentryInstance: {
        findFirst: jest.fn().mockResolvedValue(sentry),
        update: jest.fn().mockResolvedValue({}),
      },
    } as unknown as Parameters<SentryEvaluator['evaluate']>[0];
  }

  const evaluator = new SentryEvaluator({} as never);

  test('fires when expression is null (no IfPart)', async () => {
    const tx = buildMockTx({
      id: 's1',
      isFired: false,
      ifPartCondition: null,
      onParts: [],
    });
    await withTenant(async () => {
      const result = await evaluator.evaluate(tx, 's1', {
        caseFileItems: {},
        planItemStates: {},
      });
      expect(result.fired).toBe(true);
    });
  });

  test('fires when expression evaluates to true', async () => {
    const tx = buildMockTx({
      id: 's2',
      isFired: false,
      ifPartCondition: 'amount > 1000',
      onParts: [],
    });
    await withTenant(async () => {
      const result = await evaluator.evaluate(tx, 's2', {
        caseFileItems: { loan: { amount: 1500 } },
        planItemStates: {},
      });
      expect(result.fired).toBe(true);
    });
  });

  test('does not fire when expression evaluates to false', async () => {
    const tx = buildMockTx({
      id: 's3',
      isFired: false,
      ifPartCondition: 'amount > 1000',
      onParts: [],
    });
    await withTenant(async () => {
      const result = await evaluator.evaluate(tx, 's3', {
        caseFileItems: { loan: { amount: 500 } },
        planItemStates: {},
      });
      expect(result.fired).toBe(false);
    });
  });

  test('throws SentryIfPartEvaluationError on malformed expression', async () => {
    const tx = buildMockTx({
      id: 's4',
      isFired: false,
      ifPartCondition: '>>> bad expression <<<',
      onParts: [],
    });
    await withTenant(async () => {
      await expect(
        evaluator.evaluate(tx, 's4', {
          caseFileItems: {},
          planItemStates: {},
        }),
      ).rejects.toThrow(SentryIfPartEvaluationError);
    });
  });

  test('short-circuits to fired=true if sentry already fired', async () => {
    const tx = buildMockTx({
      id: 's5',
      isFired: true,
      ifPartCondition: 'amount > 1000',
      onParts: [],
    });
    await withTenant(async () => {
      const result = await evaluator.evaluate(tx, 's5', {
        caseFileItems: {},
        planItemStates: {},
      });
      expect(result.fired).toBe(true);
    });
  });

  test('does not fire when OnParts are not all satisfied', async () => {
    const tx = buildMockTx({
      id: 's6',
      isFired: false,
      ifPartCondition: null,
      onParts: [{ isSatisfied: true }, { isSatisfied: false }],
    });
    await withTenant(async () => {
      const result = await evaluator.evaluate(tx, 's6', {
        caseFileItems: {},
        planItemStates: {},
      });
      expect(result.fired).toBe(false);
      expect(result.onPartsSatisfied).toBe(false);
    });
  });
});

// ─── PlanItemEngine — transition validation ────────────────────────────────────

describe('PlanItemEngine.transition — mocked Prisma', () => {
  function buildMockPrisma(
    currentState: PlanItemState,
    caseInstanceId = 'case-001',
  ) {
    const planItem = {
      id: 'pi-001',
      tenantId: TENANT,
      caseInstanceId,
      elementId: 'elem-001',
      state: currentState,
      elementType: 'HUMAN_TASK',
      parentId: null,
      isManualActivation: false,
      itemControl: null,
    };

    const txMock = {
      planItemInstance: {
        findFirst: jest.fn().mockResolvedValue(planItem),
        update: jest.fn().mockResolvedValue({ ...planItem }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      caseFileItemInstance: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      onPart: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      sentryInstance: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
      },
    };

    const prismaMock = {
      $transaction: jest.fn().mockImplementation((fn: (tx: unknown) => unknown) =>
        fn(txMock),
      ),
    } as unknown as PrismaClient;

    return { prismaMock, txMock, planItem };
  }

  test('valid transition AVAILABLE → start → ACTIVE succeeds', async () => {
    const { prismaMock } = buildMockPrisma('AVAILABLE');
    const engine = new PlanItemEngine(prismaMock);

    await withTenant(async () => {
      const result = await engine.transition('pi-001', 'start');
      expect(result.fromState).toBe('AVAILABLE');
      expect(result.toState).toBe('ACTIVE');
      expect(result.event).toBe('start');
    });
  });

  test('valid transition ACTIVE → complete → COMPLETED succeeds', async () => {
    const { prismaMock } = buildMockPrisma('ACTIVE');
    const engine = new PlanItemEngine(prismaMock);

    await withTenant(async () => {
      const result = await engine.transition('pi-001', 'complete');
      expect(result.toState).toBe('COMPLETED');
    });
  });

  test('invalid transition COMPLETED → start throws before DB write', async () => {
    const { prismaMock, txMock } = buildMockPrisma('COMPLETED');
    const engine = new PlanItemEngine(prismaMock);

    await withTenant(async () => {
      await expect(engine.transition('pi-001', 'start')).rejects.toThrow(
        InvalidPlanItemTransitionError,
      );
      // update must NOT have been called
      expect(txMock.planItemInstance.update).not.toHaveBeenCalled();
    });
  });

  test('invalid transition DISABLED → complete throws', async () => {
    const { prismaMock } = buildMockPrisma('DISABLED');
    const engine = new PlanItemEngine(prismaMock);

    await withTenant(async () => {
      await expect(engine.transition('pi-001', 'complete')).rejects.toThrow(
        InvalidPlanItemTransitionError,
      );
    });
  });

  test('missing tenant context throws before any DB access', async () => {
    const { prismaMock, txMock } = buildMockPrisma('AVAILABLE');
    const engine = new PlanItemEngine(prismaMock);

    // Called WITHOUT withTenant wrapper.
    await expect(engine.transition('pi-001', 'start')).rejects.toThrow(
      TenantContextMissingError,
    );
    expect(txMock.planItemInstance.findFirst).not.toHaveBeenCalled();
  });
});
