/**
 * integration.test.ts — HTTP-layer integration tests via supertest.
 *
 * What this covers (the layer engine.test.ts can't):
 *   - tenantMiddleware extracts headers / JWT and establishes TenantContext
 *   - platformAdminMiddleware enforces the platform-admin role gate (403)
 *   - Controllers route requests, parse bodies, return correct status codes
 *   - Global errorHandler maps CMMNException subclasses to HTTP responses
 *   - Role-gated routes return 403 with FORBIDDEN code when role missing
 *
 * Each test builds a small Express app inline using the REAL controllers +
 * middleware + errorHandler, with engines/prisma mocked. This avoids:
 *   - Touching index.ts
 *   - Needing a real Postgres / Prisma generation
 *   - Coupling to startup side effects (server.listen)
 */

import express, { Express } from 'express';
import request from 'supertest';

import { tenantMiddleware } from '../middleware/tenantMiddleware';
import { platformAdminMiddleware } from '../middleware/platformAdminMiddleware';
import { errorHandler } from '../middleware/errorHandler';
import { caseInstanceRouter } from '../controllers/caseInstanceController';
import { caseDefinitionRouter } from '../controllers/caseDefinitionController';
import { planItemRouter } from '../controllers/planItemController';
import { tenantRouter } from '../controllers/tenantController';
import { userRouter } from '../controllers/userController';
import { feelRouter } from '../controllers/feelController';
import { CaseInstanceEngine } from '../core/CaseInstanceEngine';
import { PlanItemEngine } from '../core/PlanItemEngine';
import { SentryEvaluator } from '../core/SentryEvaluator';
import {
  ResourceNotFoundException,
  InvalidCaseLifecycleTransitionException,
  CaseHasActiveRequiredItemsException,
} from '../exceptions/CMMNExceptions';

// ─────────────────────────────────────────────────────────────
// Mock factories
// ─────────────────────────────────────────────────────────────

/** Minimal stand-in for the PrismaClient — only the methods the controllers touch. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makePrismaStub(): any {
  return {
    tenant: {
      findUnique: jest.fn(),
      findMany:   jest.fn().mockResolvedValue([]),
      create:     jest.fn(),
      update:     jest.fn(),
    },
    user: {
      findFirst: jest.fn(),
      findMany:  jest.fn().mockResolvedValue([]),
      create:    jest.fn(),
      update:    jest.fn(),
      count:     jest.fn().mockResolvedValue(0),
    },
    caseInstance: {
      findFirst: jest.fn(),
      findMany:  jest.fn().mockResolvedValue([]),
      create:    jest.fn(),
    },
    caseAuditLog: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    caseDefinition: { count: jest.fn().mockResolvedValue(0) },
  };
}

/** Stub CaseInstanceEngine: every public method is a jest.fn() the test asserts on. */
function makeCaseInstanceEngineStub(): jest.Mocked<CaseInstanceEngine> {
  return {
    complete:  jest.fn(),
    suspend:   jest.fn(),
    resume:    jest.fn(),
    terminate: jest.fn(),
    close:     jest.fn(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

// ─────────────────────────────────────────────────────────────
// App builders
// ─────────────────────────────────────────────────────────────

function buildCasesApp(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  prisma: any;
  engine: jest.Mocked<CaseInstanceEngine>;
}): Express {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/cases', caseInstanceRouter(opts.prisma, opts.engine));
  app.use(errorHandler);
  return app;
}

function buildTenantsApp(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  baseClient: any;
}): Express {
  const app = express();
  app.use(express.json());
  app.use('/tenants', platformAdminMiddleware, tenantRouter(opts.baseClient));
  app.use(errorHandler);
  return app;
}

function buildUsersApp(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  prisma: any;
}): Express {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/users', userRouter(opts.prisma));
  app.use(errorHandler);
  return app;
}

function buildCaseDefinitionsApp(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  prisma: any;
}): Express {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/case-definitions', caseDefinitionRouter(opts.prisma));
  app.use(errorHandler);
  return app;
}

