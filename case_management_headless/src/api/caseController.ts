import { Request, Response } from 'express';
import { AuditAction, ElementType, PlanItemState, Prisma } from '@prisma/client';
import { prisma, getTenantId, TenantContext } from '../repository/baseRepository';
import { PlanItemEngine } from '../engine/planItemEngine';
import { evaluateSentries } from '../engine/sentryEvaluator';

// POST /api/cases/deploy
export async function deployCaseDefinition(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = getTenantId();
    const { key, version, jsonDefinition } = req.body;

    if (!key || !jsonDefinition) {
      res.status(400).json({ error: 'key and jsonDefinition are required' });
      return;
    }

    const def = await prisma.caseDefinition.create({
      data: { tenantId, key, version: version ?? 1, jsonDefinition },
    });

    res.status(201).json(def);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// POST /api/cases/instance
export async function createCaseInstance(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = getTenantId();
    const userId = TenantContext.getUserId();
    const { caseDefinitionId, caseFileItems } = req.body;

    const def = await prisma.caseDefinition.findFirst({
      where: { id: caseDefinitionId, tenantId },
    });
    if (!def) {
      res.status(404).json({ error: 'CaseDefinition not found' });
      return;
    }

    const jsonDef = def.jsonDefinition as any;
    const planItemDefs: Array<{ id: string; elementType?: string }> = jsonDef.planItems ?? [];

    const instance = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const ci = await tx.caseInstance.create({
        data: { tenantId, caseDefinitionId, caseFileItems: caseFileItems ?? {} },
      });

      const createdItems = await Promise.all(
        planItemDefs.map((pd) =>
          tx.planItemInstance.create({
            data: {
              tenantId,
              caseInstanceId: ci.id,
              elementId: pd.id,
              elementType: (pd.elementType as ElementType) ?? ElementType.TASK,
              state: PlanItemState.AVAILABLE,
            },
          })
        )
      );

      await tx.caseAuditLog.create({
        data: {
          tenantId,
          caseInstanceId: ci.id,
          action: AuditAction.INIT,
          payload: { planItemCount: createdItems.length },
          triggeredBy: userId,
        },
      });

      return ci;
    });

    res.status(201).json(instance);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// GET /api/cases/instance/:id
export async function getCaseInstance(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = getTenantId();
    const { id } = req.params;

    const instance = await prisma.caseInstance.findFirst({
      where: { id, tenantId },
      include: { planItems: true },
    });

    if (!instance) {
      res.status(404).json({ error: 'Case instance not found' });
      return;
    }

    res.json(instance);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// POST /api/cases/tasks/:planItemId/transition
export async function transitionTask(req: Request, res: Response): Promise<void> {
  try {
    const { planItemId } = req.params;
    const { action } = req.body;

    switch (action) {
      case 'enable':
        await PlanItemEngine.enable(planItemId);
        break;
      case 'start':
        await PlanItemEngine.start(planItemId);
        break;
      case 'complete': {
        await PlanItemEngine.complete(planItemId);
        const item = await prisma.planItemInstance.findUnique({ where: { id: planItemId } });
        if (item) await evaluateSentries(item.caseInstanceId);
        break;
      }
      case 'terminate':
        await PlanItemEngine.terminate(planItemId);
        break;
      default:
        res.status(400).json({ error: `Unknown action: ${action}` });
        return;
    }

    res.json({ success: true });
  } catch (err: any) {
    const status = err.message.startsWith('Invalid CMMN') ? 422 : 500;
    res.status(status).json({ error: err.message });
  }
}

// GET /api/cases/instance/:id/history
export async function getCaseHistory(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = getTenantId();
    const { id } = req.params;

    const exists = await prisma.caseInstance.findFirst({ where: { id, tenantId } });
    if (!exists) {
      res.status(404).json({ error: 'Case instance not found' });
      return;
    }

    const logs = await prisma.caseAuditLog.findMany({
      where: { caseInstanceId: id, tenantId },
      orderBy: { createdAt: 'asc' },
    });

    res.json(logs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}
