"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.prisma = void 0;
const client_1 = require("@prisma/client");
const TenantContext_1 = require("../context/TenantContext");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────
/**
 * Returns the current tenantId, or throws TenantContextMissingException.
 * Used inside read-operation interceptors.
 */
function requireTenantId() {
    const tenantId = TenantContext_1.TenantContext.getTenantIdOrNull();
    if (!tenantId)
        throw new CMMNExceptions_1.TenantContextMissingException();
    return tenantId;
}
/**
 * Validates an active scope exists.
 * Used inside write-operation interceptors.
 */
function requireActiveScope() {
    if (!TenantContext_1.TenantContext.getTenantIdOrNull())
        throw new CMMNExceptions_1.TenantContextMissingException();
}
// ─────────────────────────────────────────────────────────────
// Base client
// ─────────────────────────────────────────────────────────────
const baseClient = new client_1.PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['warn', 'error'],
});
// ─────────────────────────────────────────────────────────────
// Extended client — tenant isolation injected at the query layer
// ─────────────────────────────────────────────────────────────
exports.prisma = baseClient.$extends({
    name: 'tenant-isolation',
    query: {
        $allModels: {
            // ── READ: inject tenantId filter ──────────────────────
            async findMany({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            async findFirst({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            async findFirstOrThrow({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            async count({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            async aggregate({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            async groupBy({ args, query }) {
                args['where'] = { ...(args['where'] ?? {}), tenantId: requireTenantId() };
                return query(args);
            },
            // ── WRITE: validate active scope ──────────────────────
            // tenantId must still be set explicitly in the data payload
            // by the calling engine (defence-in-depth).
            async create({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async createMany({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async createManyAndReturn({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async update({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async updateMany({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async upsert({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async delete({ args, query }) {
                requireActiveScope();
                return query(args);
            },
            async deleteMany({ args, query }) {
                requireActiveScope();
                return query(args);
            },
        },
    },
});