function buildFeelApp(opts: { sentryEvaluator: SentryEvaluator }): Express {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/feel', feelRouter(opts.sentryEvaluator));
  app.use(errorHandler);
  return app;
}

function buildPlanItemsApp(opts: { engine: jest.Mocked<PlanItemEngine> }): Express {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/cases/:caseId/plan-items', planItemRouter(opts.engine));
  app.use(errorHandler);
  return app;
}

function makePlanItemEngineStub(): jest.Mocked<PlanItemEngine> {
  return {
    createPlanItem:      jest.fn(),
    transition:          jest.fn(),
    transitionBatch:     jest.fn(),
    getPlanItem:         jest.fn(),
    listPlanItems:       jest.fn(),
    getPlanItemAuditLog: jest.fn(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

// ─────────────────────────────────────────────────────────────
// 1. Case-instance lifecycle routes
// ─────────────────────────────────────────────────────────────

describe('POST /cases/:caseId/{lifecycle}', () => {
  let prisma: ReturnType<typeof makePrismaStub>;
  let engine: jest.Mocked<CaseInstanceEngine>;
  let app: Express;

  beforeEach(() => {
    prisma = makePrismaStub();
    engine = makeCaseInstanceEngineStub();
    app = buildCasesApp({ prisma, engine });
  });

  const authHeaders = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  test('401 when tenant headers absent', async () => {
    const res = await request(app).post('/cases/c1/suspend');
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ error: 'MISSING_TENANT' });
  });

  test('POST /cases/:caseId/complete → 200, engine.complete called', async () => {
    engine.complete.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'COMPLETED' } as never);
    const res = await request(app)
      .post('/cases/c1/complete')
      .set(authHeaders)
      .send({ reason: 'all done' });
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('COMPLETED');
    expect(engine.complete).toHaveBeenCalledWith('c1', 'all done');
  });

  test('POST /cases/:caseId/suspend → 200, no reason forwarded when absent', async () => {
    engine.suspend.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'SUSPENDED' } as never);
    const res = await request(app).post('/cases/c1/suspend').set(authHeaders);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('SUSPENDED');
    expect(engine.suspend).toHaveBeenCalledWith('c1', undefined);
  });

  test('POST /cases/:caseId/resume → 200', async () => {
    engine.resume.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'ACTIVE' } as never);
    const res = await request(app).post('/cases/c1/resume').set(authHeaders);
    expect(res.status).toBe(200);
    expect(engine.resume).toHaveBeenCalledWith('c1', undefined);
  });

  test('POST /cases/:caseId/terminate → 200', async () => {
    engine.terminate.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'TERMINATED' } as never);
    const res = await request(app).post('/cases/c1/terminate').set(authHeaders).send({ reason: 'ops abort' });
    expect(res.status).toBe(200);
    expect(engine.terminate).toHaveBeenCalledWith('c1', 'ops abort');
  });

  test('POST /cases/:caseId/close → 200', async () => {
    engine.close.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'CLOSED' } as never);
    const res = await request(app).post('/cases/c1/close').set(authHeaders);
    expect(res.status).toBe(200);
    expect(engine.close).toHaveBeenCalledWith('c1', undefined);
  });

  test('404 when engine throws ResourceNotFoundException', async () => {
    engine.suspend.mockRejectedValue(new ResourceNotFoundException('CaseInstance', 'missing'));
    const res = await request(app).post('/cases/missing/suspend').set(authHeaders);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
  });

  test('409 when engine throws InvalidCaseLifecycleTransitionException', async () => {
    engine.complete.mockRejectedValue(
      new InvalidCaseLifecycleTransitionException({
        caseInstanceId: 'c1', currentState: 'CLOSED', event: 'complete',
      }),
    );
    const res = await request(app).post('/cases/c1/complete').set(authHeaders);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_CASE_LIFECYCLE_TRANSITION');
  });

  test('409 when engine throws CaseHasActiveRequiredItemsException', async () => {
    // errorHandler reads NODE_ENV at module-load and only inlines `context`
    // when isDev=true. Under jest NODE_ENV='test' so context is omitted in
    // the response — covered by the exception-class unit tests in engine.test.ts.
    // Here we only verify the status + code mapping.
    engine.complete.mockRejectedValue(
      new CaseHasActiveRequiredItemsException({
        caseInstanceId: 'c1',
        openRequiredItems: [
          { id: 'p1', elementId: 'e1', state: 'ACTIVE' },
          { id: 'p2', elementId: 'e2', state: 'ENABLED' },
        ],
      }),
    );
    const res = await request(app).post('/cases/c1/complete').set(authHeaders);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CASE_HAS_ACTIVE_REQUIRED_ITEMS');
  });

  test('JWT (Bearer) is accepted in place of X-Tenant-ID header', async () => {
    engine.suspend.mockResolvedValue({ id: 'c1', tenantId: 't1', state: 'SUSPENDED' } as never);
    // base64url-encoded payload { tenantId: 't1', sub: 'u1' }
    const payload = Buffer.from(JSON.stringify({ tenantId: 't1', sub: 'u1' })).toString('base64url');
    const fakeJwt = `header.${payload}.sig`;
    const res = await request(app)
      .post('/cases/c1/suspend')
      .set('Authorization', `Bearer ${fakeJwt}`);
    expect(res.status).toBe(200);
    expect(engine.suspend).toHaveBeenCalledWith('c1', undefined);
  });
});

