/**
 * TenantContext.ts
 *
 * Provides an AsyncLocalStorage-based context store so that the tenantId
 * established by the HTTP middleware is available anywhere inside a single
 * request's execution chain without passing it as a function argument.
 *
 * Usage (in request handlers / engine code):
 *   const tenantId = TenantContext.requireTenantId();
 */

import { AsyncLocalStorage } from 'async_hooks';
import { TenantContextMissingError } from '../exceptions/CMMNExceptions';

export interface TenantStore {
  tenantId: string;
  /** Optional: resolved user identity from the JWT for audit logging. */
  userId?: string;
}

const storage = new AsyncLocalStorage<TenantStore>();

export const TenantContext = {
  /**
   * Runs `fn` inside a context bound to the supplied store.
   * Called once per request by `tenantMiddleware`.
   */
  run<T>(store: TenantStore, fn: () => T): T {
    return storage.run(store, fn);
  },

  /**
   * Returns the current TenantStore, or `undefined` if called outside a
   * request context (e.g., background jobs must inject context explicitly).
   */
  get(): TenantStore | undefined {
    return storage.getStore();
  },

  /**
   * Returns the tenantId for the current request.
   * Throws `TenantContextMissingError` if no context is active — this is
   * the engine's hard guard against unisolated queries.
   */
  requireTenantId(): string {
    const store = storage.getStore();
    if (!store) {
      throw new TenantContextMissingError();
    }
    return store.tenantId;
  },

  /**
   * Returns the authenticated userId from the current request context,
   * falling back to `'system'` when no user is present (e.g., automated
   * sentry firings or background engine steps).
   */
  currentUserId(): string {
    return storage.getStore()?.userId ?? 'system';
  },
};
