import { Request, Response, NextFunction } from 'express';
import { runWithContext } from '../lib/tenantContext';

// ─── Extend Express Request ───────────────────────────────────────────────────
// req.tenantId / req.userId are kept for convenience (e.g. route-level logging)
// but the authoritative source is TenantContext (AsyncLocalStorage).

declare global {
  namespace Express {
    interface Request {
      tenantId: string;
      userId: string;
    }
  }
}

/**
 * Tenant + user context middleware.
 *
 * 1. Reads `X-Tenant-ID` (required) and `X-User-ID` (required) headers.
 * 2. Validates both are non-empty strings.
 * 3. Binds them into AsyncLocalStorage via `runWithContext`, then calls next().
 *
 * All downstream code — including the repository layer and the sentry engine —
 * reads tenantId/userId from the store without any prop drilling.
 *
 * Header contract:
 *   X-Tenant-ID: <opaque tenant identifier>   (required)
 *   X-User-ID:   <user id or service account>  (required)
 */
export function tenantMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const tenantId = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const userId   = (req.headers['x-user-id']   as string | undefined)?.trim();

  if (!tenantId) {
    res.status(400).json({ error: 'Missing required header: X-Tenant-ID' });
    return;
  }
  if (!userId) {
    res.status(400).json({ error: 'Missing required header: X-User-ID' });
    return;
  }

  // Attach to req for convenience
  req.tenantId = tenantId;
  req.userId   = userId;

  // Bind into AsyncLocalStorage — all async continuations inherit this store
  runWithContext({ tenantId, userId }, () => next());
}
