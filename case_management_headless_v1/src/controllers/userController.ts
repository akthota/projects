/**
 * userController — Tenant-scoped user CRUD.
 *
 * POST   /users                       — create user record (tenant-admin role)
 * GET    /users                       — list users in tenant
 * GET    /users/me                    — current user resolved from JWT sub
 * GET    /users/:id                   — fetch one user
 * PATCH  /users/:id                   — partial update (tenant-admin role)
 * POST   /users/:id/deactivate        — soft-disable (tenant-admin role)
 * POST   /users/:id/reactivate        — reverse deactivation (tenant-admin role)
 *
 * Auth: tenantMiddleware establishes scope. Mutations additionally require
 * "tenant-admin" in TenantContext.getRoles().
 *
 * NOTE on deactivation behaviour: per the spec (Session 7 decision), open
 * HumanTask assignments would be flagged for reassignment. The engine
 * currently has no Task/assignee model, so deactivation only sets
 * active=false. When HumanTask assignment lands, extend the deactivate
 * handler to flag those assignments.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient, Prisma } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  CreateUserSchema,
  UpdateUserSchema,
} from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  ValidationException,
  ForbiddenException,
} from '../exceptions/CMMNExceptions';

const TENANT_ADMIN_ROLE = 'tenant-admin';

function requireTenantAdmin(): void {
  const roles = TenantContext.getRoles();
  if (!roles.includes(TENANT_ADMIN_ROLE)) {
    throw new ForbiddenException(TENANT_ADMIN_ROLE, roles);
  }
}

export function userRouter(prisma: PrismaClient): Router {
  const router = Router();

  // ── POST /users ──────────────────────────────────────────────
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      requireTenantAdmin();
      const parsed = CreateUserSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const tenantId = TenantContext.getTenantId();
      const { externalId, email, displayName, roles } = parsed.data;
      const user = await prisma.user.create({
        data: { tenantId, externalId, email, displayName, roles },
      });
      res.status(201).json(user);
    } catch (err) { next(err); }
  });

  // ── GET /users ───────────────────────────────────────────────
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const role = typeof req.query.role === 'string' ? req.query.role : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
      const activeParam = req.query.active;

      // tenantId injected by extension; include for type-safety of where shape
      const where: Prisma.UserWhereInput = { tenantId };
      if (role)                    where.roles  = { has: role };
      if (activeParam === 'true')  where.active = true;
      if (activeParam === 'false') where.active = false;
      if (q) {
        where.OR = [
          { email:       { contains: q, mode: 'insensitive' } },
          { displayName: { contains: q, mode: 'insensitive' } },
        ];
      }

      const users = await prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
      });
      res.json(users);
    } catch (err) { next(err); }
  });

  // ── GET /users/me ────────────────────────────────────────────
  // Resolves the JWT `sub` (carried as TenantContext.userId) to a user record.
  // Must be declared BEFORE /:id so Express doesn't match "me" as an id.
  router.get('/me', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId  = TenantContext.getTenantId();
      const externalId = TenantContext.getUserId();
      const user = await prisma.user.findFirst({
        where: { tenantId, externalId },
      });
      if (!user) throw new ResourceNotFoundException('User', externalId);
      res.json(user);
    } catch (err) { next(err); }
  });

  // ── GET /users/:id ───────────────────────────────────────────
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const user = await prisma.user.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!user) throw new ResourceNotFoundException('User', req.params.id);
      res.json(user);
    } catch (err) { next(err); }
  });

  // ── PATCH /users/:id ─────────────────────────────────────────
  router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      requireTenantAdmin();
      const parsed = UpdateUserSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const tenantId = TenantContext.getTenantId();

      const existing = await prisma.user.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw new ResourceNotFoundException('User', req.params.id);

      const data: Prisma.UserUpdateInput = {};
      if (parsed.data.email       !== undefined) data.email       = parsed.data.email;
      if (parsed.data.displayName !== undefined) data.displayName = parsed.data.displayName;
      if (parsed.data.roles       !== undefined) data.roles       = parsed.data.roles;
      if (parsed.data.active      !== undefined) data.active      = parsed.data.active;

      const user = await prisma.user.update({
        where: { id: req.params.id },
        data,
      });
      res.json(user);
    } catch (err) { next(err); }
  });

  // ── POST /users/:id/deactivate ───────────────────────────────
  router.post('/:id/deactivate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      requireTenantAdmin();
      const tenantId = TenantContext.getTenantId();
      const existing = await prisma.user.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw new ResourceNotFoundException('User', req.params.id);
      // TODO: when HumanTask assignee linkage lands, flag open assignments
      //       for reassignment here (per ENDPOINT_SPEC.md §5).
      const user = await prisma.user.update({
        where: { id: req.params.id },
        data: { active: false },
      });
      res.json(user);
    } catch (err) { next(err); }
  });

  // ── POST /users/:id/reactivate ───────────────────────────────
  router.post('/:id/reactivate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      requireTenantAdmin();
      const tenantId = TenantContext.getTenantId();
      const existing = await prisma.user.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw new ResourceNotFoundException('User', req.params.id);
      const user = await prisma.user.update({
        where: { id: req.params.id },
        data: { active: true },
      });
      res.json(user);
    } catch (err) { next(err); }
  });

  return router;
}
