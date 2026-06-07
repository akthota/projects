/**
 * TenantContext — AsyncLocalStorage-based request context.
 *
 * Stores the active tenantId and userId for the duration of a single
 * async request call chain. No context is ever shared across requests.
 *
 * Usage (in middleware):
 *   tenantContext.run({ tenantId, userId }, next);
 *
 * Usage (anywhere in the call chain — no prop drilling):
 *   const { tenantId, userId } = getTenantContext();
 */

import { AsyncLocalStorage } from 'async_hooks';

// ─── Shape of the stored context ─────────────────────────────────────────────

export interface TenantContextStore {
  tenantId: string;
  userId: string;
}

// ─── Singleton storage instance ───────────────────────────────────────────────

const storage = new AsyncLocalStorage<TenantContextStore>();

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Runs `fn` inside a new context bound to `store`.
 * All async work spawned inside `fn` inherits this context.
 */
export function runWithContext<T>(
  store: TenantContextStore,
  fn: () => T
): T {
  return storage.run(store, fn);
}

/**
 * Returns the active context store.
 * Throws if called outside an active context (i.e. outside a request).
 */
export function getTenantContext(): TenantContextStore {
  const store = storage.getStore();
  if (!store) {
    throw new Error(
      'TenantContext: no active context. ' +
      'Ensure tenantMiddleware ran before this call.'
    );
  }
  return store;
}

/**
 * Returns the active tenantId.
 * Shorthand for getTenantContext().tenantId.
 */
export function getTenantId(): string {
  return getTenantContext().tenantId;
}

/**
 * Returns the active userId / actor string.
 * Shorthand for getTenantContext().userId.
 */
export function getUserId(): string {
  return getTenantContext().userId;
}

/**
 * Returns the store or undefined — safe to call outside request context.
 * Useful for logging / diagnostics that shouldn't throw.
 */
export function getTenantContextSafe(): TenantContextStore | undefined {
  return storage.getStore();
}
