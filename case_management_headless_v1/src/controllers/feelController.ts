/**
 * feelController — FEEL expression evaluation endpoint.
 *
 * POST /feel/evaluate
 *
 * Routes the supplied expression + variable context through the same
 * SentryEvaluator.evaluateCondition() path used in production sentry firing,
 * so the dev-console tester sees identical semantics to the engine — no
 * duplicate FEEL parser in the browser.
 *
 * RETURN SEMANTICS: `result` is always a boolean. `evaluateCondition` is
 * purpose-built for IfPart guards, which are evaluated as truthy/falsy
 * (numeric non-zero → true, 0 → false; null/undefined → false; etc.). The
 * endpoint is for verifying sentry conditions — not a general expression
 * calculator. If a raw-value evaluator is needed later, expose a separate
 * `SentryEvaluator.evaluateRaw()` method and add a new endpoint.
 *
 * Auth: tenant-scoped (sits behind tenantMiddleware). Any authenticated
 * tenant user can call. Prevents unauthenticated compute abuse.
 *
 * KNOWN LIMITATIONS:
 *  - No enforced timeout. The jsep AST walker is synchronous, so
 *    Promise.race+setTimeout cannot interrupt it. The allow-list rejects
 *    function calls / member access / loops at parse time, bounding worst
 *    case to expression length × constant identifier lookups. If adversarial
 *    expressions become a concern, wrap the call in a worker thread with
 *    a hard wall-clock budget. See ENDPOINT_SPEC.md §6.
 *  - No rate limiting. If abuse appears, add express-rate-limit:
 *      app.use('/feel', rateLimit({ windowMs: 60_000, max: 60 }), feelRouter(...));
 */

import { Router, Request, Response, NextFunction } from 'express';
import { FeelEvaluateSchema } from '../types/cmmn.zod';
import { ValidationException } from '../exceptions/CMMNExceptions';
import { SentryEvaluator } from '../core/SentryEvaluator';

export function feelRouter(sentryEvaluator: SentryEvaluator): Router {
  const router = Router();

  router.post('/evaluate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = FeelEvaluateSchema.safeParse(req.body);
      if (!parsed.success) throw new ValidationException(parsed.error.message);
      const { expression, context } = parsed.data;

      const startedAt = Date.now();
      // evaluateCondition throws SentryEvaluationException on parse/eval failure;
      // the global errorHandler maps it to 422 SENTRY_EVALUATION_FAILED.
      const result = sentryEvaluator.evaluateCondition(expression, context);
      const evaluationTimeMs = Date.now() - startedAt;

      res.json({
        result,
        type: typeof result,
        evaluationTimeMs,
      });
    } catch (err) { next(err); }
  });

  return router;
}
