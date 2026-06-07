"use strict";
/**
 * caseFileItemController — REST endpoints for CaseFileItemInstance management.
 *
 * POST    /cases/:caseId/case-file-items                                — create
 * GET     /cases/:caseId/case-file-items                                — list
 * GET     /cases/:caseId/case-file-items/:itemId                        — get one
 * PATCH   /cases/:caseId/case-file-items/:itemId                        — partial update
 * PUT     /cases/:caseId/case-file-items/:itemId                        — full replace
 * DELETE  /cases/:caseId/case-file-items/:itemId                        — hard-delete
 * POST    /cases/:caseId/case-file-items/:itemId/children               — addChild
 * DELETE  /cases/:caseId/case-file-items/:itemId/parent                 — removeChild (unlink)
 * POST    /cases/:caseId/case-file-items/:itemId/references             — addReference
 * DELETE  /cases/:caseId/case-file-items/:itemId/references/:refType/:ref — removeReference
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.caseFileItemRouter = caseFileItemRouter;
const express_1 = require("express");
const cmmn_zod_1 = require("../types/cmmn.zod");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
function caseFileItemRouter(engine) {
    const router = (0, express_1.Router)({ mergeParams: true });
    // POST /cases/:caseId/case-file-items
    router.post('/', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.CreateCaseFileItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const item = await engine.createItem(req.params.caseId, parsed.data);
            res.status(201).json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // GET /cases/:caseId/case-file-items
    router.get('/', async (req, res, next) => {
        try {
            const items = await engine.listItems(req.params.caseId);
            res.json(items);
        }
        catch (err) {
            next(err);
        }
    });
    // GET /cases/:caseId/case-file-items/:itemId
    router.get('/:itemId', async (req, res, next) => {
        try {
            const item = await engine.getItem(req.params.itemId);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // PATCH /cases/:caseId/case-file-items/:itemId — partial update
    router.patch('/:itemId', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.UpdateCaseFileItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const item = await engine.updateItem(req.params.itemId, req.params.caseId, parsed.data);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // PUT /cases/:caseId/case-file-items/:itemId — full data replacement
    router.put('/:itemId', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.ReplaceCaseFileItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const item = await engine.replaceItem(req.params.itemId, req.params.caseId, parsed.data);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // DELETE /cases/:caseId/case-file-items/:itemId
    router.delete('/:itemId', async (req, res, next) => {
        try {
            const item = await engine.deleteItem(req.params.itemId, req.params.caseId);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // POST /cases/:caseId/case-file-items/:itemId/children — addChild
    router.post('/:itemId/children', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.CreateCaseFileItemSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const child = await engine.addChild(req.params.itemId, req.params.caseId, parsed.data);
            res.status(201).json(child);
        }
        catch (err) {
            next(err);
        }
    });
    // DELETE /cases/:caseId/case-file-items/:itemId/parent — removeChild (unlink)
    router.delete('/:itemId/parent', async (req, res, next) => {
        try {
            const item = await engine.removeChild(req.params.itemId, req.params.caseId);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // POST /cases/:caseId/case-file-items/:itemId/references — addReference
    router.post('/:itemId/references', async (req, res, next) => {
        try {
            const parsed = cmmn_zod_1.AddReferenceSchema.safeParse(req.body);
            if (!parsed.success)
                throw new CMMNExceptions_1.ValidationException(parsed.error.message);
            const item = await engine.addReference(req.params.itemId, req.params.caseId, parsed.data.refType, parsed.data.ref);
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    // DELETE /cases/:caseId/case-file-items/:itemId/references/:refType/:ref — removeReference
    router.delete('/:itemId/references/:refType/:ref', async (req, res, next) => {
        try {
            const refType = req.params.refType;
            if (refType !== 'source' && refType !== 'target') {
                throw new CMMNExceptions_1.ValidationException(`refType must be 'source' or 'target', got '${refType}'.`);
            }
            const item = await engine.removeReference(req.params.itemId, req.params.caseId, refType, decodeURIComponent(req.params.ref));
            res.json(item);
        }
        catch (err) {
            next(err);
        }
    });
    return router;
}
