import { AsyncLocalStorage } from 'async_hooks';

export interface TenantContextData {
  tenantId: string;
  userId: string;
}

const storage = new AsyncLocalStorage<TenantContextData>();

export const TenantContext = {
  run<T>(data: TenantContextData, fn: () => T): T {
    return storage.run(data, fn);
  },

  get(): TenantContextData {
    const ctx = storage.getStore();
    if (!ctx) throw new Error('No tenant context available');
    return ctx;
  },

  getTenantId(): string {
    return TenantContext.get().tenantId;
  },

  getUserId(): string {
    return TenantContext.get().userId;
  },
};
