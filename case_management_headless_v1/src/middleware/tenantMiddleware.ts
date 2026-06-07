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

import { Request, Response, NextFunction } from 'express';
import { TenantContext } from '../context/TenantContext';

interface ExtractedIdentity {
  tenantId: string;
  userId: string;
  roles: string[];
}

/**
 * Extracts a roles[] claim from a JWT payload.
 * ASSUMPTION: IDP issues JWTs with a `roles: string[]` claim.
 * If the IDP uses a different shape (e.g. `realm_access.roles` for Keycloak,
 * `https://your-app/roles` namespaced claim for Auth0), adjust this single
 * function — no other callers depend on the claim location.
 */
function extractRolesFromPayload(payload: Record<string, unknown>): string[] {
  const raw = payload['roles'];
  if (Array.isArray(raw)) {
    return raw.filter((r): r is string => typeof r === 'string');
  }
  return [];
}

function extractIdentity(req: Request): ExtractedIdentity | null {
  // Express normalises header names to lowercase.
  // X-Tenant-ID → x-tenant-id, X-User-ID → x-user-id, X-Roles → x-roles (comma-separated)
  const headerTenant = req.headers['x-tenant-id'];
  if (typeof headerTenant === 'string' && headerTenant.trim()) {
    const rawUserId = req.headers['x-user-id'];
    const userId =
      typeof rawUserId === 'string' && rawUserId.trim()
        ? rawUserId.trim()
        : 'SYSTEM_ENGINE';

    // Header-based roles: comma-separated list in X-Roles (used by service-to-service calls)
    const rawRoles = req.headers['x-roles'];
    const roles =
      typeof rawRoles === 'string' && rawRoles.trim()
        ? rawRoles.split(',').map((r) => r.trim()).filter(Boolean)
        : [];

    return { tenantId: headerTenant.trim(), userId, roles };
  }

  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(
          Buffer.from(parts[1], 'base64url').toString('utf8'),
        ) as Record<string, unknown>;

        const tenantId = payload['tenantId'] ?? payload['sub'];
        const userId   = payload['userId']   ?? payload['sub'] ?? 'SYSTEM_ENGINE';
        const roles    = extractRolesFromPayload(payload);

        if (typeof tenantId === 'string' && tenantId.trim()) {
          return {
            tenantId: tenantId.trim(),
            userId: typeof userId === 'string' ? userId.trim() : 'SYSTEM_ENGINE',
            roles,
          };
        }
      }
    } catch {
      // malformed token — fall through
    }
  }

  return null;
}

export function tenantMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const identity = extractIdentity(req);

  if (!identity) {
    res.status(401).json({
      error: 'MISSING_TENANT',
      message:
        'Request must supply X-Tenant-ID and X-User-ID headers, ' +
        'or a Bearer JWT containing tenantId and userId claims.',
    });
    return;
  }

  TenantContext.runWith(identity.tenantId, () => next(), identity.userId, identity.roles);
}
