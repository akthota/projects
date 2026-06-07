/**
 * index.ts — Express application entry point.
 *
 * Uses the extended Prisma client (src/prisma/prismaClient.ts) for automatic
 * tenant isolation on every query.
 *
 * Sentry → PlanItem cascade wiring:
 *   SentryEvaluator calls planItemEngine._cascadeTransitionWithinTx() via the
 *   injected PlanItemTransitionWithTxFn callback, passing the open tx client so
 *   all cascaded transitions remain in the same atomic transaction.
 */

import 'dotenv/config';
import express from 'express';
import { PrismaClient } from '@prisma/client';

import { prisma } from './prisma/prismaClient';
import { baseClient } from './prisma/baseClient';
import { tenantMiddleware } from './middleware/tenantMiddleware';
import { platformAdminMiddleware } from './middleware/platformAdminMiddleware';
import { errorHandler } from './middleware/errorHandler';
import { SentryEvaluator } from './core/SentryEvaluator';
import { PlanItemEngine } from './core/PlanItemEngine';
import { CaseFileItemEngine } from './core/CaseFileItemEngine';
import { CaseInstanceEngine } from './core/CaseInstanceEngine';
import { caseDefinitionRouter } from './controllers/caseDefinitionController';
import { caseInstanceRouter } from './controllers/caseInstanceController';
import { planItemRouter } from './controllers/planItemController';
import { caseFileItemRouter } from './controllers/caseFileItemController';
import { sentryStateRouter } from './controllers/sentryController';
import { tenantRouter } from './controllers/tenantController';
import { userRouter } from './controllers/userController';
import { feelRouter } from './controllers/feelController';

// ─────────────────────────────────────────────────────────────
// Dependency wiring
// ─────────────────────────────────────────────────────────────

const prismaForEngines = prisma as unknown as PrismaClient;

const sentryEvaluator     = new SentryEvaluator(prismaForEngines);
const planItemEngine      = new PlanItemEngine(prismaForEngines, sentryEvaluator);
const caseFileItemEngine  = new CaseFileItemEngine(prismaForEngines, sentryEvaluator);
const caseInstanceEngine  = new CaseInstanceEngine(prismaForEngines, sentryEvaluator);

/**
 * Wire the cascade callback: SentryEvaluator → PlanItemEngine.
 * The callback receives the open tx so the cascaded transition runs
 * inside the same atomic database transaction as the triggering event.
 */
sentryEvaluator.setPlanItemTransition(
  (tx, planItemInstanceId, event, depth) =>
    planItemEngine._cascadeTransitionWithinTx(
      tx, planItemInstanceId, event, 'SYSTEM_ENGINE', depth,
    ),
);

// ─────────────────────────────────────────────────────────────
// Express app
// ─────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

const rawPrisma = prisma as unknown as PrismaClient;

// Platform-admin routes — uses BASE (un-extended) client so Tenant queries
// aren't broken by the tenant-isolation extension. Mounted BEFORE tenantMiddleware
// so it doesn't require an X-Tenant-ID header.
app.use('/tenants', platformAdminMiddleware, tenantRouter(baseClient));

// Tenant-scoped routes — everything below requires X-Tenant-ID.
app.use(tenantMiddleware);

app.use('/users', userRouter(rawPrisma));
app.use('/feel', feelRouter(sentryEvaluator));
app.use('/case-definitions', caseDefinitionRouter(rawPrisma));
app.use('/cases', caseInstanceRouter(rawPrisma, caseInstanceEngine));
app.use('/cases/:caseId/plan-items', planItemRouter(planItemEngine));
app.use('/cases/:caseId/case-file-items', caseFileItemRouter(caseFileItemEngine));
app.use('/cases/:caseId/sentry-states', sentryStateRouter(rawPrisma));

app.use(errorHandler);

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => { console.log(`[CMMNEngine] Listening on port ${PORT}`); });

export { app, prisma };
