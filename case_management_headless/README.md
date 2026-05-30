# Case Management Headless

Headless multi-tenant JSON-driven CMMN 1.1 case management system.

## Setup

```bash
npm install
npx prisma migrate dev --name init
npm run build
npm start
```

## Environment

Copy `.env` and set your PostgreSQL URL:
```
DATABASE_URL="postgresql://user:password@localhost:5432/case_management"
PORT=3000
```

## API

All endpoints require headers:
- `X-Tenant-ID: <tenant-uuid>`
- `X-User-ID: <user-string>`

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/cases/deploy` | Deploy a case definition |
| POST | `/api/cases/instance` | Start a new case instance |
| GET | `/api/cases/instance/:id` | Get case + plan items |
| POST | `/api/cases/tasks/:planItemId/transition` | Transition a task (`enable`, `start`, `complete`, `terminate`) |
| GET | `/api/cases/instance/:id/history` | Get audit log for a case |

## Running Tests

Requires a live PostgreSQL database. Tests clean up after themselves.

```bash
npm test
```
