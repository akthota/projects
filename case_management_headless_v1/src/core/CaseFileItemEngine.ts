/**
 * CaseFileItemEngine — CMMN 1.1 case file item instance management.
 *
 * Sentry evaluation now runs INSIDE each $transaction using the tx client,
 * guaranteeing that any sentry-triggered plan item transitions are part of
 * the same atomic operation as the data mutation that caused them.
 */

import { PrismaClient, CaseFileItemInstance, Prisma } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import {
  CreateCaseFileItemInput,
  UpdateCaseFileItemInput,
  ReplaceCaseFileItemInput,
} from '../types/cmmn.zod';
import {
  ResourceNotFoundException,
  MultiplicityViolationException,
  ValidationException,
} from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from './SentryEvaluator';

export class CaseFileItemEngine {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sentryEvaluator: SentryEvaluator,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  async createItem(caseInstanceId: string, input: CreateCaseFileItemInput): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const instance = await tx.caseInstance.findFirst({ where: { id: caseInstanceId, tenantId } });
      if (!instance) throw new ResourceNotFoundException('CaseInstance', caseInstanceId);

      await this.enforceMultiplicity(tx, caseInstanceId, tenantId, input.definitionRef, input.multiplicity ?? 'Unspecified', input.parentId ?? null);

      const item = await tx.caseFileItemInstance.create({
        data: {
          tenantId, caseInstanceId,
          definitionRef: input.definitionRef,
          multiplicity: input.multiplicity ?? 'Unspecified',
          data: (input.data as object | null | undefined) ?? Prisma.DbNull,
          parentId: input.parentId ?? null,
          sourceRefs: input.sourceRefs ? (input.sourceRefs as string[]) : Prisma.DbNull,
          targetRefs: input.targetRefs ? (input.targetRefs as string[]) : Prisma.DbNull,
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
      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, input.definitionRef, 'create', caseInstanceId, tenantId, 0,
      );

      return item;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // READ
  // ─────────────────────────────────────────────────────────────

  async getItem(itemId: string): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const item = await this.prisma.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
    if (!item) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);
    return item;
  }

  async listItems(caseInstanceId: string): Promise<CaseFileItemInstance[]> {
    const tenantId = TenantContext.getTenantId();
    return this.prisma.caseFileItemInstance.findMany({ where: { caseInstanceId, tenantId }, orderBy: { createdAt: 'asc' } });
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE  (partial)
  // ─────────────────────────────────────────────────────────────

  async updateItem(itemId: string, caseInstanceId: string, input: UpdateCaseFileItemInput): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
      if (!existing) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);

      if (input.parentId !== undefined && input.parentId !== existing.parentId) {
        await this.enforceMultiplicity(tx, caseInstanceId, tenantId, existing.definitionRef, existing.multiplicity, input.parentId ?? null);
      }

