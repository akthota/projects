/**
 * Case File Item routes
 * CaseFileItems are now stored directly on CaseInstance (no CaseFile intermediary).
 *
 * GET    /api/cases/:caseId/file              — list all CaseFileItemInstances
 * PUT    /api/cases/:caseId/file/items/:name  — upsert a case file item
 * DELETE /api/cases/:caseId/file/items/:name  — discard a case file item
 */

import { Router, Request, Response, NextFunction } from 'express';
import { prisma, repo } from '../lib/prisma';
import { getTenantContext } from '../lib/tenantContext';
import { notifyCaseFileItemChange } from '../engine/sentry';

const router = Router({ mergeParams: true });

// GET /api/cases/:caseId/file
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const items = await repo().caseFileItem.findByCaseInstance(req.params.caseId);
    res.json(items);
  } catch (err) { next(err); }
});

// PUT /api/cases/:caseId/file/items/:name
router.put('/items/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { value } = req.body as { value: unknown };
    const { tenantId, userId } = getTenantContext();
    const itemId = `${req.params.caseId}:${req.params.name}`;

    const existing = await prisma.caseFileItemInstance.findUnique({ where: { id: itemId } });
    const isNew = !existing;

    const item = await prisma.caseFileItemInstance.upsert({
      where: { id: itemId },
      update: { data: value as any, state: 'AVAILABLE', updatedAt: new Date() },
      create: {
        id: itemId,
        tenantId,
        caseInstanceId: req.params.caseId,
        name: req.params.name,
        data: value as any,
        state: 'AVAILABLE',
      },
    });

    // Audit + sentry notification
    await prisma.auditLog.create({
      data: { tenantId, caseInstanceId: req.params.caseId, action: 'CASE_FILE_ITEM_CHANGE', toState: 'AVAILABLE', triggeredBy: userId, payload: { itemName: req.params.name, isNew } as any },
    });

    const allItems = await repo().caseFileItem.findByCaseInstance(req.params.caseId);
    const feelContext: Record<string, unknown> = {};
    for (const fi of allItems) feelContext[fi.name] = fi.data;
    feelContext[req.params.name] = value;

    await notifyCaseFileItemChange(tenantId, itemId, isNew ? 'create' : 'update', feelContext);

    res.json(item);
  } catch (err) { next(err); }
});

// DELETE /api/cases/:caseId/file/items/:name
router.delete('/items/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { tenantId } = getTenantContext();
    const itemId = `${req.params.caseId}:${req.params.name}`;

    await prisma.caseFileItemInstance.updateMany({ where: { id: itemId, tenantId }, data: { state: 'DISCARDED' } });

    const allItems = await repo().caseFileItem.findByCaseInstance(req.params.caseId);
    const feelContext: Record<string, unknown> = {};
    for (const fi of allItems) feelContext[fi.name] = fi.data;
    await notifyCaseFileItemChange(tenantId, itemId, 'delete', feelContext);

    res.status(204).send();
  } catch (err) { next(err); }
});

export default router;
