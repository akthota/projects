/**
 * sentryController — Read-only REST endpoints for SentryPartState inspection.
 *
 * Sentry definitions live in CaseDefinition.jsonDefinition.
 * This controller exposes runtime satisfaction state only.
 *
 * GET  /cases/:caseId/sentry-states                    — all part states for a case
 * GET  /cases/:caseId/sentry-states/:sentryRef          — all parts for one sentry
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import { ResourceNotFoundException } from '../exceptions/CMMNExceptions';

export function sentryStateRouter(prisma: PrismaClient): Router {
  const router = Router({ mergeParams: true });

  // GET /cases/:caseId/sentry-states
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();

      // Verify case ownership
      const instance = await prisma.caseInstance.findFirst({
        where: { id: req.params.caseId, tenantId },
      });
      if (!instance) throw new ResourceNotFoundException('CaseInstance', req.params.caseId);

      const states = await prisma.sentryPartState.findMany({
        where: { caseInstanceId: req.params.caseId, tenantId },
        orderBy: [{ sentryRef: 'asc' }, { partId: 'asc' }],
      });
      res.json(states);
    } catch (err) {
      next(err);
    }
  });

  // GET /cases/:caseId/sentry-states/:sentryRef
  router.get('/:sentryRef', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();

      const instance = await prisma.caseInstance.findFirst({
        where: { id: req.params.caseId, tenantId },
      });
      if (!instance) throw new ResourceNotFoundException('CaseInstance', req.params.caseId);

      const states = await prisma.sentryPartState.findMany({
        where: {
          caseInstanceId: req.params.caseId,
          tenantId,
          sentryRef: req.params.sentryRef,
        },
        orderBy: { partId: 'asc' },
      });
      res.json(states);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
