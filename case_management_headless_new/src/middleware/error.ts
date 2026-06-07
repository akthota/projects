import { Request, Response, NextFunction } from 'express';

/**
 * Global error handler. Mount last in Express pipeline.
 * Translates known error shapes into structured JSON responses.
 */
export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof InvalidTransitionError) {
    res.status(422).json({ error: err.message });
    return;
  }

  if (err instanceof NotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }

  if (err instanceof ValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }

  // Prisma "record not found"
  if (isRecordNotFoundError(err)) {
    res.status(404).json({ error: 'Record not found' });
    return;
  }

  console.error('[UnhandledError]', err);
  res.status(500).json({ error: 'Internal server error' });
}

// ─── Domain error types ───────────────────────────────────────────────────────

export class InvalidTransitionError extends Error {
  constructor(from: string, event: string) {
    super(`Invalid transition: cannot apply event '${event}' from state '${from}'`);
    this.name = 'InvalidTransitionError';
  }
}

export class NotFoundError extends Error {
  constructor(resource: string, id: string) {
    super(`${resource} '${id}' not found`);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function isRecordNotFoundError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === 'P2025'
  );
}
