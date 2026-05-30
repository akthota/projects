/**
 * Integration tests: tenant isolation + audit log correctness.
 *
 * These tests require a running PostgreSQL instance with the DATABASE_URL env var set.
 * They run against the real database and clean up after themselves.
 *
 * Run with: jest --runInBand
 */

import supertest from 'supertest';
import app from '../src/index';
import prisma from '../src/prisma';

const CASE_DEF = {
  key: 'test-case',
  version: 1,
  jsonDefinition: {
    planItems: [
      { id: 'task_1', elementType: 'TASK' },
    ],
  },
};

async function createTenant(name: string) {
  return prisma.tenant.create({ data: { name } });
}

async function headers(tenantId: string, userId: string) {
  return { 'X-Tenant-ID': tenantId, 'X-User-ID': userId };
}

let tenantA: { id: string };
let tenantB: { id: string };

beforeAll(async () => {
  tenantA = await createTenant(`TenantA-${Date.now()}`);
  tenantB = await createTenant(`TenantB-${Date.now()}`);
});

afterAll(async () => {
  // Clean up in FK order
  await prisma.caseAuditLog.deleteMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  await prisma.planItemInstance.deleteMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  await prisma.caseInstance.deleteMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  await prisma.caseDefinition.deleteMany({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA.id, tenantB.id] } } });
  await prisma.$disconnect();
});

describe('Audit log correctness — Tenant A', () => {
  let defAId: string;
  let instanceAId: string;
  let planItemId: string;

  it('deploys case definition for Tenant A', async () => {
    const res = await supertest(app)
      .post('/api/cases/deploy')
      .set(await headers(tenantA.id, 'user-a'))
      .send(CASE_DEF)
      .expect(201);

    defAId = res.body.id;
    expect(defAId).toBeDefined();
  });

  it('deploys same case definition for Tenant B (isolation check)', async () => {
    const res = await supertest(app)
      .post('/api/cases/deploy')
      .set(await headers(tenantB.id, 'user-b'))
      .send(CASE_DEF)
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.tenantId).toBe(tenantB.id);
  });

  it('creates a case instance for Tenant A', async () => {
    const res = await supertest(app)
      .post('/api/cases/instance')
      .set(await headers(tenantA.id, 'user-a'))
      .send({ caseDefinitionId: defAId })
      .expect(201);

    instanceAId = res.body.id;
    expect(instanceAId).toBeDefined();
  });

  it('fetches the plan item id', async () => {
    const res = await supertest(app)
      .get(`/api/cases/instance/${instanceAId}`)
      .set(await headers(tenantA.id, 'user-a'))
      .expect(200);

    expect(res.body.planItems).toHaveLength(1);
    planItemId = res.body.planItems[0].id;
  });

  it('transitions task_1 to ACTIVE (start)', async () => {
    // Must enable first
    await supertest(app)
      .post(`/api/cases/tasks/${planItemId}/transition`)
      .set(await headers(tenantA.id, 'user-a'))
      .send({ action: 'enable' })
      .expect(200);

    await supertest(app)
      .post(`/api/cases/tasks/${planItemId}/transition`)
      .set(await headers(tenantA.id, 'user-a'))
      .send({ action: 'start' })
      .expect(200);
  });

  it('transitions task_1 to COMPLETED', async () => {
    await supertest(app)
      .post(`/api/cases/tasks/${planItemId}/transition`)
      .set(await headers(tenantA.id, 'user-a'))
      .send({ action: 'complete' })
      .expect(200);
  });

  it('Tenant A audit history contains exactly 4 entries (INIT, ENABLE, START, COMPLETE)', async () => {
    const res = await supertest(app)
      .get(`/api/cases/instance/${instanceAId}/history`)
      .set(await headers(tenantA.id, 'user-a'))
      .expect(200);

    expect(res.body).toHaveLength(4);
    expect(res.body[0].action).toBe('INIT');
    expect(res.body[0].triggeredBy).toBe('user-a');

    const transitions = res.body.slice(1);
    expect(transitions.every((e: any) => e.action === 'TRANSITION')).toBe(true);
    expect(transitions.every((e: any) => e.triggeredBy === 'user-a')).toBe(true);

    const states = transitions.map((e: any) => e.newState);
    expect(states).toEqual(['ENABLED', 'ACTIVE', 'COMPLETED']);
  });
});

describe('Tenant isolation — Tenant B cannot read Tenant A data', () => {
  let instanceAId: string;

  beforeAll(async () => {
    // Get Tenant A's case instance
    const instance = await prisma.caseInstance.findFirst({
      where: { tenantId: tenantA.id },
    });
    instanceAId = instance!.id;
  });

  it('returns 404 when Tenant B requests Tenant A case instance', async () => {
    await supertest(app)
      .get(`/api/cases/instance/${instanceAId}`)
      .set(await headers(tenantB.id, 'user-b'))
      .expect(404);
  });

  it('returns 404 when Tenant B requests Tenant A audit history', async () => {
    await supertest(app)
      .get(`/api/cases/instance/${instanceAId}/history`)
      .set(await headers(tenantB.id, 'user-b'))
      .expect(404);
  });
});

describe('Missing headers — 401 guard', () => {
  it('rejects requests with no tenant headers', async () => {
    await supertest(app)
      .get('/api/cases/instance/any-id')
      .expect(401);
  });
});
