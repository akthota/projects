"use strict";
/**
 * PlanItemEngine — CMMN 1.1 plan item lifecycle state machine.
 *
 * Sentry evaluation now runs INSIDE the same Prisma transaction as the
 * triggering state change, ensuring atomicity across the entire cascade chain.
 *
 * Two transition paths:
 *  1. transition()                   — public API; opens its own $transaction;
 *                                      sentry evaluation runs within that tx.
 *  2. _cascadeTransitionWithinTx()   — called by SentryEvaluator during cascade;
 *                                      uses the already-open tx passed in.
 *
 * Post-commit (outside tx):
 *  - checkAutoComplete checks parent STAGE after every child transition.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlanItemEngine = void 0;
const client_1 = require("@prisma/client");
const TenantContext_1 = require("../context/TenantContext");
const cmmn_zod_1 = require("../types/cmmn.zod");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
class PlanItemEngine {
    prisma;
    sentryEvaluator;
    constructor(prisma, sentryEvaluator) {
        this.prisma = prisma;
        this.sentryEvaluator = sentryEvaluator;
    }
    // ─────────────────────────────────────────────────────────────
    // CREATE
    // ─────────────────────────────────────────────────────────────
    async createPlanItem(caseInstanceId, input) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        const { item, definitionJson } = await this.prisma.$transaction(async (tx) => {
            const caseInstance = await tx.caseInstance.findFirst({
                where: { id: caseInstanceId, tenantId },
                include: { definition: true },
            });
            if (!caseInstance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', caseInstanceId);
            const item = await tx.planItemInstance.create({
                data: {
                    tenantId,
                    caseInstanceId,
                    elementId: input.elementId,
                    name: input.name,
                    type: input.type,
                    parentId: input.parentId ?? null,
                    itemControl: input.itemControl ?? client_1.Prisma.DbNull,
                    state: 'AVAILABLE',
                },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId,
                    planItemInstanceId: item.id,
                    eventType: 'PLAN_ITEM_TRANSITION',
                    action: 'create',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { elementId: input.elementId, type: input.type },
                    triggeredBy: userId,
                },
            });
            return { item, definitionJson: caseInstance.definition.jsonDefinition };
        });
        // Post-commit: auto-advance if no entryCriteria
        const elementDef = this.findElementInDefinition(definitionJson, input.elementId);
        if (elementDef) {
            const hasEntryCriteria = Array.isArray(elementDef.entryCriteria) && elementDef.entryCriteria.length > 0;
            if (!hasEntryCriteria) {
                const caseVars = await this.loadCaseVariables(caseInstanceId);
                const manualActivation = this.evaluateRuleCondition(elementDef.manualActivationRule?.condition, caseVars);
                await this.transition(item.id, manualActivation ? 'enable' : 'start', 'SYSTEM_ENGINE');
            }
        }
        return item;
    }
    // ─────────────────────────────────────────────────────────────
    // PUBLIC TRANSITION — opens its own $transaction
    // ─────────────────────────────────────────────────────────────
    async transition(planItemId, event, triggeredBy) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = triggeredBy ?? TenantContext_1.TenantContext.getUserId();
        const planItem = await this.prisma.planItemInstance.findFirst({
            where: { id: planItemId, tenantId },
        });
        if (!planItem)
            throw new CMMNExceptions_1.ResourceNotFoundException('PlanItemInstance', planItemId);
        const targetState = this.resolveTransition(planItem.state, event);
        try {
            const updated = await this.prisma.$transaction(async (tx) => {
                const current = await tx.planItemInstance.findFirst({
                    where: { id: planItemId, tenantId },
                });
                if (!current)
                    throw new CMMNExceptions_1.ResourceNotFoundException('PlanItemInstance', planItemId);
                if (current.state !== planItem.state) {
                    throw new CMMNExceptions_1.ConcurrentModificationException('PlanItemInstance', planItemId);
                }
                const updated = await tx.planItemInstance.update({
                    where: { id: planItemId },
                    data: { state: targetState, updatedAt: new Date() },
                });
                await tx.caseAuditLog.create({
                    data: {
                        tenantId,
                        caseInstanceId: planItem.caseInstanceId,
                        planItemInstanceId: planItemId,
                        eventType: 'PLAN_ITEM_TRANSITION',
                        action: event,
                        oldState: planItem.state,
                        newState: targetState,
                        payload: { elementId: planItem.elementId },
                        triggeredBy: userId,
                    },
                });
                // ── Sentry evaluation WITHIN the same transaction ──
                const itemControl = planItem.itemControl ?? {};
                const isBlocking = itemControl.isBlocking ?? false;
                const isStartEvent = event === 'start' || event === 'manualStart';
                if (!isBlocking || !isStartEvent) {
                    await this.sentryEvaluator.evaluateOnPlanItemTransition(tx, planItem.elementId, event, planItem.caseInstanceId, tenantId, 0);
                }
                // ── STAGE cascade termination within same tx ──
                if (planItem.type === 'STAGE' && (event === 'terminate' || event === 'exit')) {
                    await this.cascadeTerminateChildrenWithinTx(tx, planItemId, planItem.caseInstanceId, tenantId, 0);
                }
                return updated;
            });
            // Post-commit: parent stage auto-complete check (opens its own tx)
            await this.checkAutoComplete(planItem.caseInstanceId, planItem.parentId);
            return updated;
        }
        catch (err) {
            if (err instanceof Error &&
                'code' in err &&
                err.code === 'P2034') {
                throw new CMMNExceptions_1.ConcurrentModificationException('PlanItemInstance', planItemId);
            }
            throw err;
        }
    }
    // ─────────────────────────────────────────────────────────────
    // CASCADE TRANSITION — called by SentryEvaluator within an open tx
    // ─────────────────────────────────────────────────────────────
    /**
     * Applies a cascaded transition using an already-open Prisma transaction.
     * Does NOT open a new transaction. Does NOT call checkAutoComplete (post-commit
     * only). Re-enters sentry evaluation recursively at depth+1.
     */
    async _cascadeTransitionWithinTx(tx, planItemId, event, triggeredBy, depth) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const client = tx;
        const planItem = await client.planItemInstance.findFirst({
            where: { id: planItemId, tenantId },
        });
        if (!planItem)
            return;
        // Validate and resolve target state
        let targetState;
        try {
            targetState = this.resolveTransition(planItem.state, event);
        }
        catch {
            return; // illegal transition in cascade — skip silently
        }
        // Apply state update
        await client.planItemInstance.update({
            where: { id: planItemId },
            data: { state: targetState, updatedAt: new Date() },
        });
        // Audit log
        await client.caseAuditLog.create({
            data: {
                tenantId,
                caseInstanceId: planItem.caseInstanceId,
                planItemInstanceId: planItemId,
                eventType: 'PLAN_ITEM_TRANSITION',
                action: event,
                oldState: planItem.state,
                newState: targetState,
                payload: { elementId: planItem.elementId, cascadeDepth: depth },
                triggeredBy,
            },
        });
        // isBlocking gate: suppress sentry eval on start for blocking items
        const itemControl = planItem.itemControl ?? {};
        const isBlocking = itemControl.isBlocking ?? false;
        if (!isBlocking || event !== 'start') {
            await this.sentryEvaluator.evaluateOnPlanItemTransition(tx, planItem.elementId, event, planItem.caseInstanceId, tenantId, depth);
        }
        // STAGE cascade termination
        if (planItem.type === 'STAGE' && (event === 'terminate')) {
            await this.cascadeTerminateChildrenWithinTx(tx, planItemId, planItem.caseInstanceId, tenantId, depth);
        }
    }
    // ─────────────────────────────────────────────────────────────
    // QUERY
    // ─────────────────────────────────────────────────────────────
    async getPlanItem(planItemId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const item = await this.prisma.planItemInstance.findFirst({
            where: { id: planItemId, tenantId },
        });
        if (!item)
            throw new CMMNExceptions_1.ResourceNotFoundException('PlanItemInstance', planItemId);
        return item;
    }
    async listPlanItems(caseInstanceId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        return this.prisma.planItemInstance.findMany({
            where: { caseInstanceId, tenantId },
            orderBy: { createdAt: 'asc' },
        });
    }
    async getPlanItemAuditLog(planItemId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const item = await this.prisma.planItemInstance.findFirst({
            where: { id: planItemId, tenantId },
        });
        if (!item)
            throw new CMMNExceptions_1.ResourceNotFoundException('PlanItemInstance', planItemId);
        return this.prisma.caseAuditLog.findMany({
            where: { planItemInstanceId: planItemId, tenantId },
            orderBy: { createdAt: 'asc' },
        });
    }
    // ─────────────────────────────────────────────────────────────
    // INTERNAL HELPERS
    // ─────────────────────────────────────────────────────────────
    resolveTransition(currentState, event) {
        const key = `${currentState}:${event}`;
        const target = cmmn_zod_1.TRANSITION_TABLE[key];
        if (!target) {
            throw new CMMNExceptions_1.InvalidLifecycleTransitionException({
                planItemId: '(unknown)',
                currentState,
                event,
            });
        }
        return target;
    }
    /** Recursively terminate all non-terminal children of a STAGE within the open tx. */
    async cascadeTerminateChildrenWithinTx(tx, stageId, caseInstanceId, tenantId, depth) {
        if (depth >= 20)
            return; // safety bound
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const client = tx;
        const children = await client.planItemInstance.findMany({
            where: { parentId: stageId, tenantId, caseInstanceId },
        });
        for (const child of children) {
            if (!cmmn_zod_1.TERMINAL_STATES.includes(child.state)) {
                await this._cascadeTransitionWithinTx(tx, child.id, 'terminate', 'SYSTEM_ENGINE', depth + 1);
            }
        }
    }
    /** Post-commit: checks whether a parent STAGE should auto-complete. */
    async checkAutoComplete(caseInstanceId, parentId) {
        if (!parentId)
            return;
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const parent = await this.prisma.planItemInstance.findFirst({
            where: { id: parentId, tenantId, type: 'STAGE' },
        });
        if (!parent || parent.state !== 'ACTIVE')
            return;
        const itemControl = parent.itemControl ?? {};
        if (!itemControl.autoComplete)
            return;
        const children = await this.prisma.planItemInstance.findMany({
            where: { parentId, tenantId, caseInstanceId },
        });
        if (children.length === 0)
            return;
        const caseVars = await this.loadCaseVariables(caseInstanceId);
        const hasBlockingChild = children.some((c) => {
            if (cmmn_zod_1.TERMINAL_STATES.includes(c.state))
                return false;
            const ctrl = c.itemControl ?? {};
            if (ctrl.required === true)
                return true;
            if (ctrl.requiredRule?.condition) {
                return this.evaluateRuleCondition(ctrl.requiredRule.condition, caseVars);
            }
            return false;
        });
        if (!hasBlockingChild) {
            await this.transition(parentId, 'complete', 'SYSTEM_ENGINE');
        }
    }
    findElementInDefinition(json, elementId) {
        return json.planItems?.find((el) => el.id === elementId);
    }
    evaluateRuleCondition(condition, variables) {
        if (!condition)
            return false;
        try {
            return this.sentryEvaluator.evaluateCondition(condition, variables);
        }
        catch {
            return false;
        }
    }
    async loadCaseVariables(caseInstanceId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const items = await this.prisma.caseFileItemInstance.findMany({
            where: { caseInstanceId, tenantId },
            select: { definitionRef: true, data: true },
        });
        const vars = {};
        for (const item of items) {
            vars[item.definitionRef] = item.data ?? null;
        }
        return vars;
    }
}
exports.PlanItemEngine = PlanItemEngine;