// ─────────────────────────────────────────────────────────────
// 2. Tenant CRUD — platform-admin gate
// ─────────────────────────────────────────────────────────────

describe('Tenants — platform-admin gate', () => {
  let baseClient: ReturnType<typeof makePrismaStub>;
  let app: Express;

  beforeEach(() => {
    baseClient = makePrismaStub();
    app = buildTenantsApp({ baseClient });
  });

  test('401 MISSING_IDENTITY when no auth headers / JWT', async () => {
    const res = await request(app).get('/tenants');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('MISSING_IDENTITY');
  });

  test('403 FORBIDDEN when caller lacks platform-admin role', async () => {
    const res = await request(app)
      .get('/tenants')
      .set('X-User-ID', 'u1')
      .set('X-Roles', 'tenant-admin,case-operator');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  test('200 list when caller has platform-admin', async () => {
    baseClient.tenant.findMany.mockResolvedValue([
      { id: 't1', slug: 'acme', name: 'Acme', active: true },
    ]);
    const res = await request(app)
      .get('/tenants')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].slug).toBe('acme');
  });

  test('201 create accepts valid payload', async () => {
    baseClient.tenant.create.mockResolvedValue({
      id: 'tnew', slug: 'newco', name: 'New Co', active: true,
    });
    const res = await request(app)
      .post('/tenants')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin')
      .send({ slug: 'newco', name: 'New Co' });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe('tnew');
    expect(baseClient.tenant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: 'newco', name: 'New Co' }),
      }),
    );
  });

  test('400 on invalid slug (uppercase rejected by Zod)', async () => {
    const res = await request(app)
      .post('/tenants')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin')
      .send({ slug: 'NotValid', name: 'X' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(baseClient.tenant.create).not.toHaveBeenCalled();
  });

  test('404 GET /tenants/:id when not found', async () => {
    baseClient.tenant.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .get('/tenants/missing')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
  });

  test('200 GET /tenants/:id includes counts', async () => {
    baseClient.tenant.findUnique.mockResolvedValue({
      id: 't1', slug: 'acme', name: 'Acme', active: true,
    });
    baseClient.user.count.mockResolvedValue(7);
    baseClient.caseDefinition.count.mockResolvedValue(3);
    // caseInstance.count isn't in our stub — add inline
    baseClient.caseInstance.count = jest.fn().mockResolvedValue(42);

    const res = await request(app)
      .get('/tenants/t1')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 't1', slug: 'acme',
      userCount: 7, definitionCount: 3, instanceCount: 42,
    });
  });

  test('POST /tenants/:id/deactivate flips active=false', async () => {
    baseClient.tenant.findUnique.mockResolvedValue({ id: 't1', slug: 'acme', active: true });
    baseClient.tenant.update.mockResolvedValue({ id: 't1', slug: 'acme', active: false });

    const res = await request(app)
      .post('/tenants/t1/deactivate')
      .set('X-User-ID', 'admin')
      .set('X-Roles', 'platform-admin');
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(false);
    expect(baseClient.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 't1' },
        data: expect.objectContaining({ active: false }),
      }),
    );
  });
});

