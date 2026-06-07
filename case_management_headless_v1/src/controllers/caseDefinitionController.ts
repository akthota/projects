/**
 * caseDefinitionController — REST endpoints for CaseDefinition CRUD + versioning.
 *
 * POST   /case-definitions                 — register v1 OR fork a new version (with versionOf)
 * GET    /case-definitions                 — list all definitions for this tenant
 * GET    /case-definitions/:id             — fetch one definition
 * GET    /case-definitions/:name/versions  — list all versions of a name in this tenant
 * GET    /case-definitions/:id/instances   — list CaseInstance rows pinned to this exact version
 * POST   /case-definitions/:id/deprecate   — soft-deprecate (no new instances may be created)
 *
 * Versioning rules:
 *  - Definitions are immutable. To "edit", post a new version via `versionOf`.
 *  - `versionOf` may point at ANY row in a lineage; the controller resolves the
 *    lineage root (the v1 row whose own `versionOf` is null) and the new row is
 *    pinned to that root.
 *  - Same name + same tenant without `versionOf` is rejected with 409
 *    DEFINITION_NAME_EXISTS — forces explicit fork intent.
 *  - Existing CaseInstance records remain pinned to their original
 *    `caseDefinitionId`; new versions never retroactively affect running cases.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { PrismaClient, Prisma } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  CreateCaseDefinitionSchema,
  DeprecateCaseDefinitionSchema,
} from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  ValidationException,
  DefinitionNameExistsException,
  DefinitionHasActiveInstancesException,
} from '../exceptions/CMMNExceptions';

/** CaseInstance states considered terminal for the active-instance gate. */
const TERMINAL_CASE_STATES = ['COMPLETED', 'TERMINATED', 'CLOSED'] as const;

export function caseDefinitionRouter(prisma: PrismaClient): Router {
  const router = Router();

  // ── POST /case-definitions ──────────────────────────────────
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateCaseDefinitionSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const tenantId = TenantContext.getTenantId();
      const {
        name, targetNamespace, expressionLanguage, exporter, exporterVersion,
        jsonDefinition, versionOf,
      } = parsed.data;

      // Atomically resolve lineage + assign next version
      const definition = await prisma.$transaction(async (tx) => {
        let lineageRootId: string | null = null;
        let nextVersion = 1;

        if (versionOf) {
          // Fork: resolve the lineage root from the supplied id
          const parent = await tx.caseDefinition.findFirst({
            where: { id: versionOf, tenantId },
          });
          if (!parent) throw new ResourceNotFoundException('CaseDefinition', versionOf);
          // The root is the row whose own versionOf is null
          lineageRootId = parent.versionOf ?? parent.id;
          const latest = await tx.caseDefinition.findFirst({
            where: { tenantId, OR: [{ id: lineageRootId }, { versionOf: lineageRootId }] },
            orderBy: { version: 'desc' },
            select: { version: true, name: true },
          });
          if (!latest) throw new ResourceNotFoundException('CaseDefinition', lineageRootId);
          nextVersion = latest.version + 1;
          // Enforce: forked version must keep the lineage name
          if (latest.name !== name) {
            throw new ValidationException(
              `versionOf points at lineage '${latest.name}' but request name is '${name}'.`,
            );
          }
        } else {
          // No versionOf — must be a brand-new name in the tenant
          const existing = await tx.caseDefinition.findMany({
            where: { tenantId, name },
            select: { id: true, version: true },
            orderBy: { version: 'asc' },
          });
          if (existing.length > 0) {
            throw new DefinitionNameExistsException({
              tenantId, name, existingVersions: existing,
            });
          }
        }

        return tx.caseDefinition.create({
          data: {
            tenantId, name,
            version: nextVersion,
            versionOf: lineageRootId,
            targetNamespace,
            expressionLanguage,
            exporter: exporter ?? null,
            exporterVersion: exporterVersion ?? null,
            jsonDefinition: jsonDefinition as Prisma.InputJsonValue,
          },
        });
      });

      res.status(201).json(definition);
    } catch (err) { next(err); }
  });

  // ── GET /case-definitions ───────────────────────────────────
  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const definitions = await prisma.caseDefinition.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      res.json(definitions);
    } catch (err) { next(err); }
  });

  // ── GET /case-definitions/:name/versions ────────────────────
  // Declared BEFORE /:id so Express doesn't match "name" as an id.
  // The match is disambiguated by the literal /versions suffix.
  router.get('/:name/versions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const rows = await prisma.caseDefinition.findMany({
        where: { tenantId, name: req.params.name },
        orderBy: { version: 'desc' },
      });
      if (rows.length === 0) {
        throw new ResourceNotFoundException('CaseDefinition lineage', req.params.name);
      }
      // Annotate each row with its pinned-instance count
      const counts = await Promise.all(
        rows.map((r) =>
          prisma.caseInstance.count({ where: { tenantId, caseDefinitionId: r.id } }),
        ),
      );
      const enriched = rows.map((r, i) => ({
        id: r.id,
        version: r.version,
        deprecated: r.deprecated,
        createdAt: r.createdAt,
        instanceCount: counts[i],
      }));
      res.json({ name: req.params.name, versions: enriched });
    } catch (err) { next(err); }
  });

  // ── GET /case-definitions/:id ───────────────────────────────
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const definition = await prisma.caseDefinition.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!definition) throw new ResourceNotFoundException('CaseDefinition', req.params.id);
      res.json(definition);
    } catch (err) { next(err); }
  });

  // ── GET /case-definitions/:id/instances ─────────────────────
  router.get('/:id/instances', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tenantId = TenantContext.getTenantId();
      const definition = await prisma.caseDefinition.findFirst({
        where: { id: req.params.id, tenantId },
        select: { id: true },
      });
      if (!definition) throw new ResourceNotFoundException('CaseDefinition', req.params.id);
      const instances = await prisma.caseInstance.findMany({
        where: { tenantId, caseDefinitionId: req.params.id },
        orderBy: { createdAt: 'desc' },
      });
      res.json(instances);
    } catch (err) { next(err); }
  });

  // ── POST /case-definitions/:id/deprecate ────────────────────
  router.post('/:id/deprecate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = DeprecateCaseDefinitionSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const tenantId = TenantContext.getTenantId();
      const { force } = parsed.data;

      const existing = await prisma.caseDefinition.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw new ResourceNotFoundException('CaseDefinition', req.params.id);

      if (!force) {
        // Block when any non-terminal CaseInstance is still pinned to this definition
        const activeCount = await prisma.caseInstance.count({
          where: {
            tenantId,
            caseDefinitionId: req.params.id,
            state: { notIn: [...TERMINAL_CASE_STATES] },
          },
        });
        if (activeCount > 0) {
          throw new DefinitionHasActiveInstancesException({
            caseDefinitionId: req.params.id,
            activeInstanceCount: activeCount,
          });
        }
      }

      const updated = await prisma.caseDefinition.update({
        where: { id: req.params.id },
        data: { deprecated: true },
      });
      res.json(updated);
    } catch (err) { next(err); }
  });

  return router;
}