      const updated = await tx.caseFileItemInstance.update({
        where: { id: itemId },
        data: {
          ...(input.data !== undefined ? { data: (input.data as object | null) ?? Prisma.DbNull } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId ?? null } : {}),
          ...(input.sourceRefs !== undefined ? { sourceRefs: input.sourceRefs as string[] } : {}),
          ...(input.targetRefs !== undefined ? { targetRefs: input.targetRefs as string[] } : {}),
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

      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // REPLACE  (full data replacement)
  // ─────────────────────────────────────────────────────────────

  async replaceItem(itemId: string, caseInstanceId: string, input: ReplaceCaseFileItemInput): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
      if (!existing) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);

      const updated = await tx.caseFileItemInstance.update({
        where: { id: itemId },
        data: { data: (input.data as object | null) ?? Prisma.DbNull, updatedAt: new Date() },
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
      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // ADD CHILD
  // ─────────────────────────────────────────────────────────────

  async addChild(parentItemId: string, caseInstanceId: string, input: CreateCaseFileItemInput): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const parent = await tx.caseFileItemInstance.findFirst({ where: { id: parentItemId, tenantId } });
      if (!parent) throw new ResourceNotFoundException('CaseFileItemInstance', parentItemId);

      if (!this.allowsChildren(parent.multiplicity)) {
        throw new MultiplicityViolationException({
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
          data: (input.data as object | null | undefined) ?? Prisma.DbNull,
          parentId: parentItemId,
          sourceRefs: input.sourceRefs ? (input.sourceRefs as string[]) : Prisma.DbNull,
          targetRefs: input.targetRefs ? (input.targetRefs as string[]) : Prisma.DbNull,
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
      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, parent.definitionRef, 'addChild', caseInstanceId, tenantId, 0,
      );

      return child;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // REMOVE CHILD  (unlink without deleting)
  // ─────────────────────────────────────────────────────────────

  async removeChild(childItemId: string, caseInstanceId: string): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const child = await tx.caseFileItemInstance.findFirst({ where: { id: childItemId, tenantId } });
      if (!child) throw new ResourceNotFoundException('CaseFileItemInstance', childItemId);
      if (!child.parentId) throw new ValidationException(`CaseFileItemInstance '${childItemId}' has no parent to remove.`);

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
      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, parentRef, 'removeChild', caseInstanceId, tenantId, 0,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // ADD REFERENCE
  // ─────────────────────────────────────────────────────────────

  async addReference(itemId: string, caseInstanceId: string, refType: 'source' | 'target', ref: string): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
      if (!existing) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);

      const field = refType === 'source' ? 'sourceRefs' : 'targetRefs';
      const current = (existing[field] as string[] | null) ?? [];
      if (current.includes(ref)) throw new ValidationException(`Reference '${ref}' already exists in ${field}.`);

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

      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // REMOVE REFERENCE
  // ─────────────────────────────────────────────────────────────

  async removeReference(itemId: string, caseInstanceId: string, refType: 'source' | 'target', ref: string): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
      if (!existing) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);

      const field = refType === 'source' ? 'sourceRefs' : 'targetRefs';
      const current = (existing[field] as string[] | null) ?? [];
      if (!current.includes(ref)) throw new ValidationException(`Reference '${ref}' not found in ${field}.`);

      const updated = await tx.caseFileItemInstance.update({
        where: { id: itemId },
        data: { [field]: current.filter((r: string) => r !== ref), updatedAt: new Date() },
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

      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, existing.definitionRef, 'update', caseInstanceId, tenantId, 0,
      );

      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // DELETE  (hard-delete with audit)
  // ─────────────────────────────────────────────────────────────

  async deleteItem(itemId: string, caseInstanceId: string): Promise<CaseFileItemInstance> {
    const tenantId = TenantContext.getTenantId();
    const userId = TenantContext.getUserId();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.caseFileItemInstance.findFirst({ where: { id: itemId, tenantId } });
      if (!existing) throw new ResourceNotFoundException('CaseFileItemInstance', itemId);
      if (existing.multiplicity === 'ExactlyOne') {
        throw new MultiplicityViolationException({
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
      await this.sentryEvaluator.evaluateOnCaseFileItemMutation(
        tx, existing.definitionRef, 'delete', caseInstanceId, tenantId, 0,
      );

      await tx.caseFileItemInstance.delete({ where: { id: itemId } });
      return existing;
    });
  }

  // ─────────────────────────────────────────────────────────────
  // INTERNAL HELPERS
  // ─────────────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async enforceMultiplicity(tx: any, caseInstanceId: string, tenantId: string, definitionRef: string, multiplicity: string, parentId: string | null): Promise<void> {
    if (multiplicity !== 'ZeroOrOne' && multiplicity !== 'ExactlyOne') return;
    const existing = await tx.caseFileItemInstance.count({
      where: { caseInstanceId, tenantId, definitionRef, parentId: parentId ?? undefined },
    });
    if (multiplicity === 'ZeroOrOne' && existing >= 1) {
      throw new MultiplicityViolationException({
          definitionRef: definitionRef,
          multiplicity: 'ZeroOrOne',
          operation: 'create',
          detail: 'A case file item with this definitionRef already exists under the same parent.',
        });
    }
    if (multiplicity === 'ExactlyOne' && existing >= 1) {
      throw new MultiplicityViolationException({
          definitionRef: definitionRef,
          multiplicity: 'ExactlyOne',
          operation: 'create',
          detail: 'An ExactlyOne item already exists. Use replace or update instead.',
        });
    }
  }

  private allowsChildren(multiplicity: string): boolean {
    return multiplicity !== 'ExactlyOne';
  }
}
