/**
 * PlanItemEngine — CMMN 1.1 plan item lifecycle state machine.
 *
 * Sentry evaluation now runs INSIDE the same Prisma transaction as the
 * triggering state change, ensuring atomicity across the entire cascade chain.
 *
 * Two transition paths:
 *  1. transition()                   — public API; opens its own $transaction;
 *                                      sentry evaluation runs within that tx.
 *  2. _cascadeTransitionWithinTx()   — called by SentryEvaluator during cascade;
 *                                      uses the already-open tx passed in.
 *
 * Post-commit (outside tx):
 *  - checkAutoComplete checks parent STAGE after every child transition.
 */

import { PrismaClient, PlanItemInstance, PlanItemState, Prisma } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  PlanItemEvent,
  TRANSITION_TABLE,
  TERMINAL_STATES,
  CreatePlanItemInput,
  TransitionBatchInput,
} from '../types/cmmn.zod';
import {
  InvalidLifecycleTransitionException,
  ResourceNotFoundException,
  ConcurrentModificationException,
} from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from './SentryEvaluator';

// ─────────────────────────────────────────────────────────────
// Definition JSON helpers
// ─────────────────────────────────────────────────────────────

interface PlanItemElementDef {
  id: string;
  entryCriteria?: Array<unknown>;
  isBlocking?: boolean;
  manualActivationRule?: { condition?: string };
  requiredRule?: { condition?: string };
}

interface CaseDefinitionJson {
  planItems?: PlanItemElementDef[];
}

interface ItemControl {
  autoComplete?: boolean;
  isBlocking?: boolean;
  required?: boolean;
  requiredRule?: { condition?: string };
  manualActivationRule?: { condition?: string };
}

/**
 * Idempotency check for batch transitions: returns true when `currentState`
 * is already a valid TARGET of the requested event from any from-state in
 * TRANSITION_TABLE. Used to absorb the case where a prior batch item's
 * sentry cascade has already moved this item to its requested target.
 *
 * Example: batch says "complete A, start B". A's complete fires a sentry
 * that cascades B → ACTIVE. When we reach B's "start" request, B is already
 * ACTIVE — exactly the target of `start`. We treat that as idempotent
 * success rather than rejecting with InvalidLifecycleTransition.
 */
function isAlreadyInTargetState(
  currentState: PlanItemState,
  event: PlanItemEvent,
): boolean {
  for (const [key, target] of Object.entries(TRANSITION_TABLE)) {
    if (key.endsWith(`:${event}`) && target === currentState) {
      return true;
    }
  }
  return false;
}

export class PlanItemEngine {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sentryEvaluator: SentryEvaluator,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  async createPlanItem(
    caseInstanceId: string,
    input: CreatePlanItemInput,
  ): Promise<PlanItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    const { item, definitionJson } = await this.prisma.$transaction(async (tx) => {
      const caseInstance = await tx.caseInstance.findFirst({
        where: { id: caseInstanceId, tenantId },
        include: { definition: true },
      });
      if (!caseInstance) throw new ResourceNotFoundException('CaseInstance', caseInstanceId);

      const item = await tx.planItemInstance.create({
        data: {
          tenantId,
          caseInstanceId,
          elementId: input.elementId,
          name: input.name,
          type: input.type,
          parentId: input.parentId ?? null,
          itemControl: (input.itemControl as object | undefined) ?? Prisma.DbNull,
          state: 'AVAILABLE',
        },
      });

      await tx.caseAuditLog.create({
        data: {
          tenantId, caseInstanceId,
          planItemInstanceId: item.id,
          eventType: 'PLAN_ITEM_TRANSITION',
          action: 'create',
          oldState: null, newState: 'AVAILABLE',
          payload: { elementId: input.elementId, type: input.type },
          triggeredBy: userId,
        },
      });

      return { item, definitionJson: caseInstance.definition.jsonDefinition };
    });

