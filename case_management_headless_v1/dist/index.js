"use strict";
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.prisma = exports.app = void 0;
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const prismaClient_1 = require("./prisma/prismaClient");
Object.defineProperty(exports, "prisma", { enumerable: true, get: function () { return prismaClient_1.prisma; } });
const tenantMiddleware_1 = require("./middleware/tenantMiddleware");
const errorHandler_1 = require("./middleware/errorHandler");
const SentryEvaluator_1 = require("./core/SentryEvaluator");
const PlanItemEngine_1 = require("./core/PlanItemEngine");
const CaseFileItemEngine_1 = require("./core/CaseFileItemEngine");
const caseDefinitionController_1 = require("./controllers/caseDefinitionController");
const caseInstanceController_1 = require("./controllers/caseInstanceController");
const planItemController_1 = require("./controllers/planItemController");
const caseFileItemController_1 = require("./controllers/caseFileItemController");
const sentryController_1 = require("./controllers/sentryController");
// ─────────────────────────────────────────────────────────────
// Dependency wiring
// ─────────────────────────────────────────────────────────────
const prismaForEngines = prismaClient_1.prisma;
const sentryEvaluator = new SentryEvaluator_1.SentryEvaluator(prismaForEngines);
const planItemEngine = new PlanItemEngine_1.PlanItemEngine(prismaForEngines, sentryEvaluator);
const caseFileItemEngine = new CaseFileItemEngine_1.CaseFileItemEngine(prismaForEngines, sentryEvaluator);
/**
 * Wire the cascade callback: SentryEvaluator → PlanItemEngine.
 * The callback receives the open tx so the cascaded transition runs
 * inside the same atomic database transaction as the triggering event.
 */
sentryEvaluator.setPlanItemTransition((tx, planItemInstanceId, event, depth) => planItemEngine._cascadeTransitionWithinTx(tx, planItemInstanceId, event, 'SYSTEM_ENGINE', depth));
// ─────────────────────────────────────────────────────────────
// Express app
// ─────────────────────────────────────────────────────────────
const app = (0, express_1.default)();
exports.app = app;
app.use(express_1.default.json());
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.use(tenantMiddleware_1.tenantMiddleware);
const rawPrisma = prismaClient_1.prisma;
app.use('/case-definitions', (0, caseDefinitionController_1.caseDefinitionRouter)(rawPrisma));
app.use('/cases', (0, caseInstanceController_1.caseInstanceRouter)(rawPrisma));
app.use('/cases/:caseId/plan-items', (0, planItemController_1.planItemRouter)(planItemEngine));
app.use('/cases/:caseId/case-file-items', (0, caseFileItemController_1.caseFileItemRouter)(caseFileItemEngine));
app.use('/cases/:caseId/sentry-states', (0, sentryController_1.sentryStateRouter)(rawPrisma));
app.use(errorHandler_1.errorHandler);
const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => { console.log(`[CMMNEngine] Listening on port ${PORT}`); });
