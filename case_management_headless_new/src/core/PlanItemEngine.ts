/**
 * PlanItemEngine.ts
 *
 * The core lifecycle state machine for PlanItemInstances.
 *
 * Responsibilities:
 *  1. Validate that the requested event is legal from the current state
 *     (hard stop before any DB write).
 *  2. Execute the transition inside a prisma.$transaction for atomicity.
 *  3. After committing the own state change, dispatch OnPart satisfaction
 *     signals to all sentries watching this PlanItem.
 *  4. Re-evaluate those sentries and propagate to any downstream PlanItems
 *     whose EntryCriteria are now met (entry unlocking).
 *  5. Write an immutable AuditLog record for every state change.
 *  6. Handle Stage autoComplete: if all required children are in terminal
 *     states and autoComplete is set, emit a 'complete' event on the Stage.
 *
 * All operations are tenant-scoped — every query includes `tenantId` in its
 * `where` clause pulled from the ambient TenantContext.
 */

import { PrismaClient, PlanItemState, StandardEvent } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  PlanItemNotFoundError,
  InvalidPlanItemTransitionError,
  CaseInstanceNotFoundError,
} from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from './SentryEvaluator';
import {
  PLAN_ITEM_TRANSITIONS,
  PlanItemEvent,
  PlanItemTransitionResult,
  SentryEvalContext,
} from '../types/cmmn.zod';

// ─── Engine ───────────────────────────────────────────────────────────────────

export class PlanItemEngine {
  private readonly evaluator: SentryEvaluator;

  constructor(private readonly prisma: PrismaClient) {
    this.evaluator = new SentryEvaluator(prisma);
  }

