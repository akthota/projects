/**
 * Case Definition routes
 *
 * POST   /api/definitions          — import a CMMN 1.1 JSON definition
 * GET    /api/definitions          — list definitions for tenant
 * GET    /api/definitions/:id      — get single definition
 */

import { Router, Request, Response, NextFunction } from 'express';
import { repo } from '../lib/prisma';
import { CmmnDefinitions } from '../types/cmmn';

const router = Router();

// POST /api/definitions — import a CMMN 1.1 Definitions JSON
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body as {
      key: string;
      version?: number;
      definition: CmmnDefinitions;
    };

    if (!body.key || !body.definition) {
      res.status(400).json({ error: 'key and definition are required' });
      return;
    }

    if (!body.definition.targetNamespace) {
      res.status(400).json({ error: 'definition.targetNamespace is required' });
      return;
    }

    const db = repo();

    const existing = await db.caseDefinition.findByKeyVersion(
      body.key,
      body.version ?? 1
    );
    if (existing) {
      res.status(409).json({ error: `Definition '${body.key}' v${body.version ?? 1} already exists` });
      return;
    }

    const def = await db.caseDefinition.create({
      key: body.key,
      version: body.version ?? 1,
      name: body.definition.name ?? body.key,
      targetNamespace: body.definition.targetNamespace,
      expressionLanguage: body.definition.expressionLanguage,
      exporter: body.definition.exporter,
      exporterVersion: body.definition.exporterVersion,
      jsonDefinition: body.definition as object,
    });

    res.status(201).json(def);
  } catch (err) {
    next(err);
  }
});

// GET /api/definitions
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = repo();
    const defs = await db.caseDefinition.findMany();
    res.json(defs);
  } catch (err) {
    next(err);
  }
});

// GET /api/definitions/:id
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = repo();
    const def = await db.caseDefinition.findById(req.params.id);
    if (!def) {
      res.status(404).json({ error: 'Definition not found' });
      return;
    }
    res.json(def);
  } catch (err) {
    next(err);
  }
});

export default router;
