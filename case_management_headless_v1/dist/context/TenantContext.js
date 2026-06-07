"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.TenantContext = void 0;
const async_hooks_1 = require("async_hooks");
const storage = new async_hooks_1.AsyncLocalStorage();
exports.TenantContext = {
    /**
     * Run fn inside a tenant + user execution scope.
     */
    runWith(tenantId, fn, userId = 'SYSTEM_ENGINE') {
        return storage.run({ tenantId, userId }, fn);
    },
    /**
     * Returns the active tenantId.
     * Throws if called outside a TenantContext.runWith() scope.
     */
    getTenantId() {
        const store = storage.getStore();
        if (!store) {
            throw new Error('TenantContext: No tenant context active. ' +
                'Wrap request handler with TenantContext.runWith().');
        }
        return store.tenantId;
    },
    /**
     * Returns the active userId (defaults to "SYSTEM_ENGINE").
     * Throws if called outside a TenantContext.runWith() scope.
     */
    getUserId() {
        const store = storage.getStore();
        if (!store) {
            throw new Error('TenantContext: No tenant context active. ' +
                'Wrap request handler with TenantContext.runWith().');
        }
        return store.userId;
    },
    /**
     * Returns the tenantId or null — safe to call anywhere.
     * Used by the Prisma extension to check whether a scope is active.
     */
    getTenantIdOrNull() {
        return storage.getStore()?.tenantId ?? null;
    },
};
