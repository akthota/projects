/**
 * Case Instance routes
 *
 * GET    /api/cases                   — list case instances (optional ?state= filter)
 * POST   /api/cases                   — create a new case instance from a definition
 * GET    /api/cases/:id               — get case with plan items and case file items
 * PATCH  /api/cases/:id/state         — transition the case instance state
 * GET    /api/cases/:id/audit         — fetch audit log for a case
 */

import { Router, Request, Response, NextFunction } from 'express';
import { prisma, repo } from '../lib/prisma';
import { getTenantContext } from '../lib/tenantContext';
import { applyCaseEvent, CaseInstanceEvent } from '../engine/lifecycle';
import { CmmnDefinitions, PlanItemDefinition, SentryDefinition } from '../types/cmmn';

const router = Router();

// GET /api/cases
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await repo().caseInstance.findMany(req.query.state ? { state: req.query.state as string } : undefined));
  } catch (err) { next(err); }
});

// GET /api/cases/:id
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = repo();
    const ci = await db.caseInstance.findById(req.params.id);
    if (!ci) { res.status(404).json({ error: 'Case not found' }); return; }
    res.json(ci);
  } catch (err) { next(err); }
});

// POST /api/cases
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { caseDefinitionId, name, caseFileData } = req.body as {
      caseDefinitionId: string;
      name?: string;
      caseFileData?: Record<string, unknown>;
    };

    if (!caseDefinitionId) { res.status(400).json({ error: 'caseDefinitionId is required' }); return; }

    const db = repo();
    const definition = await db.caseDefinition.findById(caseDefinitionId);
    if (!definition) { res.status(404).json({ error: 'CaseDefinition not found' }); return; }

    const { tenantId, userId } = getTenantContext();
    const defJson = definition.jsonDefinition as unknown as CmmnDefinitions;
    const planModel = defJson.caseModels?.[0]?.casePlanModel;

    const result = await prisma.$transaction(async (tx: any) => {
      // 1. Create CaseInstance
      const instance = await tx.caseInstance.create({ data: { tenantId, caseDefinitionId, name } });

      // 2. Create CasePlanModelInstance (root plan container)
      await tx.casePlanModelInstance.create({
        data: {
          tenantId,
          caseInstanceId: instance.id,
          elementId: planModel?.id ?? 'casePlanModel',
          name: planModel?.name ?? name,
          autoComplete: planModel?.autoComplete ?? false,
        },
      });

      // 3. Pre-populate CaseFileItemInstances from initial data
      if (caseFileData) {
        await Promise.all(
          Object.entries(caseFileData).map(([itemName, value]) =>
            tx.caseFileItemInstance.create({
              data: {
                id: `${instance.id}:${itemName}`,
                tenantId,
                caseInstanceId: instance.id,
                name: itemName,
                data: value as any,
                state: 'AVAILABLE',
              },
            })
          )
        );
      }

      // 4. Instantiate PlanItemInstances from the CMMN definition
      const topLevelItems = planModel?.planItems ?? [];
      await instantiatePlanItems(tx, tenantId, instance.id, topLevelItems, null);

      // 5. Audit log — same transaction
      await tx.auditLog.create({
        data: { tenantId, caseInstanceId: instance.id, action: 'CASE_STATE_CHANGE', toState: 'ACTIVE', triggeredBy: userId, payload: {} },
      });

      return instance;
    });

    res.status(201).json(await db.caseInstance.findById(result.id));
  } catch (err) { next(err); }
});

// PATCH /api/cases/:id/state
router.patch('/:id/state', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { event } = req.body as { event: CaseInstanceEvent };
    if (!event) { res.status(400).json({ error: 'event is required' }); return; }

    const db = repo();
    const existing = await db.caseInstance.findById(req.params.id);
    if (!existing) { res.status(404).json({ error: 'Case not found' }); return; }

    const nextState = applyCaseEvent(existing.state as any, event);
    const { tenantId, userId } = getTenantContext();

    await prisma.$transaction(async (tx: any) => {
      await tx.caseInstance.updateMany({ where: { id: req.params.id, tenantId }, data: { state: nextState } });
      await tx.auditLog.create({
        data: { tenantId, caseInstanceId: req.params.id, action: 'CASE_STATE_CHANGE', fromState: existing.state, toState: nextState, triggeredBy: userId, payload: {} },
      });
    });

    res.json({ id: req.params.id, state: nextState });
  } catch (err) { next(err); }
});

// GET /api/cases/:id/audit
router.get('/:id/audit', async (req: Request, res: Response, next: NextFunction) => {
  try { res.json(await repo().auditLog.findByCaseInstance(req.params.id)); }
  catch (err) { next(err); }
});

// ─── Helper: recursively instantiate PlanItemInstances ────────────────────────

async function instantiatePlanItems(
  tx: any,
  tenantId: string,
  caseInstanceId: string,
  items: PlanItemDefinition[],
  parentId: string | null
): Promise<void> {
  for (const item of items) {
    // Map CMMN type string to PlanItemElementType enum
    const elementType = item.type.replace(/([A-Z])/g, '_$1').toUpperCase().replace(/^_/, '');

    const planItem = await tx.planItemInstance.create({
      data: {
        tenantId,
        caseInstanceId,
        elementId: item.id,
        name: item.name ?? item.id,
        elementType,
        parentId,
        isManualActivation: !!item.planItemControl?.manualActivationRule,
        itemControl: {
          repetitionRule: item.planItemControl?.repetitionRule ?? null,
          requiredRule: item.planItemControl?.requiredRule ?? null,
          manualActivationRule: item.planItemControl?.manualActivationRule ?? null,
        },
      },
    });

    for (const entry of item.entryCriteria ?? []) {
      const sentryDef = findSentryById(entry.sentryRef, items);
      if (sentryDef) await createSentry(tx, tenantId, planItem.id, true, sentryDef);
    }
    for (const exit of item.exitCriteria ?? []) {
      const sentryDef = findSentryById(exit.sentryRef, items);
      if (sentryDef) await createSentry(tx, tenantId, planItem.id, false, sentryDef);
    }

    if (item.type === 'Stage' && item.planItems) {
      await instantiatePlanItems(tx, tenantId, caseInstanceId, item.planItems, planItem.id);
    }
  }
}

async function createSentry(tx: any, tenantId: string, planItemInstanceId: string, isEntry: boolean, def: SentryDefinition): Promise<void> {
  const sentry = await tx.sentryInstance.create({
    data: { tenantId, planItemInstanceId, sentryRef: def.id, isEntryCriterion: isEntry, ifPartCondition: def.ifPart?.condition ?? null },
  });
  for (const op of def.onParts ?? []) {
    await tx.onPart.create({
      data: {
        tenantId,
        sentryId: sentry.id,
        type: op.type,
        sourcePlanItemId:      op.type === 'PlanItemOnPart'     ? op.sourceRef : null,
        standardEvent:         op.type === 'PlanItemOnPart'     ? (op.standardEvent as string) : null,
        sourceCaseFileItemId:  op.type === 'CaseFileItemOnPart' ? op.sourceRef : null,
        caseFileItemTransition: op.type === 'CaseFileItemOnPart' ? (op.standardEvent as string) : null,
      },
    });
  }
}

function findSentryById(sentryRef: string, items: PlanItemDefinition[]): SentryDefinition | undefined {
  for (const item of items) {
    const found = item.sentries?.find((s) => s.id === sentryRef);
    if (found) return found;
    if (item.planItems) { const nested = findSentryById(sentryRef, item.planItems); if (nested) return nested; }
  }
  return undefined;
}

export default router;