// ─────────────────────────────────────────────────────────────
// 3. User CRUD — tenant scope + tenant-admin gate on mutations
// ─────────────────────────────────────────────────────────────

describe('Users — tenant scope + tenant-admin gate', () => {
  let prisma: ReturnType<typeof makePrismaStub>;
  let app: Express;

  beforeEach(() => {
    prisma = makePrismaStub();
    app = buildUsersApp({ prisma });
  });

  const tenantHeaders = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  test('401 when no tenant context', async () => {
    const res = await request(app).get('/users');
    expect(res.status).toBe(401);
  });

  test('GET /users → 200 (no admin role required for read)', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', tenantId: 't1', email: 'a@x.com', displayName: 'A', active: true, roles: [] },
    ]);
    const res = await request(app).get('/users').set(tenantHeaders);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  test('GET /users/me resolves from JWT sub / X-User-ID', async () => {
    prisma.user.findFirst.mockImplementation((args: { where: { externalId: string } }) =>
      Promise.resolve(args.where.externalId === 'u1'
        ? { id: 'uRecord', externalId: 'u1', email: 'a@x.com', displayName: 'A' }
        : null),
    );
    const res = await request(app).get('/users/me').set(tenantHeaders);
    expect(res.status).toBe(200);
    expect(res.body.externalId).toBe('u1');
  });

  test('POST /users → 403 FORBIDDEN without tenant-admin role', async () => {
    const res = await request(app)
      .post('/users')
      .set(tenantHeaders)
      .send({ externalId: 'auth0|new', email: 'new@x.com', displayName: 'New', roles: [] });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('POST /users → 201 with tenant-admin role', async () => {
    prisma.user.create.mockResolvedValue({
      id: 'uNew', tenantId: 't1', externalId: 'auth0|new', email: 'new@x.com',
      displayName: 'New', roles: [], active: true,
    });
    const res = await request(app)
      .post('/users')
      .set({ ...tenantHeaders, 'X-Roles': 'tenant-admin' })
      .send({ externalId: 'auth0|new', email: 'new@x.com', displayName: 'New', roles: [] });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe('uNew');
    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 't1',
          externalId: 'auth0|new',
          email: 'new@x.com',
        }),
      }),
    );
  });

  test('POST /users → 400 on invalid email payload', async () => {
    const res = await request(app)
      .post('/users')
      .set({ ...tenantHeaders, 'X-Roles': 'tenant-admin' })
      .send({ externalId: 'auth0|x', email: 'not-an-email', displayName: 'X' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  test('PATCH /users/:id → 403 without tenant-admin', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1', tenantId: 't1' });
    const res = await request(app)
      .patch('/users/u1')
      .set(tenantHeaders)
      .send({ displayName: 'Renamed' });
    expect(res.status).toBe(403);
  });

  test('PATCH /users/:id → 200 with tenant-admin', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1', tenantId: 't1' });
    prisma.user.update.mockResolvedValue({ id: 'u1', displayName: 'Renamed' });
    const res = await request(app)
      .patch('/users/u1')
      .set({ ...tenantHeaders, 'X-Roles': 'tenant-admin' })
      .send({ displayName: 'Renamed' });
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe('Renamed');
  });

  test('POST /users/:id/deactivate → 403 without tenant-admin', async () => {
    const res = await request(app)
      .post('/users/u1/deactivate')
      .set(tenantHeaders);
    expect(res.status).toBe(403);
  });

  test('POST /users/:id/deactivate → 200 with tenant-admin sets active=false', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1', tenantId: 't1', active: true });
    prisma.user.update.mockResolvedValue({ id: 'u1', tenantId: 't1', active: false });
    const res = await request(app)
      .post('/users/u1/deactivate')
      .set({ ...tenantHeaders, 'X-Roles': 'tenant-admin' });
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(false);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1' },
        data: expect.objectContaining({ active: false }),
      }),
    );
  });

  test('multi-tenant isolation — Tenant_B 404 on Tenant_A user', async () => {
    prisma.user.findFirst.mockImplementation((args: { where: { tenantId: string } }) =>
      Promise.resolve(args.where.tenantId === 't_A'
        ? { id: 'u1', tenantId: 't_A' }
        : null),
    );
    const res = await request(app)
      .get('/users/u1')
      .set({ 'X-Tenant-ID': 't_B', 'X-User-ID': 'attacker' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
  });
});

