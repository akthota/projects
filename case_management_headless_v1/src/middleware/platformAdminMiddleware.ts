/**
 * platformAdminMiddleware — Gates routes that operate across tenants
 * (e.g. /tenants CRUD). Requires the caller's JWT to carry a
 * "platform-admin" role claim.
 *
 * Auth model:
 *   - Identity is extracted from the JWT (or X-Roles header for s2s).
 *   - Tenant scope is NOT established: platform admins act outside any
 *     single tenant. Downstream handlers must use the base (un-extended)
 *     Prisma client because the tenant-isolation extension requires an
 *     active TenantContext scope.
 *   - We still establish a thin TenantContext using a synthetic
 *     "__platform__" tenantId so downstream code that reads userId/roles
 *     works uniformly. Writes against tenant-scoped models will fail
 *     loudly because they don't carry tenantId="__platform__" rows.
 *
 * ASSUMPTION: JWT payload includes `roles: string[]` containing
 * "platform-admin". See tenantMiddleware.extractRolesFromPayload — change
 * there if IDP uses a different claim shape.
 */

import { Request, Response, NextFunction } from 'express';
import { TenantContext } from '../context/TenantContext';

const PLATFORM_TENANT_SENTINEL = '__platform__';
const PLATFORM_ADMIN_ROLE = 'platform-admin';

interface AdminIdentity {
  userId: string;
  roles: string[];
}

function extractAdminIdentity(req: Request): AdminIdentity | null {
  // Path 1: explicit headers (service-to-service)
  const rawUserId = req.headers['x-user-id'];
  const rawRoles = req.headers['x-roles'];
  if (typeof rawUserId === 'string' && rawUserId.trim()) {
    const roles =
      typeof rawRoles === 'string' && rawRoles.trim()
        ? rawRoles.split(',').map((r) => r.trim()).filter(Boolean)
        : [];
    return { userId: rawUserId.trim(), roles };
  }

  // Path 2: JWT
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const parts = authHeader.slice(7).split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(
          Buffer.from(parts[1], 'base64url').toString('utf8'),
        ) as Record<string, unknown>;
        const userId = payload['userId'] ?? payload['sub'];
        const rolesClaim = payload['roles'];
        const roles = Array.isArray(rolesClaim)
          ? rolesClaim.filter((r): r is string => typeof r === 'string')
          : [];
        if (typeof userId === 'string' && userId.trim()) {
          return { userId: userId.trim(), roles };
        }
      }
    } catch {
      // malformed token — fall through
    }
  }

  return null;
}

export function platformAdminMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const identity = extractAdminIdentity(req);

  if (!identity) {
    res.status(401).json({
      error: 'MISSING_IDENTITY',
      message:
        'Platform-admin routes require X-User-ID + X-Roles headers or a Bearer JWT.',
    });
    return;
  }

  if (!identity.roles.includes(PLATFORM_ADMIN_ROLE)) {
    res.status(403).json({
      error: 'FORBIDDEN',
      code: 'FORBIDDEN',
      message: `Caller lacks required role '${PLATFORM_ADMIN_ROLE}'.`,
      context: { requiredRole: PLATFORM_ADMIN_ROLE, actualRoles: identity.roles },
    });
    return;
  }

  // Establish a synthetic scope so downstream code can read userId/roles.
  // Writes to tenant-scoped models will fail (no real tenantId), which is
  // the intended safety: platform-admin handlers must use the base client.
  TenantContext.runWith(
    PLATFORM_TENANT_SENTINEL,
    () => next(),
    identity.userId,
    identity.roles,
  );
}
