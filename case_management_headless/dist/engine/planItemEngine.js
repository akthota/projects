"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlanItemEngine = void 0;
const client_1 = require("@prisma/client");
const baseRepository_1 = require("../repository/baseRepository");
// Valid CMMN 1.1 lifecycle transitions
const VALID_TRANSITIONS = {
    [client_1.PlanItemState.AVAILABLE]: [client_1.PlanItemState.ENABLED, client_1.PlanItemState.DISABLED, client_1.PlanItemState.TERMINATED],
    [client_1.PlanItemState.ENABLED]: [client_1.PlanItemState.ACTIVE, client_1.PlanItemState.DISABLED, client_1.PlanItemState.TERMINATED],
    [client_1.PlanItemState.ACTIVE]: [client_1.PlanItemState.COMPLETED, client_1.PlanItemState.TERMINATED],
    [client_1.PlanItemState.DISABLED]: [client_1.PlanItemState.ENABLED, client_1.PlanItemState.TERMINATED],
    [client_1.PlanItemState.COMPLETED]: [],
    [client_1.PlanItemState.TERMINATED]: [],
};
function assertTransition(from, to) {
    const allowed = VALID_TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) {
        throw new Error(`Invalid CMMN transition: ${from} → ${to}`);
    }
}
async function transition(planItemId, targetState, triggeredBy) {
    const tenantId = (0, baseRepository_1.getTenantId)();
    const item = await baseRepository_1.prisma.planItemInstance.findFirst({
        where: { id: planItemId, tenantId },
    });
    if (!item)
        throw new Error(`PlanItemInstance ${planItemId} not found for tenant`);
    assertTransition(item.state, targetState);
    await baseRepository_1.prisma.$transaction([
        baseRepository_1.prisma.planItemInstance.update({
            where: { id: planItemId },
            data: { state: targetState },
        }),
        baseRepository_1.prisma.caseAuditLog.create({
            data: {
                tenantId,
                caseInstanceId: item.caseInstanceId,
                planItemInstanceId: planItemId,
                action: client_1.AuditAction.TRANSITION,
                oldState: item.state,
                newState: targetState,
                payload: {},
                triggeredBy,
            },
        }),
    ]);
}
exports.PlanItemEngine = {
    async enable(planItemId) {
        await transition(planItemId, client_1.PlanItemState.ENABLED, baseRepository_1.TenantContext.getUserId());
    },
    async start(planItemId) {
        await transition(planItemId, client_1.PlanItemState.ACTIVE, baseRepository_1.TenantContext.getUserId());
    },
    async complete(planItemId) {
        await transition(planItemId, client_1.PlanItemState.COMPLETED, baseRepository_1.TenantContext.getUserId());
    },
    async terminate(planItemId) {
        await transition(planItemId, client_1.PlanItemState.TERMINATED, baseRepository_1.TenantContext.getUserId());
    },
    // Used internally by the sentry engine (system-triggered)
    async systemEnable(planItemId, caseInstanceId) {
        const tenantId = (0, baseRepository_1.getTenantId)();
        const item = await baseRepository_1.prisma.planItemInstance.findFirst({
            where: { id: planItemId, tenantId },
        });
        if (!item)
            throw new Error(`PlanItemInstance ${planItemId} not found`);
        assertTransition(item.state, client_1.PlanItemState.ENABLED);
        await baseRepository_1.prisma.$transaction([
            baseRepository_1.prisma.planItemInstance.update({
                where: { id: planItemId },
                data: { state: client_1.PlanItemState.ENABLED },
            }),
            baseRepository_1.prisma.caseAuditLog.create({
                data: {
                    tenantId,
                    caseInstanceId,
                    planItemInstanceId: planItemId,
                    action: client_1.AuditAction.TRANSITION,
                    oldState: item.state,
                    newState: client_1.PlanItemState.ENABLED,
                    payload: { automated: true },
                    triggeredBy: 'SYSTEM',
                },
            }),
        ]);
    },
};