// ─────────────────────────────────────────────────────────────
// 4. CaseDefinition — versioning + deprecate
// ─────────────────────────────────────────────────────────────

describe('CaseDefinitions — versioning + deprecate', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let app: Express;

  beforeEach(() => {
    prisma = {
      caseDefinition: {
        findFirst: jest.fn(),
        findMany:  jest.fn().mockResolvedValue([]),
        create:    jest.fn(),
        update:    jest.fn(),
      },
      caseInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        count:    jest.fn().mockResolvedValue(0),
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(prisma)),
    };
    app = buildCaseDefinitionsApp({ prisma });
  });

  const headers = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  // POST — v1 creation (no versionOf) when name is new
  test('POST creates v1 when name is brand-new', async () => {
    prisma.caseDefinition.findMany.mockResolvedValue([]); // no existing rows
    prisma.caseDefinition.create.mockResolvedValue({
      id: 'd1', tenantId: 't1', name: 'X', version: 1, versionOf: null,
    });

    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'X',
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'd1', version: 1, versionOf: null });
    expect(prisma.caseDefinition.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'X', version: 1, versionOf: null,
        }),
      }),
    );
  });

  // POST — name collision without versionOf is rejected
  test('POST 409 DEFINITION_NAME_EXISTS when name collides and no versionOf', async () => {
    prisma.caseDefinition.findMany.mockResolvedValue([
      { id: 'd1', version: 1 },
      { id: 'd2', version: 2 },
    ]);
    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'X',
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
      });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DEFINITION_NAME_EXISTS');
    expect(prisma.caseDefinition.create).not.toHaveBeenCalled();
  });

  // POST — fork with versionOf increments version, sets lineage root
  test('POST with versionOf forks to next version and pins to lineage root', async () => {
    // Parent supplied is v2; its versionOf points to root d1
    prisma.caseDefinition.findFirst.mockResolvedValue({
      id: 'd2', tenantId: 't1', name: 'X', version: 2, versionOf: 'd1',
    });
    // Latest within lineage is v2
    prisma.caseDefinition.findFirst
      .mockResolvedValueOnce({ id: 'd2', tenantId: 't1', name: 'X', version: 2, versionOf: 'd1' })
      .mockResolvedValueOnce({ version: 2, name: 'X' });
    prisma.caseDefinition.create.mockResolvedValue({
      id: 'd3', tenantId: 't1', name: 'X', version: 3, versionOf: 'd1',
    });

    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'X',
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
        versionOf: 'd2',
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'd3', version: 3, versionOf: 'd1' });
    expect(prisma.caseDefinition.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          version: 3, versionOf: 'd1', name: 'X',
        }),
      }),
    );
  });

  // POST — fork with versionOf pointing to root itself
  test('POST versionOf pointing at root (v1) treats root as the lineage', async () => {
    // versionOf points at root d1 (versionOf=null itself)
    prisma.caseDefinition.findFirst
      .mockResolvedValueOnce({ id: 'd1', tenantId: 't1', name: 'X', version: 1, versionOf: null })
      .mockResolvedValueOnce({ version: 1, name: 'X' });
    prisma.caseDefinition.create.mockResolvedValue({
      id: 'd2', tenantId: 't1', name: 'X', version: 2, versionOf: 'd1',
    });

    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'X',
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
        versionOf: 'd1',
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'd2', version: 2, versionOf: 'd1' });
  });

  // POST — fork name mismatch is rejected
  test('POST versionOf with mismatched name is rejected 400', async () => {
    prisma.caseDefinition.findFirst
      .mockResolvedValueOnce({ id: 'd1', tenantId: 't1', name: 'X', version: 1, versionOf: null })
      .mockResolvedValueOnce({ version: 1, name: 'X' });
    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'Y', // mismatch
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
        versionOf: 'd1',
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  // POST — versionOf not found
  test('POST versionOf with missing parent → 404', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post('/case-definitions')
      .set(headers)
      .send({
        name: 'X',
        targetNamespace: 'https://example.com/cmmn',
        jsonDefinition: {},
        versionOf: 'missing',
      });
    expect(res.status).toBe(404);
  });

  // GET /:name/versions
  test('GET /:name/versions returns ordered list with instance counts', async () => {
    prisma.caseDefinition.findMany.mockResolvedValue([
      { id: 'd2', name: 'X', version: 2, deprecated: false, createdAt: new Date() },
      { id: 'd1', name: 'X', version: 1, deprecated: true,  createdAt: new Date() },
    ]);
    prisma.caseInstance.count
      .mockResolvedValueOnce(5)   // d2
      .mockResolvedValueOnce(12); // d1

    const res = await request(app)
      .get('/case-definitions/X/versions')
      .set(headers);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('X');
    expect(res.body.versions).toHaveLength(2);
    expect(res.body.versions[0]).toMatchObject({ id: 'd2', version: 2, instanceCount: 5 });
    expect(res.body.versions[1]).toMatchObject({ id: 'd1', version: 1, deprecated: true, instanceCount: 12 });
  });

  test('GET /:name/versions returns 404 when no rows in lineage', async () => {
    prisma.caseDefinition.findMany.mockResolvedValue([]);
    const res = await request(app)
      .get('/case-definitions/nope/versions')
      .set(headers);
    expect(res.status).toBe(404);
  });

  // GET /:id/instances
  test('GET /:id/instances returns CaseInstance rows pinned to id', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue({ id: 'd1' });
    prisma.caseInstance.findMany.mockResolvedValue([
      { id: 'c1', caseDefinitionId: 'd1', state: 'ACTIVE' },
      { id: 'c2', caseDefinitionId: 'd1', state: 'COMPLETED' },
    ]);
    const res = await request(app)
      .get('/case-definitions/d1/instances')
      .set(headers);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(prisma.caseInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ caseDefinitionId: 'd1' }),
      }),
    );
  });

  test('GET /:id/instances returns 404 when definition missing', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .get('/case-definitions/missing/instances')
      .set(headers);
    expect(res.status).toBe(404);
  });

  // POST /:id/deprecate
  test('POST /:id/deprecate succeeds when no active instances', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue({ id: 'd1', deprecated: false });
    prisma.caseInstance.count.mockResolvedValue(0);
    prisma.caseDefinition.update.mockResolvedValue({ id: 'd1', deprecated: true });

    const res = await request(app)
      .post('/case-definitions/d1/deprecate')
      .set(headers)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.deprecated).toBe(true);
  });

  test('POST /:id/deprecate 409 when active instances exist and force not set', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue({ id: 'd1', deprecated: false });
    prisma.caseInstance.count.mockResolvedValue(3);

    const res = await request(app)
      .post('/case-definitions/d1/deprecate')
      .set(headers)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DEFINITION_HAS_ACTIVE_INSTANCES');
    expect(prisma.caseDefinition.update).not.toHaveBeenCalled();
  });

  test('POST /:id/deprecate with force=true succeeds despite active instances', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue({ id: 'd1', deprecated: false });
    prisma.caseInstance.count.mockResolvedValue(3);
    prisma.caseDefinition.update.mockResolvedValue({ id: 'd1', deprecated: true });

    const res = await request(app)
      .post('/case-definitions/d1/deprecate')
      .set(headers)
      .send({ force: true });
    expect(res.status).toBe(200);
    expect(res.body.deprecated).toBe(true);
    // count should NOT have been called when force is set
    expect(prisma.caseInstance.count).not.toHaveBeenCalled();
  });

  test('POST /:id/deprecate 404 when definition missing', async () => {
    prisma.caseDefinition.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post('/case-definitions/missing/deprecate')
      .set(headers);
    expect(res.status).toBe(404);
  });
});

