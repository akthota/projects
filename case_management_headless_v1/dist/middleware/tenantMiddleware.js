"use strict";
/**
 * tenantMiddleware — Express middleware that extracts X-Tenant-ID and
 * X-User-ID from inbound requests and wraps the downstream handler in
 * a TenantContext.runWith() execution scope.
 *
 * Header priority:
 *   1. X-Tenant-ID  (explicit header, service-to-service calls)
 *   2. Authorization Bearer JWT — base64-decode payload, read tenantId + sub
 *
 * In production, replace the stub JWT parser with jsonwebtoken.verify().
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.tenantMiddleware = tenantMiddleware;
const TenantContext_1 = require("../context/TenantContext");
function extractIdentity(req) {
    // Express normalises header names to lowercase.
    // X-Tenant-ID → x-tenant-id, X-User-ID → x-user-id
    const headerTenant = req.headers['x-tenant-id'];
    if (typeof headerTenant === 'string' && headerTenant.trim()) {
        const rawUserId = req.headers['x-user-id'];
        const userId = typeof rawUserId === 'string' && rawUserId.trim()
            ? rawUserId.trim()
            : 'SYSTEM_ENGINE';
        return { tenantId: headerTenant.trim(), userId };
    }
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7);
        try {
            const parts = token.split('.');
            if (parts.length === 3) {
                const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
                const tenantId = payload['tenantId'] ?? payload['sub'];
                const userId = payload['userId'] ?? payload['sub'] ?? 'SYSTEM_ENGINE';
                if (typeof tenantId === 'string' && tenantId.trim()) {
                    return {
                        tenantId: tenantId.trim(),
                        userId: typeof userId === 'string' ? userId.trim() : 'SYSTEM_ENGINE',
                    };
                }
            }
        }
        catch {
            // malformed token — fall through
        }
    }
    return null;
}
function tenantMiddleware(req, res, next) {
    const identity = extractIdentity(req);
    if (!identity) {
        res.status(401).json({
            error: 'MISSING_TENANT',
            message: 'Request must supply X-Tenant-ID and X-User-ID headers, ' +
                'or a Bearer JWT containing tenantId and userId claims.',
        });
        return;
    }
    TenantContext_1.TenantContext.runWith(identity.tenantId, () => next(), identity.userId);
}
