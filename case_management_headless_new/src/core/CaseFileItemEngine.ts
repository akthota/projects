/**
 * CaseFileItemEngine.ts
 *
 * Manages CaseFileItemInstance state transitions and dispatches OnPart
 * satisfaction signals to any sentries watching for file-item events.
 *
 * Supported CaseFileItem transitions (CMMN 1.1 §8.4):
 *   UNDEFINED  → [create]   → AVAILABLE
 *   AVAILABLE  → [update]   → AVAILABLE   (data mutation, state unchanged)
 *   AVAILABLE  → [delete]   → DISCARDED
 *   AVAILABLE  → [addChild] → AVAILABLE   (fires sentry onPart)
 *   * → [replace] / [addReference] / [removeReference] / [removeChild]
 *         → AVAILABLE   (spec-defined file-item events, state stays AVAILABLE)
 *
 * Each mutating operation:
 *   1. Loads the item with tenantId guard.
 *   2. Validates the transition.
 *   3. Executes inside a prisma.$transaction for atomicity.
 *   4. Writes an AuditLog entry.
 *   5. Notifies the SentryEvaluator for any watching CaseFileItemOnParts.
 */

import { PrismaClient, CaseFileItemState, StandardEvent } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  CaseFileItemNotFoundError,
  CaseFileItemMultiplicityError,
} from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from './SentryEvaluator';
import { SentryEvalContext } from '../types/cmmn.zod';

// ─── Transition map ───────────────────────────────────────────────────────────

const FILE_ITEM_TRANSITIONS: Record<
  CaseFileItemState,
  Partial<Record<StandardEvent, CaseFileItemState>>
> = {
  UNDEFINED: {
    create: 'AVAILABLE',
  },
  AVAILABLE: {
    update: 'AVAILABLE',
    delete: 'DISCARDED',
    addChild: 'AVAILABLE',
    removeChild: 'AVAILABLE',
    addReference: 'AVAILABLE',
    removeReference: 'AVAILABLE',
    replace: 'AVAILABLE',
  },
  DISCARDED: {
    // Terminal — no transitions.
  },
};

// ─── Engine ───────────────────────────────────────────────────────────────────

export class CaseFileItemEngine {
  private readonly evaluator: SentryEvaluator;

  constructor(private readonly prisma: PrismaClient) {
    this.evaluator = new SentryEvaluator(prisma);
  }

  /**
   * Apply `transition` to a CaseFileItemInstance.
   * Atomically updates state + data, logs the event, and notifies sentries.
   */
  async applyTransition(
    caseFileItemId: string,
    transition: StandardEvent,
    newData?: unknown,
  ): Promise<{ id: string; fromState: CaseFileItemState; toState: CaseFileItemState }> {
    const tenantId = TenantContext.requireTenantId();
    const triggeredBy = TenantContext.currentUserId();

    return this.prisma.$transaction(async (tx) => {
      // ── Load & guard ─────────────────────────────────────────────────────
      const item = await tx.caseFileItemInstance.findFirst({
        where: { id: caseFileItemId, tenantId },
      });
      if (!item) throw new CaseFileItemNotFoundError(caseFileItemId);

      const fromState = item.state as CaseFileItemState;
      const allowed = FILE_ITEM_TRANSITIONS[fromState];
      const toState = allowed?.[transition as keyof typeof allowed];

      if (toState === undefined) {
        throw new CaseFileItemMultiplicityError(
          item.name,
          `transition "${transition}" is invalid from state "${fromState}"`,
        );
      }

      // ── Multiplicity guard for create ─────────────────────────────────
      if (transition === 'create' && item.multiplicity === 'ZeroOrOne') {
        const existing = await tx.caseFileItemInstance.count({
          where: {
            tenantId,
            caseInstanceId: item.caseInstanceId,
            name: item.name,
            state: 'AVAILABLE',
          },
        });
        if (existing > 0) {
          throw new CaseFileItemMultiplicityError(item.name, 'ZeroOrOne');
        }
      }

      // ── Persist ───────────────────────────────────────────────────────
      await tx.caseFileItemInstance.update({
        where: { id: caseFileItemId },
        data: {
          state: toState,
          ...(newData !== undefined ? { data: newData as object } : {}),
          updatedAt: new Date(),
        },
      });

      // ── Audit log ─────────────────────────────────────────────────────
      await tx.auditLog.create({
        data: {
          tenantId,
          caseInstanceId: item.caseInstanceId,
          action: 'CASE_FILE_ITEM_CHANGE',
          fromState,
          toState,
          triggeredBy,
          payload: { caseFileItemId, transition, newData: newData ?? null },
        },
      });

      // ── Notify sentries watching this file item ────────────────────────
      const watchingSentries = await tx.onPart.findMany({
        where: {
          tenantId,
          type: 'CaseFileItemOnPart',
          sourceCaseFileItemId: caseFileItemId,
          caseFileItemTransition: transition,
          isSatisfied: false,
        },
        select: { sentryId: true },
        distinct: ['sentryId'],
      });

      if (watchingSentries.length > 0) {
        const context = await this.buildEvalContext(tx, item.caseInstanceId);

        for (const { sentryId } of watchingSentries) {
          await this.evaluator.satisfyOnParts(
            tx,
            sentryId,
            caseFileItemId,
            transition,
          );
          await this.evaluator.evaluate(tx, sentryId, context);
        }
      }

      return { id: caseFileItemId, fromState, toState };
    });
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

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
