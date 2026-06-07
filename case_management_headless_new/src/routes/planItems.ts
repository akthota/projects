/**
 * Plan Item Instance routes
 *
 * GET    /api/cases/:caseId/plan-items              — list plan item instances
 * GET    /api/cases/:caseId/plan-items/:id          — get single plan item instance
 * POST   /api/cases/:caseId/plan-items/:id/event    — apply a lifecycle transition event
 * PATCH  /api/cases/:caseId/plan-items/:id/control  — update itemControl (rules override)
 */

import { Router, Request, Response, NextFunction } from 'express';
import { prisma, repo } from '../lib/prisma';
import { getTenantContext } from '../lib/tenantContext';
import { applyPlanItemEvent, PlanItemEvent } from '../engine/lifecycle';
import { notifyPlanItemTransition } from '../engine/sentry';

const router = Router({ mergeParams: true });

// GET /api/cases/:caseId/plan-items
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try { res.json(await repo().planItem.findMany(req.params.caseId)); }
  catch (err) { next(err); }
});

// GET /api/cases/:caseId/plan-items/:id
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await repo().planItem.findById(req.params.id);
    if (!item || item.caseInstanceId !== req.params.caseId) { res.status(404).json({ error: 'Plan item not found' }); return; }
    res.json(item);
  } catch (err) { next(err); }
});

// POST /api/cases/:caseId/plan-items/:id/event
router.post('/:id/event', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { event } = req.body as { event: PlanItemEvent };
    if (!event) { res.status(400).json({ error: 'event is required' }); return; }

    const db = repo();
    const planItem = await db.planItem.findById(req.params.id);
    if (!planItem || planItem.caseInstanceId !== req.params.caseId) { res.status(404).json({ error: 'Plan item not found' }); return; }

    const nextState = applyPlanItemEvent(planItem.state as any, event);

    // Build FEEL context from CaseFileItemInstances
    const caseFileItems = await db.caseFileItem.findByCaseInstance(req.params.caseId);
    const feelContext: Record<string, unknown> = {};
    for (const fi of caseFileItems) feelContext[fi.name] = fi.data;

    const { tenantId, userId } = getTenantContext();

    // State update + audit — same transaction
    await prisma.$transaction(async (tx: any) => {
      await tx.planItemInstance.updateMany({ where: { id: req.params.id, tenantId }, data: { state: nextState } });
      await tx.auditLog.create({
        data: { tenantId, caseInstanceId: req.params.caseId, planItemId: req.params.id, action: 'PLAN_ITEM_TRANSITION', fromState: planItem.state, toState: nextState, triggeredBy: userId, payload: {} },
      });
    });

    // Sentry evaluation (outside transaction — idempotent)
    const fired = await notifyPlanItemTransition(tenantId, req.params.id, event, feelContext);

    // Auto-start AVAILABLE non-manual dependents whose entry sentry just fired
    for (const fire of fired) {
      if (!fire.isEntryCriterion) continue;
      const dep = await db.planItem.findById(fire.planItemId);
      if (dep && dep.state === 'AVAILABLE' && !dep.isManualActivation) {
        try {
          const autoNext = applyPlanItemEvent(dep.state as any, 'start');
          await prisma.$transaction(async (tx: any) => {
            await tx.planItemInstance.updateMany({ where: { id: fire.planItemId, tenantId }, data: { state: autoNext } });
            await tx.auditLog.create({
              data: { tenantId, caseInstanceId: req.params.caseId, planItemId: fire.planItemId, action: 'PLAN_ITEM_TRANSITION', fromState: dep.state, toState: autoNext, triggeredBy: 'engine:sentry', payload: { sentryId: fire.sentryId } },
            });
          });
        } catch { /* auto-start not valid from this state — leave in AVAILABLE */ }
      }
    }

    res.json({ ...(await db.planItem.findById(req.params.id)), firedSentries: fired });
  } catch (err) { next(err); }
});

// PATCH /api/cases/:caseId/plan-items/:id/control — update itemControl rules
router.patch('/:id/control', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = repo();
    const planItem = await db.planItem.findById(req.params.id);
    if (!planItem || planItem.caseInstanceId !== req.params.caseId) { res.status(404).json({ error: 'Plan item not found' }); return; }
    const { tenantId } = getTenantContext();
    await prisma.planItemInstance.updateMany({ where: { id: req.params.id, tenantId }, data: { itemControl: req.body as any } });
    res.json(await db.planItem.findById(req.params.id));
  } catch (err) { next(err); }
});

export default router;
