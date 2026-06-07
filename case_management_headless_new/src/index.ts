import 'dotenv/config';
import express from 'express';
import { prisma } from './lib/prisma';
import { tenantMiddleware } from './middleware/tenant';
import { errorMiddleware } from './middleware/error';
import definitionsRouter from './routes/definitions';
import casesRouter from './routes/cases';
import planItemsRouter from './routes/planItems';
import caseFileRouter from './routes/caseFile';

const app = express();
const PORT = process.env.PORT ?? 3000;

app.use(express.json());

// ── Health check — no tenant required ────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', ts: new Date().toISOString() });
});

// ── Tenant + user context — applied once to all /api/* routes ────────────────
// Reads X-Tenant-ID + X-User-ID headers, validates them, and binds both into
// AsyncLocalStorage so every downstream repo() call gets them automatically.
app.use('/api', tenantMiddleware);

// ── API routes ────────────────────────────────────────────────────────────────
app.use('/api/definitions',              definitionsRouter);
app.use('/api/cases',                    casesRouter);
app.use('/api/cases/:caseId/plan-items', planItemsRouter);
app.use('/api/cases/:caseId/file',       caseFileRouter);

// ── Global error handler (must be last) ──────────────────────────────────────
app.use(errorMiddleware);

// ── Bootstrap ─────────────────────────────────────────────────────────────────
async function main() {
  await prisma.$connect();
  console.log('✔ Database connected');

  app.listen(PORT, () => {
    console.log(`✔ Server listening on http://localhost:${PORT}`);
    console.log(`  POST /api/definitions    — import CMMN 1.1 definition`);
    console.log(`  POST /api/cases          — create case instance`);
    console.log(`  POST /api/cases/:id/plan-items/:pid/event — apply lifecycle event`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
