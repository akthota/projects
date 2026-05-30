import { TenantContext } from '../context/tenantContext';
import prisma from '../prisma';

/**
 * All repository methods automatically scope queries to the current tenant.
 */
export { prisma, TenantContext };

export function getTenantId(): string {
  return TenantContext.getTenantId();
}
