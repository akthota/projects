"use strict";
/**
 * planItemController — REST endpoints for PlanItemInstance lifecycle.
 *
 * POST  /cases/:caseId/plan-items
 * GET   /cases/:caseId/plan-items
 * GET   /cases/:caseId/plan-items/:planItemId
 * POST  /cases/:caseId/plan-items/:planItemId/transition
 * GET   /cases/:caseId/plan-items/:planItemId/audit
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.planItemRouter = planItemRouter;
const express_1 = require("express");
const cmmn_zod_1 = require("../types/cmmn.zod");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
function planItemRouter(engine) {
    const router = (0, express_1.Router)({ mergeParams: true });
    router.post('/', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.CreatePlanItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const item = await engine.createPlanItem(req.params.caseId, parsed.data);
            res.status(201).json(item);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/', async (req, res, next) => {
        try {
            const items = await engine.listPlanItems(req.params.caseId);
            res.json(items);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/:planItemId', async (req, res, next) => {
        try {
            const item = await engine.getPlanItem(req.params.planItemId);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    router.post('/:planItemId/transition', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.TransitionPlanItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const updated = await engine.transition(req.params.planItemId, parsed.data.event, parsed.data.triggeredBy);
            res.json(updated);
        }
        catch (err) {
            next(err);
        }
    });
    router.get('/:planItemId/audit', async (req, res, next) => {
        try {
            const log = await engine.getPlanItemAuditLog(req.params.planItemId);
            res.json(log);
        }
        catch (err) {
            next(err);
        }
    });
    return router;
}
