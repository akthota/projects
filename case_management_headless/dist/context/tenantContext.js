"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TenantContext = void 0;
const async_hooks_1 = require("async_hooks");
const storage = new async_hooks_1.AsyncLocalStorage();
exports.TenantContext = {
    run(data, fn) {
        return storage.run(data, fn);
    },
    get() {
        const ctx = storage.getStore();
        if (!ctx)
            throw new Error('No tenant context available');
        return ctx;
    },
    getTenantId() {
        return exports.TenantContext.get().tenantId;
    },
    getUserId() {
        return exports.TenantContext.get().userId;
    },
};
