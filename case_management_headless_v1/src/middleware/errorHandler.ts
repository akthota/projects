/**
 * errorHandler — Global Express error handler.
 *
 * Responsibilities:
 *  1. Maps domain `CMMNException` subclasses to their HTTP status codes,
 *     returning a structured JSON body with `error`, `code`, `message`,
 *     and `context` fields.
 *  2. Maps known Prisma client error codes to the appropriate domain exceptions:
 *       P2002 → MultiplicityViolationException (unique constraint)
 *       P2025 → ResourceNotFoundException (record not found)
 *       P2034 → ConcurrentModificationException (serialization failure)
 *       P2003 → ValidationException (foreign key constraint)
 *  3. Wraps any unclassified error in UnexpectedEngineException, logs
 *     the stack trace server-side, and returns a safe 500 response
 *     (no stack traces or internal details leaked to the client).
 *
 * All responses follow the shape:
 *   { error: string, code: string, message: string, context?: Record<string, unknown> }
 *
 * Note on transaction rollback: Prisma automatically rolls back an open
 * `$transaction` callback when any error propagates out of it. The handler
 * therefore doesn't need to call rollback explicitly — it only needs to
 * catch and format the error after the rollback has already happened.
 */

import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import {
  CMMNException,
  MultiplicityViolationException,
  ResourceNotFoundException,
  ConcurrentModificationException,
  ValidationException,
  UnexpectedEngineException,
} from '../exceptions/CMMNExceptions';

// ─────────────────────────────────────────────────────────────
// Prisma error shape (minimal — avoids importing @prisma/client)
// ─────────────────────────────────────────────────────────────

interface PrismaClientKnownError {
  code: string;
  meta?: Record<string, unknown>;
  message: string;
}

function isPrismaKnownError(err: unknown): err is PrismaClientKnownError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string' &&
    (err as { code: string }).code.startsWith('P')
  );
}

// ─────────────────────────────────────────────────────────────
// Prisma → domain exception mapping
// ─────────────────────────────────────────────────────────────

function mapPrismaError(err: PrismaClientKnownError): CMMNException {
  const meta = err.meta ?? {};

  switch (err.code) {
    // Unique constraint violation — treat as multiplicity breach
    case 'P2002': {
      const target = Array.isArray(meta['target'])
        ? (meta['target'] as string[]).join(', ')
        : String(meta['target'] ?? 'unknown field');
      return new MultiplicityViolationException({
        definitionRef: String(meta['modelName'] ?? 'unknown'),
        multiplicity: 'Unspecified',
        operation: 'create/update',
        detail: `Unique constraint failed on field(s): ${target}`,
      });
    }

    // Record not found (during update/delete by ID)
    case 'P2025':
      return new ResourceNotFoundException(
        String(meta['modelName'] ?? 'Entity'),
        String(meta['cause'] ?? 'unknown'),
      );

    // Transaction serialization failure
    case 'P2034':
      return new ConcurrentModificationException(
        String(meta['modelName'] ?? 'Entity'),
        'unknown',
      );

    // Foreign key constraint failure
    case 'P2003':
      return new ValidationException(
        `Foreign key constraint failed on field '${String(meta['field_name'] ?? 'unknown')}'.`,
      );

    // Fallthrough: wrap as unexpected
    default:
      return new UnexpectedEngineException(err, { operation: `Prisma ${err.code}` });
  }
}

// ─────────────────────────────────────────────────────────────
// Response builder
// ─────────────────────────────────────────────────────────────

interface ErrorResponse {
  error: string;
  code: string;
  message: string;
  context?: Record<string, unknown>;
  requestId?: string;
}

function buildResponse(
  exception: CMMNException,
  req: Request,
  includeContext: boolean,
): ErrorResponse {
  const body: ErrorResponse = {
    error: exception.name,
    code: exception.code,
    message: exception.message,
  };

  // Include context in development or when the exception carries non-empty context
  if (includeContext && Object.keys(exception.context).length > 0) {
    body.context = exception.context;
  }

  // Echo back a request ID if the caller supplied one (useful for log correlation)
  const requestId = req.headers['x-request-id'];
  if (typeof requestId === 'string' && requestId.trim()) {
    body.requestId = requestId.trim();
  }

  return body;
}

// ─────────────────────────────────────────────────────────────
// Global error handler
// ─────────────────────────────────────────────────────────────

const isDev = process.env.NODE_ENV === 'development';

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {

  // 1. Domain exception — already classified
  if (err instanceof CMMNException) {
    if (err.httpStatus >= 500) {
      console.error(
        `[CMMNEngine] [${err.code}] ${err.message}`,
        isDev ? err.stack : '',
        isDev ? err.context : '',
      );
    }
    res.status(err.httpStatus).json(buildResponse(err, req, isDev));
    return;
  }

  // 2. Zod validation error
  if (err instanceof ZodError) {
    const ex = new ValidationException(
      err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
    res.status(400).json(buildResponse(ex, req, true));
    return;
  }

  // 3. Prisma known error — map to domain exception
  if (isPrismaKnownError(err)) {
    const mapped = mapPrismaError(err);
    if (mapped.httpStatus >= 500) {
      console.error(`[CMMNEngine] Prisma ${err.code}:`, err.message, isDev ? err.meta : '');
    }
    res.status(mapped.httpStatus).json(buildResponse(mapped, req, isDev));
    return;
  }

  // 4. Unclassified error — wrap and return 500
  const wrapped = new UnexpectedEngineException(err);
  console.error(
    `[CMMNEngine] UNEXPECTED ERROR on ${req.method} ${req.path}:`,
    err instanceof Error ? err.stack : String(err),
  );

  res.status(500).json(buildResponse(wrapped, req, isDev));
}