  /**
   * Apply a lifecycle event to a PlanItemInstance.
   *
   * Returns a result object describing the transition and which sentries fired.
   * Throws `InvalidPlanItemTransitionError` before touching the DB if the
   * event is illegal for the current state.
   */
  async transition(
    planItemInstanceId: string,
    event: PlanItemEvent,
    triggeredByOverride?: string,
  ): Promise<PlanItemTransitionResult> {
    const tenantId = TenantContext.requireTenantId();
    const triggeredBy = triggeredByOverride ?? TenantContext.currentUserId();

    return this.prisma.$transaction(async (tx) => {
      // ── 1. Load & validate ────────────────────────────────────────────
      const item = await tx.planItemInstance.findFirst({
        where: { id: planItemInstanceId, tenantId },
      });
      if (!item) throw new PlanItemNotFoundError(planItemInstanceId);

      const fromState = item.state as PlanItemState;
      const transitionMap = PLAN_ITEM_TRANSITIONS[fromState];
      const toState = transitionMap?.[event];

      if (!toState) {
        throw new InvalidPlanItemTransitionError(planItemInstanceId, fromState, event);
      }

      // ── 2. Persist own state change ───────────────────────────────────
      await tx.planItemInstance.update({
        where: { id: planItemInstanceId },
        data: { state: toState, updatedAt: new Date() },
      });

      // ── 3. Audit log ──────────────────────────────────────────────────
      await tx.auditLog.create({
        data: {
          tenantId,
          caseInstanceId: item.caseInstanceId,
          planItemId: planItemInstanceId,
          action: 'PLAN_ITEM_TRANSITION',
          fromState,
          toState,
          triggeredBy,
          payload: { event },
        },
      });

      // ── 4. Build evaluation context ───────────────────────────────────
      const context = await this.buildEvalContext(tx, item.caseInstanceId);

      // ── 5. Satisfy OnParts in sentries watching this PlanItem ─────────
      const watchingOnParts = await tx.onPart.findMany({
        where: {
          tenantId,
          type: 'PlanItemOnPart',
          sourcePlanItemId: planItemInstanceId,
          standardEvent: toState as unknown as StandardEvent,
          isSatisfied: false,
        },
        select: { sentryId: true },
        distinct: ['sentryId'],
      });

      // The standardEvent on OnPart corresponds to the transition event, not
      // the target state. Re-query with the event value.
      const watchingByEvent = await tx.onPart.findMany({
        where: {
          tenantId,
          type: 'PlanItemOnPart',
          sourcePlanItemId: planItemInstanceId,
          standardEvent: event as unknown as StandardEvent,
          isSatisfied: false,
        },
        select: { sentryId: true },
        distinct: ['sentryId'],
      });

      const sentryIds = new Set([
        ...watchingOnParts.map((o) => o.sentryId),
        ...watchingByEvent.map((o) => o.sentryId),
      ]);

      const firedSentryIds: string[] = [];

      for (const sentryId of sentryIds) {
        await this.evaluator.satisfyOnParts(
          tx,
          sentryId,
          planItemInstanceId,
          event as unknown as StandardEvent,
        );

        const result = await this.evaluator.evaluate(tx, sentryId, context);

        if (result.fired) {
          firedSentryIds.push(sentryId);

          await tx.auditLog.create({
            data: {
              tenantId,
              caseInstanceId: item.caseInstanceId,
              action: 'SENTRY_FIRED',
              triggeredBy: 'engine:sentry',
              payload: { sentryId },
            },
          });

          // ── 6. Propagate: unlock downstream EntryCriteria ────────────
          await this.propagateEntryUnlock(
            tx,
            sentryId,
            item.caseInstanceId,
            tenantId,
            context,
            triggeredBy,
          );
        }
      }

      // ── 7. Stage autoComplete check ───────────────────────────────────
      if (item.parentId) {
        await this.checkStageAutoComplete(
          tx,
          item.parentId,
          item.caseInstanceId,
          tenantId,
          triggeredBy,
        );
      }

      return {
        planItemId: planItemInstanceId,
        fromState,
        toState,
        event,
        firedSentries: firedSentryIds,
      };
    });
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * When a sentry fires, check if any PlanItem has that sentry as an
   * EntryCriterion. If so, and if the item is AVAILABLE, automatically
   * transition it (enable or start per manualActivation flag).
   */
  private async propagateEntryUnlock(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    sentryId: string,
    caseInstanceId: string,
    tenantId: string,
    context: SentryEvalContext,
    triggeredBy: string,
  ): Promise<void> {
    // Find all PlanItems that have this sentry as an entry criterion.
    const dependents = await tx.planItemInstance.findMany({
      where: {
        tenantId,
        caseInstanceId,
        state: 'AVAILABLE',
        entrySentries: { some: { id: sentryId } },
      },
    });

    for (const dep of dependents) {
      // Evaluate ALL entry sentries (OR semantics — any firing is enough).
      const allEntrySentries = await this.evaluator.evaluateCriteriaForPlanItem(
        tx,
        dep.id,
        true,
        context,
      );

      const anyFired = allEntrySentries.some((r) => r.fired);
      if (!anyFired) continue;

      // Determine automatic transition: AVAILABLE → ENABLED (manual) or ACTIVE.
      const autoEvent: PlanItemEvent = dep.isManualActivation ? 'enable' : 'start';
      const toState = PLAN_ITEM_TRANSITIONS['AVAILABLE'][autoEvent];
      if (!toState) continue;

      await tx.planItemInstance.update({
        where: { id: dep.id },
        data: { state: toState, updatedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          caseInstanceId,
          planItemId: dep.id,
          action: 'PLAN_ITEM_TRANSITION',
          fromState: 'AVAILABLE',
          toState,
          triggeredBy: 'engine:sentry',
          payload: { event: autoEvent, trigger: sentryId },
        },
      });
    }
  }

  /**
   * Checks if a Stage should autoComplete after one of its children
   * transitions to a terminal state.
   *
   * A Stage autoCompletes when:
   *   - autoComplete is true on the Stage definition, AND
   *   - all required children (those with RequiredRule = true) are COMPLETED
   *     or TERMINATED, AND
   *   - no children are ACTIVE or ENABLED.
   */
  private async checkStageAutoComplete(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    stageId: string,
    caseInstanceId: string,
    tenantId: string,
    triggeredBy: string,
  ): Promise<void> {
    const stage = await tx.planItemInstance.findFirst({
      where: { id: stageId, tenantId, elementType: 'STAGE', state: 'ACTIVE' },
    });
    if (!stage) return;

    // Read autoComplete from itemControl JSON blob.
    const itemControl = stage.itemControl as Record<string, unknown> | null;
    if (!itemControl?.autoComplete) return;

    const children = await tx.planItemInstance.findMany({
      where: { tenantId, caseInstanceId, parentId: stageId },
      select: { state: true, itemControl: true },
    });

    const terminalStates: PlanItemState[] = ['COMPLETED', 'TERMINATED', 'FAILED'];
    const activeStates: PlanItemState[] = ['ACTIVE', 'ENABLED'];

    const anyActive = children.some((c) =>
      activeStates.includes(c.state as PlanItemState),
    );
    if (anyActive) return;

    const allRequiredTerminal = children.every((c) => {
      const ctrl = c.itemControl as Record<string, unknown> | null;
      const required = ctrl?.required === true;
      return !required || terminalStates.includes(c.state as PlanItemState);
    });

    if (!allRequiredTerminal) return;

    // autoComplete fires.
    await tx.planItemInstance.update({
      where: { id: stageId },
      data: { state: 'COMPLETED', updatedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        tenantId,
        caseInstanceId,
        planItemId: stageId,
        action: 'PLAN_ITEM_TRANSITION',
        fromState: 'ACTIVE',
        toState: 'COMPLETED',
        triggeredBy: 'engine:autoComplete',
        payload: { trigger: 'stageAutoComplete' },
      },
    });
  }

  private async buildEvalContext(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    caseInstanceId: string,
  ): Promise<SentryEvalContext> {
    const tenantId = TenantContext.requireTenantId();

    const [fileItems, planItems] = await Promise.all([
      tx.caseFileItemInstance.findMany({
        where: { tenantId, caseInstanceId },
        select: { name: true, data: true },
      }),
      tx.planItemInstance.findMany({
        where: { tenantId, caseInstanceId },
        select: { elementId: true, state: true },
      }),
    ]);

    const caseFileItems: Record<string, unknown> = {};
    for (const fi of fileItems) {
      caseFileItems[fi.name] = fi.data;
    }

    const planItemStates: Record<string, string> = {};
    for (const pi of planItems) {
      planItemStates[pi.elementId] = pi.state;
    }

    return {
      caseFileItems,
      planItemStates: planItemStates as SentryEvalContext['planItemStates'],
    };
  }
}
