/**
 * tenantMiddleware.ts
 *
 * Express middleware that:
 *  1. Extracts the JWT from the `Authorization: Bearer <token>` header.
 *  2. Verifies and decodes the token.
 *  3. Reads `tenantId` (and optionally `sub` as userId) from the claims.
 *  4. Wraps the rest of the request pipeline inside a TenantContext.run()
 *     so all downstream engine code can call TenantContext.requireTenantId().
 *
 * Required env vars:
 *   JWT_SECRET  — shared HMAC secret (HS256).
 *               For RSA / ECDSA, swap to jwt.verify with a public key.
 */

import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { TenantContext } from '../context/TenantContext';

interface CMMNJwtPayload extends jwt.JwtPayload {
  tenantId: string;
  sub?: string; // userId
}

const JWT_SECRET = process.env.JWT_SECRET;

export function tenantMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!JWT_SECRET) {
    res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET not set.' });
    return;
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or malformed Authorization header.' });
    return;
  }

  const token = authHeader.slice(7); // strip "Bearer "

  let payload: CMMNJwtPayload;
  try {
    payload = jwt.verify(token, JWT_SECRET) as CMMNJwtPayload;
  } catch (err) {
    const message = err instanceof jwt.TokenExpiredError
      ? 'Token has expired.'
      : 'Invalid token.';
    res.status(401).json({ error: message });
    return;
  }

  if (!payload.tenantId || typeof payload.tenantId !== 'string') {
    res.status(401).json({ error: 'Token is missing required claim: tenantId.' });
    return;
  }

  // Run the rest of the request inside a tenant-scoped async context.
  TenantContext.run(
    { tenantId: payload.tenantId, userId: payload.sub },
    () => next(),
  );
}
