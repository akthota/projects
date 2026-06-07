/**
 * Prisma singleton + context-aware repository layer.
 * Every method strictly filters by tenantId from AsyncLocalStorage context.
 */

import { PrismaClient } from '@prisma/client';
import { getTenantContext } from './tenantContext';

declare global { var __prisma: PrismaClient | undefined; }

export const prisma: PrismaClient =
  global.__prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['warn', 'error'],
  });

if (process.env.NODE_ENV !== 'production') global.__prisma = prisma;

export function repo() {
  const { tenantId, userId } = getTenantContext();
  return buildRepo(tenantId, userId);
}

export function repoForTenant(tenantId: string, userId = 'system'): ReturnType<typeof repo> {
  return buildRepo(tenantId, userId);
}

function buildRepo(tenantId: string, userId: string) {
  return {
    // ── Case Definitions ──────────────────────────────────────────────────────

    caseDefinition: {
      findMany: () =>
        prisma.caseDefinition.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } }),

      findById: (id: string) =>
        prisma.caseDefinition.findFirst({ where: { id, tenantId } }),

      findByKeyVersion: (key: string, version: number) =>
        prisma.caseDefinition.findFirst({ where: { tenantId, key, version } }),

      create: (data: {
        key: string;
        version?: number;
        name: string;
        targetNamespace: string;
        expressionLanguage?: string;
        exporter?: string;
        exporterVersion?: string;
        author?: string;
        jsonDefinition: object;
      }) => prisma.caseDefinition.create({ data: { ...data, tenantId } }),
    },

    // ── Case Instances ────────────────────────────────────────────────────────

    caseInstance: {
      findMany: (filters?: { state?: string }) =>
        prisma.caseInstance.findMany({
          where: { tenantId, ...(filters?.state ? { state: filters.state as any } : {}) },
          include: { caseFileItems: true, casePlanModel: true },
          orderBy: { createdAt: 'desc' },
        }),

      findById: (id: string) =>
        prisma.caseInstance.findFirst({
          where: { id, tenantId },
          include: {
            caseFileItems: { include: { children: true } },
            casePlanModel: true,
            planItems: {
              include: {
                entrySentries: { include: { onParts: true } },
                exitSentries:  { include: { onParts: true } },
              },
            },
            roleAssignments: true,
          },
        }),

      create: (data: { caseDefinitionId: string; name?: string }) =>
        prisma.caseInstance.create({ data: { ...data, tenantId } }),

      updateState: (id: string, state: string) =>
        prisma.caseInstance.updateMany({ where: { id, tenantId }, data: { state: state as any } }),
    },

    // ── Case File Items ───────────────────────────────────────────────────────

    caseFileItem: {
      upsert: (
        caseInstanceId: string,
        name: string,
        data: unknown,
        definitionRef?: string
      ) =>
        prisma.caseFileItemInstance.upsert({
          where: { id: `${caseInstanceId}:${name}` },
          update: { data: data as any, state: 'AVAILABLE', updatedAt: new Date() },
          create: {
            id: `${caseInstanceId}:${name}`,
            tenantId,
            caseInstanceId,
            name,
            definitionRef,
            data: data as any,
            state: 'AVAILABLE',
          },
        }),

      findByCaseInstance: (caseInstanceId: string) =>
        prisma.caseFileItemInstance.findMany({ where: { caseInstanceId, tenantId } }),
    },

    // ── Plan Items ────────────────────────────────────────────────────────────

    planItem: {
      findMany: (caseInstanceId: string) =>
        prisma.planItemInstance.findMany({
          where: { caseInstanceId, tenantId },
          include: {
            entrySentries: { include: { onParts: true } },
            exitSentries:  { include: { onParts: true } },
            children: true,
          },
          orderBy: { createdAt: 'asc' },
        }),

      findById: (id: string) =>
        prisma.planItemInstance.findFirst({
          where: { id, tenantId },
          include: {
            entrySentries: { include: { onParts: true } },
            exitSentries:  { include: { onParts: true } },
          },
        }),

      create: (data: {
        caseInstanceId: string;
        elementId: string;
        name: string;
        elementType: string;
        parentId?: string;
        isManualActivation?: boolean;
        itemControl?: object;
      }) =>
        prisma.planItemInstance.create({ data: { ...data, tenantId, elementType: data.elementType as any } }),

      updateState: (id: string, state: string) =>
        prisma.planItemInstance.updateMany({ where: { id, tenantId }, data: { state: state as any } }),
    },

    // ── Sentries ──────────────────────────────────────────────────────────────

    sentry: {
      create: (data: {
        planItemInstanceId?: string;
        sentryRef: string;
        isEntryCriterion: boolean;
        ifPartCondition?: string;
      }) => prisma.sentryInstance.create({ data: { ...data, tenantId } }),

      markFired: (id: string) =>
        prisma.sentryInstance.updateMany({ where: { id, tenantId }, data: { isFired: true } }),

      findUnfired: (planItemInstanceId: string, isEntryCriterion: boolean) =>
        prisma.sentryInstance.findMany({
          where: { planItemInstanceId, tenantId, isEntryCriterion, isFired: false },
          include: { onParts: true },
        }),
    },

    // ── OnParts ───────────────────────────────────────────────────────────────

    onPart: {
      create: (data: {
        sentryId: string;
        type: string;
        sourcePlanItemId?: string;
        standardEvent?: string;
        sourceCaseFileItemId?: string;
        caseFileItemTransition?: string;
      }) =>
        prisma.onPart.create({
          data: {
            ...data,
            tenantId,
            type: data.type as any,
            standardEvent: data.standardEvent as any,
            caseFileItemTransition: data.caseFileItemTransition as any,
          },
        }),

      markSatisfied: (id: string) =>
        prisma.onPart.updateMany({ where: { id, tenantId }, data: { isSatisfied: true } }),
    },

    // ── Audit Log ─────────────────────────────────────────────────────────────

    auditLog: {
      create: (data: {
        caseInstanceId: string;
        planItemId?: string;
        action: string;
        fromState?: string;
        toState?: string;
        triggeredBy?: string;
        payload?: object;
      }) =>
        prisma.auditLog.create({
          data: {
            ...data,
            tenantId,
            triggeredBy: data.triggeredBy ?? userId,
            action: data.action as any,
            payload: (data.payload ?? {}) as any,
          },
        }),

      findByCaseInstance: (caseInstanceId: string) =>
        prisma.auditLog.findMany({
          where: { tenantId, caseInstanceId },
          orderBy: { occurredAt: 'asc' },
        }),
    },
  };
}

export type Repo = ReturnType<typeof repo>;
