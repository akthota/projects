/**
 * caseInstanceController — REST endpoints for CaseInstance operations.
 *
 * POST  /cases
 * GET   /cases
 * GET   /cases/:caseId
 * GET   /cases/:caseId/audit
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import { CreateCaseInstanceSchema } from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  ValidationException,
  DefinitionDeprecatedException,
} from '../exceptions/CMMNExceptions';
import { CaseInstanceEngine } from '../core/CaseInstanceEngine';

export function caseInstanceRouter(
  prisma: PrismaClient,
  caseInstanceEngine: CaseInstanceEngine,
): Router {
  const router = Router();

  /** Optional reason payload for lifecycle transitions. */
  function readReason(req: Request): string | undefined {
    const r = (req.body as { reason?: unknown } | undefined)?.reason;
    return typeof r === 'string' && r.trim() ? r.trim() : undefined;
  }

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateCaseInstanceSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const tenantId = TenantContext.getTenantId();
      const { caseDefinitionId } = parsed.data;
      const definition = await prisma.caseDefinition.findFirst({ where: { id: caseDefinitionId, tenantId } });
      if (!definition) throw new ResourceNotFoundException('CaseDefinition', caseDefinitionId);
      if (definition.deprecated) {
        throw new DefinitionDeprecatedException({
          caseDefinitionId: definition.id,
          name: definition.name,
          version: definition.version,
        });
      }
      const instance = await prisma.caseInstance.create({ data: { tenantId, caseDefinitionId, state: 'ACTIVE' } });
      res.status(201).json(instance);
    } catch (err) { next(err); }
  });

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const state = req.query.state as string | undefined;
      const instances = await prisma.caseInstance.findMany({
        where: { tenantId, ...(state ? { state: state as 'ACTIVE' } : {}) },
        orderBy: { createdAt: 'desc' },
      });
      res.json(instances);
    } catch (err) { next(err); }
  });

  router.get('/:caseId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const instance = await prisma.caseInstance.findFirst({
        where: { id: req.params.caseId, tenantId },
        include: {
          planItems: { orderBy: { createdAt: 'asc' } },
          caseFileItems: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!instance) throw new ResourceNotFoundException('CaseInstance', req.params.caseId);
      res.json(instance);
    } catch (err) { next(err); }
  });

  router.get('/:caseId/audit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const instance = await prisma.caseInstance.findFirst({ where: { id: req.params.caseId, tenantId } });
      if (!instance) throw new ResourceNotFoundException('CaseInstance', req.params.caseId);
      const logs = await prisma.caseAuditLog.findMany({
        where: { caseInstanceId: req.params.caseId, tenantId },
        orderBy: { createdAt: 'asc' },
      });
      res.json(logs);
    } catch (err) { next(err); }
  });

  // ──────────────────────────────────────────────────────────────
  // Case-instance lifecycle transitions
  // POST /cases/:caseId/{complete,suspend,resume,terminate,close}
  // Body (optional): { "reason": "<operator note>" }
  // ──────────────────────────────────────────────────────────────

  router.post('/:caseId/complete', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await caseInstanceEngine.complete(req.params.caseId, readReason(req));
      res.json(updated);
    } catch (err) { next(err); }
  });

  router.post('/:caseId/suspend', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await caseInstanceEngine.suspend(req.params.caseId, readReason(req));
      res.json(updated);
    } catch (err) { next(err); }
  });

  router.post('/:caseId/resume', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await caseInstanceEngine.resume(req.params.caseId, readReason(req));
      res.json(updated);
    } catch (err) { next(err); }
  });

  router.post('/:caseId/terminate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await caseInstanceEngine.terminate(req.params.caseId, readReason(req));
      res.json(updated);
    } catch (err) { next(err); }
  });

  router.post('/:caseId/close', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updated = await caseInstanceEngine.close(req.params.caseId, readReason(req));
      res.json(updated);
    } catch (err) { next(err); }
  });

  return router;
}
