/**
 * prismaClient.ts — Extended Prisma client with automatic multi-tenant isolation.
 *
 * Uses Prisma Client Extensions ($extends / query component) to intercept
 * every database operation and enforce tenant boundaries at the data layer,
 * providing a second line of defence behind the application-level tenantId
 * filters already present in each engine.
 *
 * Read operations  (findMany, findFirst, findFirstOrThrow, count, aggregate,
 *                   groupBy):
 *   Automatically injects `WHERE tenantId = TenantContext.getTenantId()`
 *   into every query's where clause.  If no active execution frame exists,
 *   throws TenantContextMissingException.
 *
 * Write operations (create, createMany, createManyAndReturn, update,
 *                   updateMany, updateManyAndReturn, upsert, delete,
 *                   deleteMany):
 *   Validates that an active TenantContext.runWith() scope exists.
 *   Throws TenantContextMissingException if invoked outside one.
 *   Does NOT auto-inject tenantId into data — callers remain responsible
 *   for setting tenantId in create/update payloads (explicit is safer).
 *
 * Usage:
 *   import { prisma } from './prisma/prismaClient';
 *   // all queries are now auto-scoped to the active tenant
 */

import { PrismaClient } from '@prisma/client';
import { TenantContext } from '../context/TenantContext';
import { TenantContextMissingException } from '../exceptions/CMMNExceptions';

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

/**
 * Returns the current tenantId, or throws TenantContextMissingException.
 * Used inside read-operation interceptors.
 */
function requireTenantId(): string {
  const tenantId = TenantContext.getTenantIdOrNull();
  if (!tenantId) throw new TenantContextMissingException();
  return tenantId;
}

/**
 * Validates an active scope exists.
 * Used inside write-operation interceptors.
 */
function requireActiveScope(): void {
  if (!TenantContext.getTenantIdOrNull()) throw new TenantContextMissingException();
}

// ─────────────────────────────────────────────────────────────
// Base client
// ─────────────────────────────────────────────────────────────

const baseClient = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['warn', 'error'],
});

// ─────────────────────────────────────────────────────────────
// Extended client — tenant isolation injected at the query layer
// ─────────────────────────────────────────────────────────────

export const prisma = baseClient.$extends({
  name: 'tenant-isolation',
  query: {
    $allModels: {
      // ── READ: inject tenantId filter ──────────────────────

      async findMany({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      async findFirst({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      async findFirstOrThrow({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      async count({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      async aggregate({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      async groupBy({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        args['where'] = { ...(args['where'] as Record<string, unknown> ?? {}), tenantId: requireTenantId() };
        return query(args);
      },

      // ── WRITE: validate active scope ──────────────────────
      // tenantId must still be set explicitly in the data payload
      // by the calling engine (defence-in-depth).

      async create({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async createMany({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async createManyAndReturn({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async update({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async updateMany({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async upsert({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async delete({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },

      async deleteMany({ args, query }: { args: Record<string, unknown>; query: (args: Record<string, unknown>) => Promise<unknown> }) {
        requireActiveScope();
        return query(args);
      },
    },
  },
});

/**
 * The TypeScript type of the extended Prisma client.
 * Use this when you need to type a variable or parameter that holds
 * the extended client (e.g. for test mocking).
 */
export type ExtendedPrismaClient = typeof prisma;
