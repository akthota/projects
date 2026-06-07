/**
 * TenantContext — AsyncLocalStorage-based tenant isolation.
 *
 * Every request carries a tenantId and userId that flow transparently
 * into engine and Prisma calls without prop-drilling.
 *
 * Usage:
 *   TenantContext.runWith(tenantId, fn, userId)  — wraps a handler
 *   TenantContext.getTenantId()                  — read inside a scope
 *   TenantContext.getUserId()                    — read inside a scope
 *   TenantContext.getTenantIdOrNull()            — safe read (returns null if no scope)
 */

import { AsyncLocalStorage } from 'async_hooks';

interface TenantContextData {
  tenantId: string;
  userId: string;
  roles: string[];
}

const storage = new AsyncLocalStorage<TenantContextData>();

export const TenantContext = {
  /**
   * Run fn inside a tenant + user execution scope.
   * `roles` defaults to [] for backward compatibility with system callers.
   */
  runWith<T>(tenantId: string, fn: () => T, userId = 'SYSTEM_ENGINE', roles: string[] = []): T {
    return storage.run({ tenantId, userId, roles }, fn);
  },

  /**
   * Returns the active tenantId.
   * Throws if called outside a TenantContext.runWith() scope.
   */
  getTenantId(): string {
    const store = storage.getStore();
    if (!store) {
      throw new Error(
        'TenantContext: No tenant context active. ' +
        'Wrap request handler with TenantContext.runWith().',
      );
    }
    return store.tenantId;
  },

  /**
   * Returns the active userId (defaults to "SYSTEM_ENGINE").
   * Throws if called outside a TenantContext.runWith() scope.
   */
  getUserId(): string {
    const store = storage.getStore();
    if (!store) {
      throw new Error(
        'TenantContext: No tenant context active. ' +
        'Wrap request handler with TenantContext.runWith().',
      );
    }
    return store.userId;
  },

  /**
   * Returns the tenantId or null — safe to call anywhere.
   * Used by the Prisma extension to check whether a scope is active.
   */
  getTenantIdOrNull(): string | null {
    return storage.getStore()?.tenantId ?? null;
  },

  /**
   * Returns the active user's roles (e.g. ["platform-admin", "tenant-admin"]).
   * Returns [] if no scope is active or no roles were supplied.
   */
  getRoles(): string[] {
    return storage.getStore()?.roles ?? [];
  },
};