    // Post-commit: auto-advance if no entryCriteria
    const elementDef = this.findElementInDefinition(
      definitionJson as CaseDefinitionJson,
      input.elementId,
    );

    if (elementDef) {
      const hasEntryCriteria =
        Array.isArray(elementDef.entryCriteria) && elementDef.entryCriteria.length > 0;

      if (!hasEntryCriteria) {
        const caseVars = await this.loadCaseVariables(caseInstanceId);
        const manualActivation = this.evaluateRuleCondition(
          elementDef.manualActivationRule?.condition, caseVars,
        );
        await this.transition(item.id, manualActivation ? 'enable' : 'start', 'SYSTEM_ENGINE');
      }
    }

    return item;
  }

  // ─────────────────────────────────────────────────────────────
  // PUBLIC TRANSITION — opens its own $transaction
  // ─────────────────────────────────────────────────────────────

  async transition(
    planItemId: string,
    event: PlanItemEvent,
    triggeredBy?: string,
  ): Promise<PlanItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = triggeredBy ?? TenantContext.getUserId();

    const planItem = await this.prisma.planItemInstance.findFirst({
      where: { id: planItemId, tenantId },
    });
    if (!planItem) throw new ResourceNotFoundException('PlanItemInstance', planItemId);

    const targetState = this.resolveTransition(planItem.state, event);

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const current = await tx.planItemInstance.findFirst({
          where: { id: planItemId, tenantId },
        });
        if (!current) throw new ResourceNotFoundException('PlanItemInstance', planItemId);
        if (current.state !== planItem.state) {
          throw new ConcurrentModificationException('PlanItemInstance', planItemId);
        }

        const updated = await tx.planItemInstance.update({
          where: { id: planItemId },
          data: { state: targetState, updatedAt: new Date() },
        });

        await tx.caseAuditLog.create({
          data: {
            tenantId,
            caseInstanceId: planItem.caseInstanceId,
            planItemInstanceId: planItemId,
            eventType: 'PLAN_ITEM_TRANSITION',
            action: event,
            oldState: planItem.state,
            newState: targetState,
            payload: { elementId: planItem.elementId },
            triggeredBy: userId,
          },
        });

        // ── Sentry evaluation WITHIN the same transaction ──
        const itemControl = (planItem.itemControl as ItemControl | null) ?? {};
        const isBlocking = itemControl.isBlocking ?? false;
        const isStartEvent = event === 'start' || event === 'manualStart';

        if (!isBlocking || !isStartEvent) {
          await this.sentryEvaluator.evaluateOnPlanItemTransition(
            tx,
            planItem.elementId,
            event,
            planItem.caseInstanceId,
            tenantId,
            0,
          );
        }

        // ── STAGE cascade termination within same tx ──
        if (planItem.type === 'STAGE' && (event === 'terminate' || event === 'exit')) {
          await this.cascadeTerminateChildrenWithinTx(
            tx, planItemId, planItem.caseInstanceId, tenantId, 0,
          );
        }

        return updated;
      });

      // Post-commit: parent stage auto-complete check (opens its own tx)
      await this.checkAutoComplete(planItem.caseInstanceId, planItem.parentId);

      return updated;
    } catch (err) {
      if (
        err instanceof Error &&
        'code' in err &&
        (err as { code: string }).code === 'P2034'
      ) {
        throw new ConcurrentModificationException('PlanItemInstance', planItemId);
      }
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // BULK TRANSITION — POST /cases/:caseId/plan-items/transition-batch
  // ─────────────────────────────────────────────────────────────

  /**
   * Apply N plan-item transitions atomically inside a single Prisma transaction.
   *
   * Semantics:
   *  - Sequential processing inside the shared tx. Each transition runs the
   *    full sentry cascade before the next starts, so later batch items see
   *    cascaded state changes.
   *  - **Idempotent skip**: if a batch item is already in a valid target
   *    state for its requested event (e.g. a prior cascade already moved it),
   *    the engine reports `{ status: 'ok', idempotent: true }` and continues.
   *  - **Atomic only** in v1: any non-idempotent failure rolls back the whole
   *    batch (Prisma tx propagation). `atomic: false` (best-effort) is not yet
   *    supported — accept-and-ignore in the schema, or extend later without
   *    breaking the default.
   *  - **Payload pass-through**: per-item `payload` is recorded in the audit
   *    row's `payload.batchPayload` field for ops debugging.
   *  - **checkAutoComplete** runs once per unique parent stage AFTER the tx
   *    commits — matches the existing single-transition path.
   *
   * Throws:
   *  - ResourceNotFoundException (404) — case or any planItem not in tenant
   *  - InvalidLifecycleTransitionException (409) — illegal (state, event) pair
   *    that the idempotency check couldn't absorb
   *  - ConcurrentModificationException (409) — Prisma P2034 serialization fail
   */
  async transitionBatch(
    caseInstanceId: string,
    input: TransitionBatchInput,
  ): Promise<{
    results: Array<{
      planItemId: string;
      status: 'ok';
      event: PlanItemEvent;
      oldState: PlanItemState | null;     // null when skipped as idempotent
      newState: PlanItemState;
      idempotent: boolean;
    }>;
    summary: {
      requested: number;
      applied: number;
      idempotent: number;
    };
  }> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    // Validate case belongs to tenant before opening tx (cheaper failure path)
    const caseInstance = await this.prisma.caseInstance.findFirst({
      where: { id: caseInstanceId, tenantId },
      select: { id: true },
    });
    if (!caseInstance) throw new ResourceNotFoundException('CaseInstance', caseInstanceId);

    type RowResult = {
      planItemId: string;
      status: 'ok';
      event: PlanItemEvent;
      oldState: PlanItemState | null;
      newState: PlanItemState;
      idempotent: boolean;
      parentId: string | null;          // collected for post-commit autoComplete
    };

    try {
      const rowResults = await this.prisma.$transaction(async (tx) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const client = tx as any;
        const results: RowResult[] = [];

        for (const t of input.transitions) {
          // Re-read inside tx — picks up cascades from prior batch items
          const item = await client.planItemInstance.findFirst({
            where: { id: t.planItemId, tenantId, caseInstanceId },
          });
          if (!item) {
            throw new ResourceNotFoundException('PlanItemInstance', t.planItemId);
          }

          // Idempotency: if already in a valid target state for this event, skip
          if (isAlreadyInTargetState(item.state as PlanItemState, t.event)) {
            results.push({
              planItemId: item.id,
              status: 'ok',
              event: t.event,
              oldState: null,
              newState: item.state as PlanItemState,
              idempotent: true,
              parentId: item.parentId,
            });
            continue;
          }

          // Validate + resolve target — throws InvalidLifecycleTransitionException
          const targetState = this.resolveTransition(item.state as PlanItemState, t.event);

          // Apply state change
          await client.planItemInstance.update({
            where: { id: item.id },
            data: { state: targetState, updatedAt: new Date() },
          });

          // Audit row carries the batch payload (if supplied) plus a marker
          await client.caseAuditLog.create({
            data: {
              tenantId,
              caseInstanceId,
              planItemInstanceId: item.id,
              eventType: 'PLAN_ITEM_TRANSITION',
              action: t.event,
              oldState: item.state,
              newState: targetState,
              payload: {
                elementId: item.elementId,
                batch: true,
                ...(t.payload !== undefined ? { batchPayload: t.payload } : {}),
              },
              triggeredBy: userId,
            },
          });

          // Sentry cascade (same gating as single transition: skip on isBlocking start)
          const itemControl = (item.itemControl as ItemControl | null) ?? {};
          const isBlocking = itemControl.isBlocking ?? false;
          const isStartEvent = t.event === 'start' || t.event === 'manualStart';
          if (!isBlocking || !isStartEvent) {
            await this.sentryEvaluator.evaluateOnPlanItemTransition(
              tx, item.elementId, t.event, caseInstanceId, tenantId, 0,
            );
          }

          // STAGE cascade termination (same as single-transition path)
          if (item.type === 'STAGE' && (t.event === 'terminate' || t.event === 'exit')) {
            await this.cascadeTerminateChildrenWithinTx(
              tx, item.id, caseInstanceId, tenantId, 0,
            );
          }

          results.push({
            planItemId: item.id,
            status: 'ok',
            event: t.event,
            oldState: item.state as PlanItemState,
            newState: targetState,
            idempotent: false,
            parentId: item.parentId,
          });
        }

        return results;
      });

      // Post-commit: checkAutoComplete on each unique parent stage
      const uniqueParents = new Set(
        rowResults.map((r) => r.parentId).filter((p): p is string => p !== null),
      );
      for (const parentId of uniqueParents) {
        await this.checkAutoComplete(caseInstanceId, parentId);
      }

      // Strip internal parentId before returning
      const results = rowResults.map(({ parentId: _p, ...rest }) => rest);
      const appliedCount = results.filter((r) => !r.idempotent).length;
      const idempotentCount = results.length - appliedCount;

      return {
        results,
        summary: {
          requested: input.transitions.length,
          applied: appliedCount,
          idempotent: idempotentCount,
        },
      };
    } catch (err) {
      if (
        err instanceof Error &&
        'code' in err &&
        (err as { code: string }).code === 'P2034'
      ) {
        throw new ConcurrentModificationException('PlanItemInstance', 'batch');
      }
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CASCADE TRANSITION — called by SentryEvaluator within an open tx
  // ─────────────────────────────────────────────────────────────

  /**
   * Applies a cascaded transition using an already-open Prisma transaction.
   * Does NOT open a new transaction. Does NOT call checkAutoComplete (post-commit
   * only). Re-enters sentry evaluation recursively at depth+1.
   */
  async _cascadeTransitionWithinTx(
    tx: unknown,
    planItemId: string,
    event: 'start' | 'enable' | 'terminate',
    triggeredBy: string,
    depth: number,
  ): Promise<void> {
    const tenantId = TenantContext.getTenantId();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = tx as any;

    const planItem = await client.planItemInstance.findFirst({
      where: { id: planItemId, tenantId },
    });
    if (!planItem) return;

    // Validate and resolve target state
    let targetState: PlanItemState;
    try {
      targetState = this.resolveTransition(planItem.state as PlanItemState, event);
    } catch {
      return; // illegal transition in cascade — skip silently
    }

    // Apply state update
    await client.planItemInstance.update({
      where: { id: planItemId },
      data: { state: targetState, updatedAt: new Date() },
    });

    // Audit log
    await client.caseAuditLog.create({
      data: {
        tenantId,
        caseInstanceId: planItem.caseInstanceId,
        planItemInstanceId: planItemId,
        eventType: 'PLAN_ITEM_TRANSITION',
        action: event,
        oldState: planItem.state,
        newState: targetState,
        payload: { elementId: planItem.elementId, cascadeDepth: depth },
        triggeredBy,
      },
    });

    // isBlocking gate: suppress sentry eval on start for blocking items
    const itemControl = (planItem.itemControl as ItemControl | null) ?? {};
    const isBlocking = itemControl.isBlocking ?? false;
    if (!isBlocking || event !== 'start') {
      await this.sentryEvaluator.evaluateOnPlanItemTransition(
        tx, planItem.elementId, event, planItem.caseInstanceId, tenantId, depth,
      );
    }

    // STAGE cascade termination
    if (planItem.type === 'STAGE' && (event === 'terminate')) {
      await this.cascadeTerminateChildrenWithinTx(
        tx, planItemId, planItem.caseInstanceId, tenantId, depth,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────
  // QUERY
  // ─────────────────────────────────────────────────────────────

  async getPlanItem(planItemId: string): Promise<PlanItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const item = await this.prisma.planItemInstance.findFirst({
      where: { id: planItemId, tenantId },
    });
    if (!item) throw new ResourceNotFoundException('PlanItemInstance', planItemId);
    return item;
  }

  async listPlanItems(caseInstanceId: string): Promise<PlanItemInstance[]> {
    const tenantId = TenantContext.getTenantId();
    return this.prisma.planItemInstance.findMany({
      where: { caseInstanceId, tenantId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getPlanItemAuditLog(planItemId: string) {
    const tenantId = TenantContext.getTenantId();
    const item = await this.prisma.planItemInstance.findFirst({
      where: { id: planItemId, tenantId },
    });
    if (!item) throw new ResourceNotFoundException('PlanItemInstance', planItemId);
    return this.prisma.caseAuditLog.findMany({
      where: { planItemInstanceId: planItemId, tenantId },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ─────────────────────────────────────────────────────────────
  // INTERNAL HELPERS
  // ─────────────────────────────────────────────────────────────

  private resolveTransition(currentState: PlanItemState, event: PlanItemEvent): PlanItemState {
    const key = `${currentState}:${event}`;
    const target = TRANSITION_TABLE[key];
    if (!target) {
      throw new InvalidLifecycleTransitionException({
        planItemId: '(unknown)',
        currentState,
        event,
      });
    }
    return target as PlanItemState;
  }

  /** Recursively terminate all non-terminal children of a STAGE within the open tx. */
  private async cascadeTerminateChildrenWithinTx(
    tx: unknown,
    stageId: string,
    caseInstanceId: string,
    tenantId: string,
    depth: number,
  ): Promise<void> {
    if (depth >= 20) return; // safety bound
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = tx as any;
    const children = await client.planItemInstance.findMany({
      where: { parentId: stageId, tenantId, caseInstanceId },
    });
    for (const child of children) {
      if (!TERMINAL_STATES.includes(child.state as PlanItemState)) {
        await this._cascadeTransitionWithinTx(tx, child.id, 'terminate', 'SYSTEM_ENGINE', depth + 1);
      }
    }
  }

  /** Post-commit: checks whether a parent STAGE should auto-complete. */
  private async checkAutoComplete(
    caseInstanceId: string,
    parentId: string | null,
  ): Promise<void> {
    if (!parentId) return;
    const tenantId = TenantContext.getTenantId();

    const parent = await this.prisma.planItemInstance.findFirst({
      where: { id: parentId, tenantId, type: 'STAGE' },
    });
    if (!parent || parent.state !== 'ACTIVE') return;

    const itemControl = (parent.itemControl as ItemControl | null) ?? {};
    if (!itemControl.autoComplete) return;

    const children = await this.prisma.planItemInstance.findMany({
      where: { parentId, tenantId, caseInstanceId },
    });
    if (children.length === 0) return;

    const caseVars = await this.loadCaseVariables(caseInstanceId);

    const hasBlockingChild = children.some((c: PlanItemInstance) => {
      if (TERMINAL_STATES.includes(c.state as PlanItemState)) return false;
      const ctrl = (c.itemControl as ItemControl | null) ?? {};
      if (ctrl.required === true) return true;
      if (ctrl.requiredRule?.condition) {
        return this.evaluateRuleCondition(ctrl.requiredRule.condition, caseVars);
      }
      return false;
    });

    if (!hasBlockingChild) {
      await this.transition(parentId, 'complete', 'SYSTEM_ENGINE');
    }
  }

  private findElementInDefinition(
    json: CaseDefinitionJson,
    elementId: string,
  ): PlanItemElementDef | undefined {
    return json.planItems?.find((el) => el.id === elementId);
  }

  private evaluateRuleCondition(condition: string | undefined, variables: Record<string, unknown>): boolean {
    if (!condition) return false;
    try {
      return this.sentryEvaluator.evaluateCondition(condition, variables);
    } catch {
      return false;
    }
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
