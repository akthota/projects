/**
 * SentryEvaluator.ts
 *
 * Evaluates whether a SentryInstance should fire given the current engine state.
 *
 * Sentry firing rules (CMMN 1.1 §8.5):
 *   A sentry fires when:
 *     ALL OnParts are satisfied
 *     AND the IfPart expression (if present) evaluates to true.
 *
 *   EntryCriteria / ExitCriteria arrays use OR semantics at the PlanItem level:
 *   the PlanItem acts if ANY of its associated sentries fires.
 *
 * IfPart expressions are evaluated using the `expr-eval` library as a
 * lightweight, safe sandbox (no `eval`, no access to Node globals).
 * The expression context is a flat object of case file item data merged
 * with plan item states.
 */

import { Parser } from 'expr-eval';
import { PrismaClient, OnPart, SentryInstance, StandardEvent } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  SentryIfPartEvaluationError,
  SentryNotFoundError,
} from '../exceptions/CMMNExceptions';
import { SentryEvalContext } from '../types/cmmn.zod';

const parser = new Parser({
  operators: {
    logical: true,
    comparison: true,
    in: true,
  },
});

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SentryWithOnParts extends SentryInstance {
  onParts: OnPart[];
}

export interface SentryFireResult {
  sentryId: string;
  fired: boolean;
  onPartsSatisfied: boolean;
  ifPartResult: boolean;
}

// ─── SentryEvaluator ─────────────────────────────────────────────────────────

export class SentryEvaluator {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Marks the OnPart(s) in the given sentry that match `sourceId` + `event`
   * as satisfied inside an existing Prisma transaction.
   *
   * This is called by PlanItemEngine/CaseFileItemEngine immediately after a
   * state transition commits, so the sentry state is always up to date.
   */
  async satisfyOnParts(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    sentryId: string,
    sourceId: string,
    event: StandardEvent,
  ): Promise<void> {
    const tenantId = TenantContext.requireTenantId();

    await tx.onPart.updateMany({
      where: {
        tenantId,
        sentryId,
        isSatisfied: false,
        OR: [
          // PlanItemOnPart match
          { type: 'PlanItemOnPart', sourcePlanItemId: sourceId, standardEvent: event },
          // CaseFileItemOnPart match
          {
            type: 'CaseFileItemOnPart',
            sourceCaseFileItemId: sourceId,
            caseFileItemTransition: event,
          },
        ],
      },
      data: { isSatisfied: true },
    });
  }

  /**
   * Evaluates whether a single sentry should fire.
   *
   * Does NOT write to the DB — callers decide what to do with the result.
   * Called after OnPart updates are already flushed so the DB reflects the
   * latest satisfaction state.
   */
  async evaluate(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    sentryId: string,
    context: SentryEvalContext,
  ): Promise<SentryFireResult> {
    const tenantId = TenantContext.requireTenantId();

    const sentry = await tx.sentryInstance.findFirst({
      where: { id: sentryId, tenantId },
      include: { onParts: true },
    });

    if (!sentry) {
      throw new SentryNotFoundError(sentryId);
    }

    // Already fired — short-circuit.
    if (sentry.isFired) {
      return { sentryId, fired: true, onPartsSatisfied: true, ifPartResult: true };
    }

    // ── OnPart check (ALL must be satisfied) ──────────────────────────────
    const onPartsSatisfied =
      sentry.onParts.length === 0 ||
      sentry.onParts.every((op) => op.isSatisfied);

    if (!onPartsSatisfied) {
      return { sentryId, fired: false, onPartsSatisfied: false, ifPartResult: false };
    }

    // ── IfPart check ──────────────────────────────────────────────────────
    const ifPartResult = this.evaluateIfPart(
      sentryId,
      sentry.ifPartCondition,
      context,
    );

    const fired = ifPartResult;

    if (fired) {
      await tx.sentryInstance.update({
        where: { id: sentryId },
        data: { isFired: true },
      });
    }

    return { sentryId, fired, onPartsSatisfied, ifPartResult };
  }

  /**
   * Evaluates all sentries associated with a PlanItem (either as entry or
   * exit criteria) and returns those that fired.
   *
   * Semantics: EntryCriteria/ExitCriteria use OR — returns ALL that fired
   * (caller decides whether to act if the list is non-empty).
   */
  async evaluateCriteriaForPlanItem(
    tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
    planItemInstanceId: string,
    isEntry: boolean,
    context: SentryEvalContext,
  ): Promise<SentryFireResult[]> {
    const tenantId = TenantContext.requireTenantId();

    const sentries = await tx.sentryInstance.findMany({
      where: { tenantId, planItemInstanceId, isEntryCriterion: isEntry },
      select: { id: true },
    });

    const results: SentryFireResult[] = [];
    for (const s of sentries) {
      const result = await this.evaluate(tx, s.id, context);
      results.push(result);
    }
    return results;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private evaluateIfPart(
    sentryId: string,
    expression: string | null,
    context: SentryEvalContext,
  ): boolean {
    // No IfPart → always true.
    if (!expression) return true;

    // Build a flat evaluation scope: all case file item data fields at top
    // level, plus planItem state keys prefixed with "state_".
    const scope: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(context.caseFileItems)) {
      if (value !== null && typeof value === 'object') {
        Object.assign(scope, value as Record<string, unknown>);
      } else {
        scope[key] = value;
      }
    }

    for (const [elementId, state] of Object.entries(context.planItemStates)) {
      scope[`state_${elementId}`] = state;
    }

    try {
      const result = parser.evaluate(expression, scope);
      return Boolean(result);
    } catch (err) {
      throw new SentryIfPartEvaluationError(
        sentryId,
        expression,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
