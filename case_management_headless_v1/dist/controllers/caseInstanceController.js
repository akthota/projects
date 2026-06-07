"use strict";
/**
 * caseInstanceController — REST endpoints for CaseInstance operations.
 *
 * POST  /cases
 * GET   /cases
 * GET   /cases/:caseId
 * GET   /cases/:caseId/audit
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.caseInstanceRouter = caseInstanceRouter;
const express_1 = require("express");
const TenantContext_1 = require("../context/TenantContext");
const cmmn_zod_1 = require("../types/cmmn.zod");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
function caseInstanceRouter(prisma) {
    const router = (0, express_1.Router)();
    router.post('/', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.CreateCaseInstanceSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const { caseDefinitionId } = parsed.data;
            const definition = await prisma.caseDefinition.findFirst({ where: { id: caseDefinitionId, tenantId } });
            if (!definition)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseDefinition', caseDefinitionId);
            const instance = await prisma.caseInstance.create({ data: { tenantId, caseDefinitionId, state: 'ACTIVE' } });
            res.status(201).json(instance);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const state = req.query.state;
            const instances = await prisma.caseInstance.findMany({
                where: { tenantId, ...(state ? { state: state } : {}) },
                orderBy: { createdAt: 'desc' },
            });
            res.json(instances);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/:caseId', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const instance = await prisma.caseInstance.findFirst({
                where: { id: req.params.caseId, tenantId },
                include: {
                    planItems: { orderBy: { createdAt: 'asc' } },
                    caseFileItems: { orderBy: { createdAt: 'asc' } },
                },
            });
            if (!instance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', req.params.caseId);
            res.json(instance);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/:caseId/audit', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const instance = await prisma.caseInstance.findFirst({ where: { id: req.params.caseId, tenantId } });
            if (!instance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', req.params.caseId);
            const logs = await prisma.caseAuditLog.findMany({
                where: { caseInstanceId: req.params.caseId, tenantId },
                orderBy: { createdAt: 'asc' },
            });
            res.json(logs);
        }
        catch (err) {
            next(err);
        }
    });
    return router;
}
