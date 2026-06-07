/**
 * CaseInstanceEngine — CMMN 1.1 case-instance lifecycle state machine.
 *
 * Operates at the CaseInstance level (distinct from PlanItemEngine which
 * operates per plan item). Each transition runs in a single Prisma
 * transaction that:
 *   1. Validates the (state, event) pair against CASE_INSTANCE_TRANSITION_TABLE.
 *   2. Updates the CaseInstance.state.
 *   3. Cascades to plan items where applicable.
 *   4. Writes a CASE_LIFECYCLE_TRANSITION audit row (plus PLAN_ITEM_TRANSITION
 *      rows for each cascaded plan-item state change).
 *
 * Cascade semantics:
 *   suspend    → all ACTIVE plan items → SUSPENDED, suspendedByCase=true
 *   resume     → all plan items with suspendedByCase=true → ACTIVE, flag cleared
 *   terminate  → all non-terminal plan items → TERMINATED
 *   complete   → precondition check only (reject if required items non-terminal)
 *   close      → no cascade
 *
 * Required-item check for `complete`: mirrors stage autoComplete semantics
 * (CMMN 1.1 §8.4.4). An item is "required" if itemControl.required === true
 * OR itemControl.requiredRule.condition evaluates true against case variables.
 */

import { PrismaClient, CaseInstance, PlanItemInstance, PlanItemState } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  CaseInstanceEvent,
  CASE_INSTANCE_TRANSITION_TABLE,
  TERMINAL_STATES,
} from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  ConcurrentModificationException,
  InvalidCaseLifecycleTransitionException,
  CaseHasActiveRequiredItemsException,
} from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from './SentryEvaluator';

interface ItemControl {
  required?: boolean;
  requiredRule?: { condition?: string };
}

export class CaseInstanceEngine {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sentryEvaluator: SentryEvaluator,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // PUBLIC API — one entry per allowed event
  // ─────────────────────────────────────────────────────────────

  complete(caseInstanceId: string, reason?: string): Promise<CaseInstance> {
    return this.applyEvent(caseInstanceId, 'complete', reason);
  }
  suspend(caseInstanceId: string, reason?: string): Promise<CaseInstance> {
    return this.applyEvent(caseInstanceId, 'suspend', reason);
  }
  resume(caseInstanceId: string, reason?: string): Promise<CaseInstance> {
    return this.applyEvent(caseInstanceId, 'resume', reason);
  }
  terminate(caseInstanceId: string, reason?: string): Promise<CaseInstance> {
    return this.applyEvent(caseInstanceId, 'terminate', reason);
  }
  close(caseInstanceId: string, reason?: string): Promise<CaseInstance> {
    return this.applyEvent(caseInstanceId, 'close', reason);
  }

  // ─────────────────────────────────────────────────────────────
  // CORE TRANSITION
  // ─────────────────────────────────────────────────────────────

  private async applyEvent(
    caseInstanceId: string,
    event: CaseInstanceEvent,
    reason?: string,
  ): Promise<CaseInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    const caseInstance = await this.prisma.caseInstance.findFirst({
      where: { id: caseInstanceId, tenantId },
    });
    if (!caseInstance) throw new ResourceNotFoundException('CaseInstance', caseInstanceId);

    const targetState = this.resolveTransition(caseInstance.state, event, caseInstanceId);

