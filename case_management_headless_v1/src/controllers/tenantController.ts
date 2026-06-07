/**
 * tenantController — Platform-admin tenant CRUD.
 *
 * POST   /tenants                       — create a new tenant
 * GET    /tenants                       — list tenants
 * GET    /tenants/:id                   — fetch one tenant + counts
 * PATCH  /tenants/:id                   — partial update (name, settings, active)
 * POST   /tenants/:id/deactivate        — soft-disable
 * POST   /tenants/:id/reactivate        — reverse deactivation
 *
 * Auth: platformAdminMiddleware. NO hard delete (use deactivate).
 *
 * IMPORTANT: This controller receives the BASE (un-extended) PrismaClient
 * because Tenant has no tenantId column — the tenant-isolation extension
 * would inject `tenantId = "__platform__"` into queries and break them.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  CreateTenantSchema,
  UpdateTenantSchema,
} from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  ValidationException,
} from '../exceptions/CMMNExceptions';

export function tenantRouter(baseClient: PrismaClient): Router {
  const router = Router();

  // ── POST /tenants ────────────────────────────────────────────
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateTenantSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const { slug, name, settings } = parsed.data;
      const tenant = await baseClient.tenant.create({
        data: {
          slug,
          name,
          ...(settings !== undefined
            ? { settings: settings as Prisma.InputJsonValue }
            : {}),
        },
      });
      res.status(201).json(tenant);
    } catch (err) { next(err); }
  });

  // ── GET /tenants ─────────────────────────────────────────────
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const activeParam = req.query.active;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
      const where: Prisma.TenantWhereInput = {};
      if (activeParam === 'true')  where.active = true;
      if (activeParam === 'false') where.active = false;
      if (q) {
        where.OR = [
          { slug: { contains: q, mode: 'insensitive' } },
          { name: { contains: q, mode: 'insensitive' } },
        ];
      }
      const tenants = await baseClient.tenant.findMany({
        where,
        orderBy: { createdAt: 'desc' },
      });
      res.json(tenants);
    } catch (err) { next(err); }
  });

  // ── GET /tenants/:id ─────────────────────────────────────────
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenant = await baseClient.tenant.findUnique({
        where: { id: req.params.id },
      });
      if (!tenant) throw new ResourceNotFoundException('Tenant', req.params.id);

      // Cross-tenant counts use baseClient + explicit tenantId filter
      const [userCount, definitionCount, instanceCount] = await Promise.all([
        baseClient.user.count({ where: { tenantId: tenant.id } }),
        baseClient.caseDefinition.count({ where: { tenantId: tenant.id } }),
        baseClient.caseInstance.count({ where: { tenantId: tenant.id } }),
      ]);

      res.json({ ...tenant, userCount, definitionCount, instanceCount });
    } catch (err) { next(err); }
  });

  // ── PATCH /tenants/:id ───────────────────────────────────────
  router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = UpdateTenantSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);

      const existing = await baseClient.tenant.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new ResourceNotFoundException('Tenant', req.params.id);

      const data: Prisma.TenantUpdateInput = {};
      if (parsed.data.name     !== undefined) data.name     = parsed.data.name;
      if (parsed.data.active   !== undefined) data.active   = parsed.data.active;
      if (parsed.data.settings !== undefined) data.settings = parsed.data.settings as Prisma.InputJsonValue;

      const tenant = await baseClient.tenant.update({
        where: { id: req.params.id },
        data,
      });
      res.json(tenant);
    } catch (err) { next(err); }
  });

  // ── POST /tenants/:id/deactivate ─────────────────────────────
  router.post('/:id/deactivate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await baseClient.tenant.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new ResourceNotFoundException('Tenant', req.params.id);
      const tenant = await baseClient.tenant.update({
        where: { id: req.params.id },
        data: { active: false },
      });
      res.json(tenant);
    } catch (err) { next(err); }
  });

  // ── POST /tenants/:id/reactivate ─────────────────────────────
  router.post('/:id/reactivate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await baseClient.tenant.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new ResourceNotFoundException('Tenant', req.params.id);
      const tenant = await baseClient.tenant.update({
        where: { id: req.params.id },
        data: { active: true },
      });
      res.json(tenant);
    } catch (err) { next(err); }
  });

  return router;
}
