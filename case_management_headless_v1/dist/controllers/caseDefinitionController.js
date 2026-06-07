"use strict";
/**
 * caseDefinitionController — REST endpoints for CaseDefinition CRUD.
 *
 * POST   /case-definitions       — register a new CMMN definition
 * GET    /case-definitions       — list all definitions for this tenant
 * GET    /case-definitions/:id   — fetch one definition
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.caseDefinitionRouter = caseDefinitionRouter;
const express_1 = require("express");
const TenantContext_1 = require("../context/TenantContext");
const cmmn_zod_1 = require("../types/cmmn.zod");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
function caseDefinitionRouter(prisma) {
    const router = (0, express_1.Router)();
    router.post('/', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.CreateCaseDefinitionSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const { name, targetNamespace, expressionLanguage, exporter, exporterVersion, jsonDefinition } = parsed.data;
            const definition = await prisma.caseDefinition.create({
                data: { tenantId, name, targetNamespace, expressionLanguage, exporter: exporter ?? null, exporterVersion: exporterVersion ?? null, jsonDefinition: jsonDefinition },
            });
            res.status(201).json(definition);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/', async (_req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const definitions = await prisma.caseDefinition.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
            res.json(definitions);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/:id', async (req, res, next) => {
        try {
            const tenantId = TenantContext_1.TenantContext.getTenantId();
            const definition = await prisma.caseDefinition.findFirst({ where: { id: req.params.id, tenantId } });
            if (!definition)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseDefinition', req.params.id);
            res.json(definition);
        }
        catch (err) {
            next(err);
        }
    });
    return router;
}