// ─────────────────────────────────────────────────────────────
// 5. POST /cases rejects deprecated definitions
// ─────────────────────────────────────────────────────────────

describe('POST /cases — deprecated definition gate', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let engine: jest.Mocked<CaseInstanceEngine>;
  let app: Express;

  beforeEach(() => {
    prisma = makePrismaStub();
    // POST /cases needs caseDefinition.findFirst + caseInstance.create
    prisma.caseInstance.create = jest.fn();
    engine = makeCaseInstanceEngineStub();
    app = buildCasesApp({ prisma, engine });
  });

  const headers = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  test('rejects with 409 DEFINITION_DEPRECATED when target is deprecated', async () => {
    // Need a caseDefinition.findFirst on the stub
    prisma.caseDefinition.findFirst = jest.fn().mockResolvedValue({
      id: 'd1', tenantId: 't1', name: 'X', version: 2, deprecated: true,
    });
    const res = await request(app)
      .post('/cases')
      .set(headers)
      .send({ caseDefinitionId: 'd1' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DEFINITION_DEPRECATED');
    expect(prisma.caseInstance.create).not.toHaveBeenCalled();
  });

  test('succeeds when target definition is not deprecated', async () => {
    prisma.caseDefinition.findFirst = jest.fn().mockResolvedValue({
      id: 'd1', tenantId: 't1', name: 'X', version: 1, deprecated: false,
    });
    prisma.caseInstance.create.mockResolvedValue({
      id: 'c1', tenantId: 't1', caseDefinitionId: 'd1', state: 'ACTIVE',
    });
    const res = await request(app)
      .post('/cases')
      .set(headers)
      .send({ caseDefinitionId: 'd1' });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('ACTIVE');
  });
});

// ─────────────────────────────────────────────────────────────
// 6. POST /feel/evaluate
// ─────────────────────────────────────────────────────────────

describe('POST /feel/evaluate', () => {
  let sentryEvaluator: SentryEvaluator;
  let app: Express;

  beforeEach(() => {
    // Real SentryEvaluator — its evaluateCondition is pure (no DB). The stub
    // prisma passed in is only used by its other methods, not by evaluateCondition.
    sentryEvaluator = new SentryEvaluator(makePrismaStub());
    app = buildFeelApp({ sentryEvaluator });
  });

  const headers = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  test('happy path — boolean result', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: 'amount > 100', context: { amount: 250 } });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe(true);
    expect(res.body.type).toBe('boolean');
    expect(typeof res.body.evaluationTimeMs).toBe('number');
  });

  test('numeric expression is coerced to boolean (mirrors sentry IfPart semantics)', async () => {
    // evaluateCondition is purpose-built for IfPart guards, which are always
    // evaluated as truthy/falsy. So "2 + 3 * 4" → 14 → true. This matches the
    // documented behavior in engine.test.ts (numeric non-zero is truthy).
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: '2 + 3 * 4', context: {} });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe(true);
    expect(res.body.type).toBe('boolean');
  });

  test('numeric zero is coerced to false', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: '0', context: {} });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe(false);
    expect(res.body.type).toBe('boolean');
  });

  test('context defaults to {} when omitted', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: '1 == 1' });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe(true);
  });

  test('400 VALIDATION_ERROR on missing expression', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ context: { a: 1 } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  test('422 SENTRY_EVALUATION_FAILED on parse error', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: '???invalid???' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SENTRY_EVALUATION_FAILED');
  });

  test('422 SENTRY_EVALUATION_FAILED on disallowed node (CallExpression)', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .set(headers)
      .send({ expression: 'toString()' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SENTRY_EVALUATION_FAILED');
  });

  test('401 when no tenant context', async () => {
    const res = await request(app)
      .post('/feel/evaluate')
      .send({ expression: '1 == 1' });
    expect(res.status).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────
// 7. POST /cases/:caseId/plan-items/transition-batch
// ─────────────────────────────────────────────────────────────

describe('POST /cases/:caseId/plan-items/transition-batch', () => {
  let engine: jest.Mocked<PlanItemEngine>;
  let app: Express;

  beforeEach(() => {
    engine = makePlanItemEngineStub();
    app = buildPlanItemsApp({ engine });
  });

  const headers = { 'X-Tenant-ID': 't1', 'X-User-ID': 'u1' };

  test('happy path — forwards to engine.transitionBatch and returns its result', async () => {
    engine.transitionBatch.mockResolvedValue({
      results: [
        { planItemId: 'pA', status: 'ok', event: 'complete', oldState: 'ACTIVE', newState: 'COMPLETED', idempotent: false },
        { planItemId: 'pB', status: 'ok', event: 'start',    oldState: 'AVAILABLE', newState: 'ACTIVE', idempotent: false },
      ],
      summary: { requested: 2, applied: 2, idempotent: 0 },
    } as never);

    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({
        transitions: [
          { planItemId: 'pA', event: 'complete' },
          { planItemId: 'pB', event: 'start' },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ requested: 2, applied: 2, idempotent: 0 });
    expect(res.body.results).toHaveLength(2);
    expect(engine.transitionBatch).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        transitions: [
          { planItemId: 'pA', event: 'complete' },
          { planItemId: 'pB', event: 'start' },
        ],
      }),
    );
  });

  test('forwards per-item payload', async () => {
    engine.transitionBatch.mockResolvedValue({
      results: [{ planItemId: 'pA', status: 'ok', event: 'complete', oldState: 'ACTIVE', newState: 'COMPLETED', idempotent: false }],
      summary: { requested: 1, applied: 1, idempotent: 0 },
    } as never);

    await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({
        transitions: [{ planItemId: 'pA', event: 'complete', payload: { reviewerId: 'u9' } }],
      });

    expect(engine.transitionBatch).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        transitions: [
          expect.objectContaining({ payload: { reviewerId: 'u9' } }),
        ],
      }),
    );
  });

  test('401 without tenant headers', async () => {
    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .send({ transitions: [{ planItemId: 'pA', event: 'complete' }] });
    expect(res.status).toBe(401);
  });

  test('400 VALIDATION_ERROR on empty transitions array', async () => {
    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({ transitions: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(engine.transitionBatch).not.toHaveBeenCalled();
  });

  test('400 VALIDATION_ERROR when batch exceeds 100 items', async () => {
    const oversized = Array.from({ length: 101 }, (_, i) => ({
      planItemId: `p${i}`, event: 'complete' as const,
    }));
    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({ transitions: oversized });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(engine.transitionBatch).not.toHaveBeenCalled();
  });

  test('400 VALIDATION_ERROR on unknown event name', async () => {
    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({ transitions: [{ planItemId: 'pA', event: 'NOT_A_REAL_EVENT' }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  test('404 propagated when engine throws ResourceNotFoundException', async () => {
    engine.transitionBatch.mockRejectedValue(new ResourceNotFoundException('CaseInstance', 'missing'));
    const res = await request(app)
      .post('/cases/missing/plan-items/transition-batch')
      .set(headers)
      .send({ transitions: [{ planItemId: 'pA', event: 'complete' }] });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
  });

  test('100-item batch (exactly at cap) is accepted', async () => {
    engine.transitionBatch.mockResolvedValue({
      results: [], summary: { requested: 100, applied: 100, idempotent: 0 },
    } as never);
    const atCap = Array.from({ length: 100 }, (_, i) => ({
      planItemId: `p${i}`, event: 'complete' as const,
    }));
    const res = await request(app)
      .post('/cases/c1/plan-items/transition-batch')
      .set(headers)
      .send({ transitions: atCap });
    expect(res.status).toBe(200);
    expect(engine.transitionBatch).toHaveBeenCalledTimes(1);
  });
});
