"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deployCaseDefinition = deployCaseDefinition;
exports.createCaseInstance = createCaseInstance;
exports.getCaseInstance = getCaseInstance;
exports.transitionTask = transitionTask;
exports.getCaseHistory = getCaseHistory;
const client_1 = require("@prisma/client");
const baseRepository_1 = require("../repository/baseRepository");
const planItemEngine_1 = require("../engine/planItemEngine");
const sentryEvaluator_1 = require("../engine/sentryEvaluator");
// POST /api/cases/deploy
async function deployCaseDefinition(req, res) {
    try {
        const tenantId = (0, baseRepository_1.getTenantId)();
        const { key, version, jsonDefinition } = req.body;
        if (!key || !jsonDefinition) {
            res.status(400).json({ error: 'key and jsonDefinition are required' });
            return;
        }
        const def = await baseRepository_1.prisma.caseDefinition.create({
            data: { tenantId, key, version: version ?? 1, jsonDefinition },
        });
        res.status(201).json(def);
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
}
// POST /api/cases/instance
async function createCaseInstance(req, res) {
    try {
        const tenantId = (0, baseRepository_1.getTenantId)();
        const userId = baseRepository_1.TenantContext.getUserId();
        const { caseDefinitionId, caseFileItems } = req.body;
        const def = await baseRepository_1.prisma.caseDefinition.findFirst({
            where: { id: caseDefinitionId, tenantId },
        });
        if (!def) {
            res.status(404).json({ error: 'CaseDefinition not found' });
            return;
        }
        const jsonDef = def.jsonDefinition;
        const planItemDefs = jsonDef.planItems ?? [];
        const instance = await baseRepository_1.prisma.$transaction(async (tx) => {
            const ci = await tx.caseInstance.create({
                data: { tenantId, caseDefinitionId, caseFileItems: caseFileItems ?? {} },
            });
            const createdItems = await Promise.all(planItemDefs.map((pd) => tx.planItemInstance.create({
                data: {
                    tenantId,
                    caseInstanceId: ci.id,
                    elementId: pd.id,
                    elementType: pd.elementType ?? client_1.ElementType.TASK,
                    state: client_1.PlanItemState.AVAILABLE,
                },
            })));
            await tx.caseAuditLog.create({
                data: {
                    tenantId,
                    caseInstanceId: ci.id,
                    action: client_1.AuditAction.INIT,
                    payload: { planItemCount: createdItems.length },
                    triggeredBy: userId,
                },
            });
            return ci;
        });
        res.status(201).json(instance);
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
}
// GET /api/cases/instance/:id
async function getCaseInstance(req, res) {
    try {
        const tenantId = (0, baseRepository_1.getTenantId)();
        const { id } = req.params;
        const instance = await baseRepository_1.prisma.caseInstance.findFirst({
            where: { id, tenantId },
            include: { planItems: true },
        });
        if (!instance) {
            res.status(404).json({ error: 'Case instance not found' });
            return;
        }
        res.json(instance);
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
}
// POST /api/cases/tasks/:planItemId/transition
async function transitionTask(req, res) {
    try {
        const { planItemId } = req.params;
        const { action } = req.body;
        switch (action) {
            case 'enable':
                await planItemEngine_1.PlanItemEngine.enable(planItemId);
                break;
            case 'start':
                await planItemEngine_1.PlanItemEngine.start(planItemId);
                break;
            case 'complete': {
                await planItemEngine_1.PlanItemEngine.complete(planItemId);
                const item = await baseRepository_1.prisma.planItemInstance.findUnique({ where: { id: planItemId } });
                if (item)
                    await (0, sentryEvaluator_1.evaluateSentries)(item.caseInstanceId);
                break;
            }
            case 'terminate':
                await planItemEngine_1.PlanItemEngine.terminate(planItemId);
                break;
            default:
                res.status(400).json({ error: `Unknown action: ${action}` });
                return;
        }
        res.json({ success: true });
    }
    catch (err) {
        const status = err.message.startsWith('Invalid CMMN') ? 422 : 500;
        res.status(status).json({ error: err.message });
    }
}
// GET /api/cases/instance/:id/history
async function getCaseHistory(req, res) {
    try {
        const tenantId = (0, baseRepository_1.getTenantId)();
        const { id } = req.params;
        const exists = await baseRepository_1.prisma.caseInstance.findFirst({ where: { id, tenantId } });
        if (!exists) {
            res.status(404).json({ error: 'Case instance not found' });
            return;
        }
        const logs = await baseRepository_1.prisma.caseAuditLog.findMany({
            where: { caseInstanceId: id, tenantId },
            orderBy: { createdAt: 'asc' },
        });
        res.json(logs);
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
}
