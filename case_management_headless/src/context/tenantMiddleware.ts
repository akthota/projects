import { Request, Response, NextFunction } from 'express';
import { TenantContext } from './tenantContext';

export function tenantMiddleware(req: Request, res: Response, next: NextFunction): void {
  const tenantId = req.headers['x-tenant-id'] as string | undefined;
  const userId = req.headers['x-user-id'] as string | undefined;

  if (!tenantId || !userId) {
    res.status(401).json({ error: 'X-Tenant-ID and X-User-ID headers are required' });
    return;
  }

  TenantContext.run({ tenantId, userId }, () => next());
}
