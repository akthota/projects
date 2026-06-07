"use strict";
/**
 * CaseFileItemEngine — CMMN 1.1 case file item instance management.
 *
 * Sentry evaluation now runs INSIDE each $transaction using the tx client,
 * guaranteeing that any sentry-triggered plan item transitions are part of
 * the same atomic operation as the data mutation that caused them.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CaseFileItemEngine = void 0;
const client_1 = require("@prisma/client");
const TenantContext_1 = require("../context/TenantContext");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
class CaseFileItemEngine {
    prisma;
    sentryEvaluator;
    constructor(prisma, sentryEvaluator) {
        this.prisma = prisma;
        this.sentryEvaluator = sentryEvaluator;
    }
    // ─────────────────────────────────────────────────────────────
    // CREATE
    // ─────────────────────────────────────────────────────────────
    async createItem(caseInstanceId, input) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const instance = await tx.caseInstance.findFirst({ where: { id: caseInstanceId, tenantId } });
            if (!instance)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseInstance', caseInstanceId);
            await this.enforceMultiplicity(tx, caseInstanceId, tenantId, input.definitionRef, input.multiplicity ?? 'Unspecified', input.parentId ?? null);
            const item = await tx.caseFileItemInstance.create({
                data: {
                    tenantId, caseInstanceId,
                    definitionRef: input.definitionRef,
                    multiplicity: input.multiplicity ?? 'Unspecified',
                    data: input.data ?? client_1.Prisma.DbNull,
                    parentId: input.parentId ?? null,
                    sourceRefs: input.sourceRefs ? input.sourceRefs : client_1.Prisma.DbNull,
                    targetRefs: input.targetRefs ? input.targetRefs : client_1.Prisma.DbNull,
                },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: item.id,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'create',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { definitionRef: input.definitionRef, multiplicity: input.multiplicity },
                    triggeredBy: userId,
                },
            });
            // Sentry evaluation within the same transaction
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, input.definitionRef, 'create', caseInstanceId, tenantId, 0);
            return item;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // READ
    // ─────────────────────────────────────────────────────────────
    async getItem(itemId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const item = await this.prisma.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
        if (!item)
            throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
        return item;
    }
    async listItems(caseInstanceId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        return this.prisma.caseFileItemInstance.findMany({ where: { caseInstanceId, tenantId }, orderBy: { createdAt: 'asc' } });
    }
    // ─────────────────────────────────────────────────────────────
    // UPDATE  (partial)
    // ─────────────────────────────────────────────────────────────
    async updateItem(itemId, caseInstanceId, input) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
            if (!existing)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
            if (input.parentId !== undefined && input.parentId !== existing.parentId) {
                await this.enforceMultiplicity(tx, caseInstanceId, tenantId, existing.definitionRef, existing.multiplicity, input.parentId ?? null);
            }
            const updated = await tx.caseFileItemInstance.update({
                where: { id: itemId },
                data: {
                    ...(input.data !== undefined ? { data: input.data ?? client_1.Prisma.DbNull } : {}),
                    ...(input.parentId !== undefined ? { parentId: input.parentId ?? null } : {}),
                    ...(input.sourceRefs !== undefined ? { sourceRefs: input.sourceRefs } : {}),
                    ...(input.targetRefs !== undefined ? { targetRefs: input.targetRefs } : {}),
                    updatedAt: new Date(),
                },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: itemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'update',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { definitionRef: existing.definitionRef },
                    triggeredBy: userId,
                },
            });
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0);
            return updated;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // REPLACE  (full data replacement)
    // ─────────────────────────────────────────────────────────────
    async replaceItem(itemId, caseInstanceId, input) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
            if (!existing)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
            const updated = await tx.caseFileItemInstance.update({
                where: { id: itemId },
                data: { data: input.data ?? client_1.Prisma.DbNull, updatedAt: new Date() },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: itemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'replace',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { definitionRef: existing.definitionRef },
                    triggeredBy: userId,
                },
            });
            // 'replace' fires 'update' data event per CMMN 1.1 §8.4.2
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0);
            return updated;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // ADD CHILD
    // ─────────────────────────────────────────────────────────────
    async addChild(parentItemId, caseInstanceId, input) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const parent = await tx.caseFileItemInstance.findFirst({ where: { id: parentItemId, tenantId } });
            if (!parent)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', parentItemId);
            if (!this.allowsChildren(parent.multiplicity)) {
                throw new CMMNExceptions_1.MultiplicityViolationException({
                    definitionRef: parent.definitionRef,
                    multiplicity: 'ExactlyOne',
                    operation: 'addChild',
                    detail: 'ExactlyOne items cannot have children added.',
                });
            }
            await this.enforceMultiplicity(tx, caseInstanceId, tenantId, input.definitionRef, input.multiplicity ?? 'Unspecified', parentItemId);
            const child = await tx.caseFileItemInstance.create({
                data: {
                    tenantId, caseInstanceId,
                    definitionRef: input.definitionRef,
                    multiplicity: input.multiplicity ?? 'Unspecified',
                    data: input.data ?? client_1.Prisma.DbNull,
                    parentId: parentItemId,
                    sourceRefs: input.sourceRefs ? input.sourceRefs : client_1.Prisma.DbNull,
                    targetRefs: input.targetRefs ? input.targetRefs : client_1.Prisma.DbNull,
                },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: child.id,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'addChild',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { parentId: parentItemId, definitionRef: input.definitionRef },
                    triggeredBy: userId,
                },
            });
            // Fire 'addChild' event on PARENT's definitionRef
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, parent.definitionRef, 'addChild', caseInstanceId, tenantId, 0);
            return child;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // REMOVE CHILD  (unlink without deleting)
    // ─────────────────────────────────────────────────────────────
    async removeChild(childItemId, caseInstanceId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const child = await tx.caseFileItemInstance.findFirst({ where: { id: childItemId, tenantId } });
            if (!child)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', childItemId);
            if (!child.parentId)
                throw new CMMNExceptions_1.ValidationException(`CaseFileItemInstance '${childItemId}' has no parent to remove.`);
            const parent = await tx.caseFileItemInstance.findFirst({ where: { id: child.parentId, tenantId } });
            const updated = await tx.caseFileItemInstance.update({
                where: { id: childItemId },
                data: { parentId: null, updatedAt: new Date() },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: childItemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'removeChild',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { formerParentId: child.parentId, definitionRef: child.definitionRef },
                    triggeredBy: userId,
                },
            });
            const parentRef = parent?.definitionRef ?? child.definitionRef;
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, parentRef, 'removeChild', caseInstanceId, tenantId, 0);
            return updated;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // ADD REFERENCE
    // ─────────────────────────────────────────────────────────────
    async addReference(itemId, caseInstanceId, refType, ref) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
            if (!existing)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
            const field = refType === 'source' ? 'sourceRefs' : 'targetRefs';
            const current = existing[field] ?? [];
            if (current.includes(ref))
                throw new CMMNExceptions_1.ValidationException(`Reference '${ref}' already exists in ${field}.`);
            const updated = await tx.caseFileItemInstance.update({
                where: { id: itemId },
                data: { [field]: [...current, ref], updatedAt: new Date() },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: itemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'addReference',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { refType, ref, definitionRef: existing.definitionRef },
                    triggeredBy: userId,
                },
            });
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0);
            return updated;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // REMOVE REFERENCE
    // ─────────────────────────────────────────────────────────────
    async removeReference(itemId, caseInstanceId, refType, ref) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
            if (!existing)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
            const field = refType === 'source' ? 'sourceRefs' : 'targetRefs';
            const current = existing[field] ?? [];
            if (!current.includes(ref))
                throw new CMMNExceptions_1.ValidationException(`Reference '${ref}' not found in ${field}.`);
            const updated = await tx.caseFileItemInstance.update({
                where: { id: itemId },
                data: { [field]: current.filter((r) => r !== ref), updatedAt: new Date() },
            });
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: itemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'removeReference',
                    oldState: null, newState: 'AVAILABLE',
                    payload: { refType, ref, definitionRef: existing.definitionRef },
                    triggeredBy: userId,
                },
            });
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0);
            return updated;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // DELETE  (hard-delete with audit)
    // ─────────────────────────────────────────────────────────────
    async deleteItem(itemId, caseInstanceId) {
        const tenantId = TenantContext_1.TenantContext.getTenantId();
        const userId = TenantContext_1.TenantContext.getUserId();
        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
            if (!existing)
                throw new CMMNExceptions_1.ResourceNotFoundException('CaseFileItemInstance', itemId);
            if (existing.multiplicity === 'ExactlyOne') {
                throw new CMMNExceptions_1.MultiplicityViolationException({
                    definitionRef: existing.definitionRef,
                    multiplicity: 'ExactlyOne',
                    operation: 'delete',
                    detail: 'ExactlyOne items cannot be deleted.',
                });
            }
            await tx.caseAuditLog.create({
                data: {
                    tenantId, caseInstanceId, caseFileItemInstanceId: itemId,
                    eventType: 'CASE_FILE_ITEM_MUTATION', action: 'delete',
                    oldState: 'AVAILABLE', newState: 'DELETED',
                    payload: { definitionRef: existing.definitionRef },
                    triggeredBy: userId,
                },
            });
            // Evaluate sentries BEFORE hard-delete so they can still read the item
            await this.sentryEvaluator.evaluateOnCaseFileItemMutation(tx, existing.definitionRef, 'delete', caseInstanceId, tenantId, 0);
            await tx.caseFileItemInstance.delete({ where: { id: itemId } });
            return existing;
        });
    }
    // ─────────────────────────────────────────────────────────────
    // INTERNAL HELPERS
    // ─────────────────────────────────────────────────────────────
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async enforceMultiplicity(tx, caseInstanceId, tenantId, definitionRef, multiplicity, parentId) {
        if (multiplicity !== 'ZeroOrOne' && multiplicity !== 'ExactlyOne')
            return;
        const existing = await tx.caseFileItemInstance.count({
            where: { caseInstanceId, tenantId, definitionRef, parentId: parentId ?? undefined },
        });
        if (multiplicity === 'ZeroOrOne' && existing >= 1) {
            throw new CMMNExceptions_1.MultiplicityViolationException({
                definitionRef: definitionRef,
                multiplicity: 'ZeroOrOne',
                operation: 'create',
                detail: 'A case file item with this definitionRef already exists under the same parent.',
            });
        }
        if (multiplicity === 'ExactlyOne' && existing >= 1) {
            throw new CMMNExceptions_1.MultiplicityViolationException({
                definitionRef: definitionRef,
                multiplicity: 'ExactlyOne',
                operation: 'create',
                detail: 'An ExactlyOne item already exists. Use replace or update instead.',
            });
        }
    }
    allowsChildren(multiplicity) {
        return multiplicity !== 'ExactlyOne';
    }
}
exports.CaseFileItemEngine = CaseFileItemEngine;
