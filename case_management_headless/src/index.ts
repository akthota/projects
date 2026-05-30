import express from 'express';
import dotenv from 'dotenv';
import { tenantMiddleware } from './context/tenantMiddleware';
import caseRoutes from './routes/cases';

dotenv.config();

const app = express();
app.use(express.json());

// Allow browser requests from any origin (needed for local HTML UI)
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Tenant-ID, X-User-ID');
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});

app.use('/api/cases', tenantMiddleware, caseRoutes);

const PORT = process.env.PORT ?? 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