    // `complete` has a precondition check that must run before the tx.
    if (event === 'complete') {
      await this.assertNoOpenRequiredItems(caseInstanceId);
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        // Re-read inside tx for optimistic concurrency
        const current = await tx.caseInstance.findFirst({
          where: { id: caseInstanceId, tenantId },
        });
        if (!current) throw new ResourceNotFoundException('CaseInstance', caseInstanceId);
        if (current.state !== caseInstance.state) {
          throw new ConcurrentModificationException('CaseInstance', caseInstanceId);
        }

        const oldState = current.state;

        const updated = await tx.caseInstance.update({
          where: { id: caseInstanceId },
          data: { state: targetState, updatedAt: new Date() },
        });

        // Cascade to plan items (within same tx)
        let cascadeCount = 0;
        if (event === 'suspend') {
          cascadeCount = await this.cascadeSuspend(tx, caseInstanceId, tenantId, userId);
        } else if (event === 'resume') {
          cascadeCount = await this.cascadeResume(tx, caseInstanceId, tenantId, userId);
        } else if (event === 'terminate') {
          cascadeCount = await this.cascadeTerminate(tx, caseInstanceId, tenantId, userId);
        }

        // Case-level audit row
        await tx.caseAuditLog.create({
          data: {
            tenantId,
            caseInstanceId,
            eventType: 'CASE_LIFECYCLE_TRANSITION',
            action: event,
            oldState,
            newState: targetState,
            payload: {
              cascadedPlanItems: cascadeCount,
              ...(reason ? { reason } : {}),
            },
            triggeredBy: userId,
          },
        });

        return updated;
      });

      return updated;
    } catch (err) {
      if (
        err instanceof Error &&
        'code' in err &&
        (err as { code: string }).code === 'P2034'
      ) {
        throw new ConcurrentModificationException('CaseInstance', caseInstanceId);
      }
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CASCADE HELPERS — operate inside the caller's open tx
  // ─────────────────────────────────────────────────────────────

  /**
   * Suspend cascade: every ACTIVE plan item → SUSPENDED, suspendedByCase=true.
   * Audit row written per cascaded item.
   */
  private async cascadeSuspend(
    tx: unknown,
    caseInstanceId: string,
    tenantId: string,
    userId: string,
  ): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = tx as any;
    const items = await client.planItemInstance.findMany({
      where: { caseInstanceId, tenantId, state: 'ACTIVE' },
    });
    for (const item of items) {
      await client.planItemInstance.update({
        where: { id: item.id },
        data: { state: 'SUSPENDED', suspendedByCase: true, updatedAt: new Date() },
      });
      await this.writePlanItemCascadeAudit(
        client, tenantId, caseInstanceId, item, 'ACTIVE', 'SUSPENDED', 'suspend', userId,
      );
    }
    return items.length;
  }

  /**
   * Resume cascade: every plan item with suspendedByCase=true → ACTIVE, flag cleared.
   * Items independently suspended (suspendedByCase=false) are intentionally left alone.
   */
  private async cascadeResume(
    tx: unknown,
    caseInstanceId: string,
    tenantId: string,
    userId: string,
  ): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = tx as any;
    const items = await client.planItemInstance.findMany({
      where: {
        caseInstanceId, tenantId,
        state: 'SUSPENDED',
        suspendedByCase: true,
      },
    });
    for (const item of items) {
      await client.planItemInstance.update({
        where: { id: item.id },
        data: { state: 'ACTIVE', suspendedByCase: false, updatedAt: new Date() },
      });
      await this.writePlanItemCascadeAudit(
        client, tenantId, caseInstanceId, item, 'SUSPENDED', 'ACTIVE', 'resume', userId,
      );
    }
    return items.length;
  }

  /**
   * Terminate cascade: every non-terminal plan item → TERMINATED.
   * Uses a single bulk update + per-item audit rows. Does NOT re-enter the
   * sentry cascade — case-level terminate is operator-initiated and short-circuits
   * normal sentry evaluation (the case is going away regardless).
   */
  private async cascadeTerminate(
    tx: unknown,
    caseInstanceId: string,
    tenantId: string,
    userId: string,
  ): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = tx as any;
    const items = (await client.planItemInstance.findMany({
      where: {
        caseInstanceId, tenantId,
        state: { notIn: TERMINAL_STATES },
      },
    })) as PlanItemInstance[];
    for (const item of items) {
      await client.planItemInstance.update({
        where: { id: item.id },
        data: { state: 'TERMINATED', updatedAt: new Date() },
      });
      await this.writePlanItemCascadeAudit(
        client, tenantId, caseInstanceId, item,
        item.state, 'TERMINATED', 'terminate', userId,
      );
    }
    return items.length;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async writePlanItemCascadeAudit(
    client: any,
    tenantId: string,
    caseInstanceId: string,
    item: PlanItemInstance,
    oldState: PlanItemState | string,
    newState: PlanItemState,
    action: string,
    userId: string,
  ): Promise<void> {
    await client.caseAuditLog.create({
      data: {
        tenantId,
        caseInstanceId,
        planItemInstanceId: item.id,
        eventType: 'SYSTEM_CASCADE',
        action,
        oldState,
        newState,
        payload: {
          elementId: item.elementId,
          source: 'CASE_LIFECYCLE',
        },
        triggeredBy: userId,
      },
    });
  }

  // ─────────────────────────────────────────────────────────────
  // PRECONDITION: complete
  // ─────────────────────────────────────────────────────────────

  /**
   * Rejects `complete` if any plan item is both REQUIRED and not yet in a
   * terminal state. Mirrors stage autoComplete (CMMN 1.1 §8.4.4).
   *
   * Required = itemControl.required === true OR itemControl.requiredRule.condition
   * evaluates true against current case variables.
   */
  private async assertNoOpenRequiredItems(caseInstanceId: string): Promise<void> {
    const tenantId = TenantContext.getTenantId();
    const items = await this.prisma.planItemInstance.findMany({
      where: {
        caseInstanceId, tenantId,
        state: { notIn: TERMINAL_STATES },
      },
    });
    if (items.length === 0) return;

    const caseVars = await this.loadCaseVariables(caseInstanceId);

    const blocking = items.filter((item) => {
      const ctrl = (item.itemControl as ItemControl | null) ?? {};
      if (ctrl.required === true) return true;
      if (ctrl.requiredRule?.condition) {
        try {
          return this.sentryEvaluator.evaluateCondition(ctrl.requiredRule.condition, caseVars);
        } catch {
          return false;
        }
      }
      return false;
    });

    if (blocking.length > 0) {
      throw new CaseHasActiveRequiredItemsException({
        caseInstanceId,
        openRequiredItems: blocking.map((b) => ({
          id: b.id,
          elementId: b.elementId,
          state: b.state,
        })),
      });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // INTERNAL HELPERS
  // ─────────────────────────────────────────────────────────────

  private resolveTransition(
    currentState: string,
    event: CaseInstanceEvent,
    caseInstanceId: string,
  ) {
    const key = `${currentState}:${event}`;
    const target = CASE_INSTANCE_TRANSITION_TABLE[key];
    if (!target) {
      throw new InvalidCaseLifecycleTransitionException({
        caseInstanceId,
        currentState,
        event,
      });
    }
    return target;
  }

  private async loadCaseVariables(caseInstanceId: string): Promise<Record<string, unknown>> {
    const tenantId = TenantContext.getTenantId();
    const items = await this.prisma.caseFileItemInstance.findMany({
      where: { caseInstanceId, tenantId },
      select: { definitionRef: true, data: true },
    });
    const vars: Record<string, unknown> = {};
    for (const item of items) {
      vars[item.definitionRef] = item.data ?? null;
    }
    return vars;
  }
}
