import { PlanItemState, AuditAction } from '@prisma/client';
import { prisma, getTenantId, TenantContext } from '../repository/baseRepository';

// Valid CMMN 1.1 lifecycle transitions
const VALID_TRANSITIONS: Record<string, PlanItemState[]> = {
  [PlanItemState.AVAILABLE]:   [PlanItemState.ENABLED, PlanItemState.DISABLED, PlanItemState.TERMINATED],
  [PlanItemState.ENABLED]:     [PlanItemState.ACTIVE, PlanItemState.DISABLED, PlanItemState.TERMINATED],
  [PlanItemState.ACTIVE]:      [PlanItemState.COMPLETED, PlanItemState.TERMINATED],
  [PlanItemState.DISABLED]:    [PlanItemState.ENABLED, PlanItemState.TERMINATED],
  [PlanItemState.COMPLETED]:   [],
  [PlanItemState.TERMINATED]:  [],
};

function assertTransition(from: PlanItemState, to: PlanItemState): void {
  const allowed = VALID_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid CMMN transition: ${from} → ${to}`);
  }
}

async function transition(
  planItemId: string,
  targetState: PlanItemState,
  triggeredBy: string,
): Promise<void> {
  const tenantId = getTenantId();

  const item = await prisma.planItemInstance.findFirst({
    where: { id: planItemId, tenantId },
  });

  if (!item) throw new Error(`PlanItemInstance ${planItemId} not found for tenant`);

  assertTransition(item.state, targetState);

  await prisma.$transaction([
    prisma.planItemInstance.update({
      where: { id: planItemId },
      data: { state: targetState },
    }),
    prisma.caseAuditLog.create({
      data: {
        tenantId,
        caseInstanceId: item.caseInstanceId,
        planItemInstanceId: planItemId,
        action: AuditAction.TRANSITION,
        oldState: item.state,
        newState: targetState,
        payload: {},
        triggeredBy,
      },
    }),
  ]);
}

export const PlanItemEngine = {
  async enable(planItemId: string): Promise<void> {
    await transition(planItemId, PlanItemState.ENABLED, TenantContext.getUserId());
  },

  async start(planItemId: string): Promise<void> {
    await transition(planItemId, PlanItemState.ACTIVE, TenantContext.getUserId());
  },

  async complete(planItemId: string): Promise<void> {
    await transition(planItemId, PlanItemState.COMPLETED, TenantContext.getUserId());
  },

  async terminate(planItemId: string): Promise<void> {
    await transition(planItemId, PlanItemState.TERMINATED, TenantContext.getUserId());
  },

  // Used internally by the sentry engine (system-triggered)
  async systemEnable(planItemId: string, caseInstanceId: string): Promise<void> {
    const tenantId = getTenantId();
    const item = await prisma.planItemInstance.findFirst({
      where: { id: planItemId, tenantId },
    });
    if (!item) throw new Error(`PlanItemInstance ${planItemId} not found`);
    assertTransition(item.state, PlanItemState.ENABLED);

    await prisma.$transaction([
      prisma.planItemInstance.update({
        where: { id: planItemId },
        data: { state: PlanItemState.ENABLED },
      }),
      prisma.caseAuditLog.create({
        data: {
          tenantId,
          caseInstanceId,
          planItemInstanceId: planItemId,
          action: AuditAction.TRANSITION,
          oldState: item.state,
          newState: PlanItemState.ENABLED,
          payload: { automated: true },
          triggeredBy: 'SYSTEM',
        },
      }),
    ]);
  },
};
