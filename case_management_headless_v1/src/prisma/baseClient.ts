/**
 * baseClient.ts — Un-extended Prisma client for cross-tenant operations.
 *
 * The default extended client (./prismaClient) auto-injects
 * `WHERE tenantId = ...` into every query via the tenant-isolation
 * extension. That breaks queries against models without a tenantId
 * column (currently only `Tenant` itself).
 *
 * This module exports a plain PrismaClient with no extension applied.
 * USE ONLY for:
 *   - Tenant CRUD (platform-admin routes)
 *   - Future cross-tenant maintenance jobs
 *
 * Tenant-scoped engine code MUST keep using ./prismaClient so tenant
 * isolation is enforced at the query layer.
 */

import { PrismaClient } from '@prisma/client';

export const baseClient = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['warn', 'error'],
});
