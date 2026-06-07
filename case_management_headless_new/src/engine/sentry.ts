/**
 * Sentry Evaluation Engine
 *
 * A Sentry fires when ALL its OnParts are satisfied AND its IfPart evaluates to true.
 * Entry/ExitCriteria arrays use OR semantics: any one satisfied sentry activates the criterion.
 *
 * Trigger mechanism:
 *   - PlanItemOnPart: reacts to a peer PlanItem reaching a specific lifecycle state (standardEvent).
 *   - CaseFileItemOnPart: reacts to a CaseFileItem data transition (create/update/delete etc.).
 *
 * Usage:
 *   1. Call notifyPlanItemTransition() after every PlanItem state change.
 *   2. Call notifyCaseFileItemChange() after every CaseFileItem mutation.
 *   3. Both functions return arrays of PlanItem IDs whose entry/exit criteria were just satisfied.
 */

/**
 * Sentry Evaluation Engine
 *
 * A SentryInstance fires when ALL its OnParts are satisfied AND its IfPart evaluates to true.
 * EntryCriteria / ExitCriteria arrays use OR semantics (any one firing satisfies the criterion).
 */

import { prisma } from '../lib/prisma';
import { evaluateFEEL, FEELContext } from './feel';

export interface SentryFireResult {
  planItemId: string;    // planItemInstanceId of the affected plan item
  sentryId: string;
  isEntryCriterion: boolean;
}

// ─── PlanItem transition notification ────────────────────────────────────────

export async function notifyPlanItemTransition(
  tenantId: string,
  planItemId: string,
  event: string,
  feelContext: FEELContext
): Promise<SentryFireResult[]> {
  const matchingOnParts = await prisma.onPart.findMany({
    where: { tenantId, type: 'PlanItemOnPart', sourcePlanItemId: planItemId, standardEvent: event as any, isSatisfied: false },
  });
  if (matchingOnParts.length === 0) return [];

  await prisma.onPart.updateMany({
    where: { id: { in: matchingOnParts.map((op) => op.id) }, tenantId },
    data: { isSatisfied: true },
  });

  const sentryIds = [...new Set(matchingOnParts.map((op) => op.sentryId))];
  return evaluateSentries(tenantId, sentryIds, feelContext);
}

// ─── CaseFileItem change notification ────────────────────────────────────────

export async function notifyCaseFileItemChange(
  tenantId: string,
  caseFileItemId: string,
  transition: string,
  feelContext: FEELContext
): Promise<SentryFireResult[]> {
  const matchingOnParts = await prisma.onPart.findMany({
    where: { tenantId, type: 'CaseFileItemOnPart', sourceCaseFileItemId: caseFileItemId, caseFileItemTransition: transition as any, isSatisfied: false },
  });
  if (matchingOnParts.length === 0) return [];

  await prisma.onPart.updateMany({
    where: { id: { in: matchingOnParts.map((op) => op.id) }, tenantId },
    data: { isSatisfied: true },
  });

  const sentryIds = [...new Set(matchingOnParts.map((op) => op.sentryId))];
  return evaluateSentries(tenantId, sentryIds, feelContext);
}

// ─── Core evaluation ──────────────────────────────────────────────────────────

async function evaluateSentries(
  tenantId: string,
  sentryIds: string[],
  feelContext: FEELContext
): Promise<SentryFireResult[]> {
  const firedResults: SentryFireResult[] = [];

  const sentries = await prisma.sentryInstance.findMany({
    where: { id: { in: sentryIds }, tenantId, isFired: false },
    include: { onParts: true },
  });

  for (const sentry of sentries) {
    const allOnPartsSatisfied = sentry.onParts.length === 0 || sentry.onParts.every((op) => op.isSatisfied);
    if (!allOnPartsSatisfied) continue;

    if (sentry.ifPartCondition) {
      let passed = false;
      try { passed = evaluateFEEL(sentry.ifPartCondition, feelContext); } catch { passed = false; }
      if (!passed) continue;
    }

    await prisma.sentryInstance.updateMany({ where: { id: sentry.id, tenantId }, data: { isFired: true } });

    firedResults.push({
      planItemId: sentry.planItemInstanceId ?? '',
      sentryId: sentry.id,
      isEntryCriterion: sentry.isEntryCriterion,
    });
  }

  return firedResults;
}

// ─── Criterion checks (OR semantics) ─────────────────────────────────────────

export async function isEntryCriteriaSatisfied(tenantId: string, planItemInstanceId: string): Promise<boolean> {
  const s = await prisma.sentryInstance.findFirst({ where: { tenantId, planItemInstanceId, isEntryCriterion: true, isFired: true } });
  return s !== null;
}

export async function isExitCriteriaSatisfied(tenantId: string, planItemInstanceId: string): Promise<boolean> {
  const s = await prisma.sentryInstance.findFirst({ where: { tenantId, planItemInstanceId, isEntryCriterion: false, isFired: true } });
  return s !== null;
}
