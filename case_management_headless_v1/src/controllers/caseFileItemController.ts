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

import { Router, Request, Response, NextFunction } from 'express';
import { CaseFileItemEngine } from '../core/CaseFileItemEngine';
import {
  CreateCaseFileItemSchema,
  UpdateCaseFileItemSchema,
  ReplaceCaseFileItemSchema,
  AddReferenceSchema,
} from '../types/cmmn.zod';
import { ValidationException } from '../exceptions/CMMNExceptions';

export function caseFileItemRouter(engine: CaseFileItemEngine): Router {
  const router = Router({ mergeParams: true });

  // POST /cases/:caseId/case-file-items
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateCaseFileItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const item = await engine.createItem(req.params.caseId, parsed.data);
      res.status(201).json(item);
    } catch (err) { next(err); }
  });

  // GET /cases/:caseId/case-file-items
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const items = await engine.listItems(req.params.caseId);
      res.json(items);
    } catch (err) { next(err); }
  });

  // GET /cases/:caseId/case-file-items/:itemId
  router.get('/:itemId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await engine.getItem(req.params.itemId);
      res.json(item);
    } catch (err) { next(err); }
  });

  // PATCH /cases/:caseId/case-file-items/:itemId — partial update
  router.patch('/:itemId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = UpdateCaseFileItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const item = await engine.updateItem(req.params.itemId, req.params.caseId, parsed.data);
      res.json(item);
    } catch (err) { next(err); }
  });

  // PUT /cases/:caseId/case-file-items/:itemId — full data replacement
  router.put('/:itemId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ReplaceCaseFileItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const item = await engine.replaceItem(req.params.itemId, req.params.caseId, parsed.data);
      res.json(item);
    } catch (err) { next(err); }
  });

  // DELETE /cases/:caseId/case-file-items/:itemId
  router.delete('/:itemId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await engine.deleteItem(req.params.itemId, req.params.caseId);
      res.json(item);
    } catch (err) { next(err); }
  });

  // POST /cases/:caseId/case-file-items/:itemId/children — addChild
  router.post('/:itemId/children', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateCaseFileItemSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const child = await engine.addChild(req.params.itemId, req.params.caseId, parsed.data);
      res.status(201).json(child);
    } catch (err) { next(err); }
  });

  // DELETE /cases/:caseId/case-file-items/:itemId/parent — removeChild (unlink)
  router.delete('/:itemId/parent', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await engine.removeChild(req.params.itemId, req.params.caseId);
      res.json(item);
    } catch (err) { next(err); }
  });

  // POST /cases/:caseId/case-file-items/:itemId/references — addReference
  router.post('/:itemId/references', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = AddReferenceSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const item = await engine.addReference(
        req.params.itemId, req.params.caseId,
        parsed.data.refType, parsed.data.ref,
      );
      res.json(item);
    } catch (err) { next(err); }
  });

  // DELETE /cases/:caseId/case-file-items/:itemId/references/:refType/:ref — removeReference
  router.delete('/:itemId/references/:refType/:ref', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const refType = req.params.refType;
      if (refType !== 'source' && refType !== 'target') {
        throw new ValidationException(`refType must be 'source' or 'target', got '${refType}'.`);
      }
      const item = await engine.removeReference(
        req.params.itemId, req.params.caseId,
        refType, decodeURIComponent(req.params.ref),
      );
      res.json(item);
    } catch (err) { next(err); }
  });

  return router;
}
