"use strict";
/**
 * sentryController — Read-only REST endpoints for SentryPartState inspection.
 *
 * Sentry definitions live in CaseDefinition.jsonDefinition.
 * This controller exposes runtime satisfaction state only.
 *
 * GET  /cases/:caseId/sentry-states                    — all part states for a case
 * GET  /cases/:caseId/sentry-states/:sentryRef          — all parts for one sentry
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.sentryStateRouter = sentryStateRouter;
const express_1 = require("express");
const TenantContext_1 = require("../context/TenantContext");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
function sentryStateRouter(prisma) {
    const router = (0, express_1.Router)({ mergeParams: true });
    // GET /cases/:caseId/sentry-states
    router.get('/', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            // Verify case ownership
            const instance = await prisma.caseInstance.findFirst({
                where: { id: req.params.caseId, tenantId },
            });
            if (!instance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', req.params.caseId);
            const states = await prisma.sentryPartState.findMany({
                where: { caseInstanceId: req.params.caseId, tenantId },
                orderBy: [{ sentryRef: 'asc' }, { partId: 'asc' }],
            });
            res.json(states);
        }
        catch (err) {
            next(err);
        }
    });
    // GET /cases/:caseId/sentry-states/:sentryRef
    router.get('/:sentryRef', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const instance = await prisma.caseInstance.findFirst({
                where: { id: req.params.caseId, tenantId },
            });
            if (!instance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', req.params.caseId);
            const states = await prisma.sentryPartState.findMany({
                where: {
                    caseInstanceId: req.params.caseId,
                    tenantId,
                    sentryRef: req.params.sentryRef,
                },
                orderBy: { partId: 'asc' },
            });
            res.json(states);
        }
        catch (err) {
            next(err);
        }
    });
    return router;
}
