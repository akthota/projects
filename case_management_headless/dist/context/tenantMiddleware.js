"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tenantMiddleware = tenantMiddleware;
const tenantContext_1 = require("./tenantContext");
function tenantMiddleware(req, res, next) {
    const tenantId = req.headers['x-tenant-id'];
    const userId = req.headers['x-user-id'];
    if (!tenantId || !userId) {
        res.status(401).json({ error: 'X-Tenant-ID and X-User-ID headers are required' });
        return;
    }
    tenantContext_1.TenantContext.run({ tenantId, userId }, () => next());
}
