/**
 * planItemController — REST endpoints for PlanItemInstance lifecycle.
 *
 * POST  /cases/:caseId/plan-items
 * GET   /cases/:caseId/plan-items
 * GET   /cases/:caseId/plan-items/:planItemId
 * POST  /cases/:caseId/plan-items/:planItemId/transition
 * GET   /cases/:caseId/plan-items/:planItemId/audit
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PlanItemEngine } from '../core/PlanItemEngine';
import {
  CreatePlanItemSchema,
  TransitionPlanItemSchema,
  TransitionBatchSchema,
} from '../types/cmmn.zod';
import { ValidationException } from '../exceptions/CMMNExceptions';

export function planItemRouter(engine: PlanItemEngine): Router {
  const router = Router({ mergeParams: true });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreatePlanItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const item = await engine.createPlanItem(req.params.caseId, parsed.data);
      res.status(201).json(item);
    } catch (err) { next(err); }
  });

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const items = await engine.listPlanItems(req.params.caseId);
      res.json(items);
    } catch (err) { next(err); }
  });

  router.get('/:planItemId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await engine.getPlanItem(req.params.planItemId);
      res.json(item);
    } catch (err) { next(err); }
  });

  router.post('/:planItemId/transition', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = TransitionPlanItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const updated = await engine.transition(req.params.planItemId, parsed.data.event, parsed.data.triggeredBy);
      res.json(updated);
    } catch (err) { next(err); }
  });

  // ── POST /cases/:caseId/plan-items/transition-batch ────────────
  // Body: { transitions: [{planItemId, event, payload?}], }  (max 100)
  // All-or-nothing: any failure rolls back the whole batch.
  // Idempotent on cascade-induced state changes (item already in target state).
  router.post('/transition-batch', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = TransitionBatchSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const result = await engine.transitionBatch(req.params.caseId, parsed.data);
      res.json(result);
    } catch (err) { next(err); }
  });

  router.get('/:planItemId/audit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const log = await engine.getPlanItemAuditLog(req.params.planItemId);
      res.json(log);
    } catch (err) { next(err); }
  });

  return router;
}
