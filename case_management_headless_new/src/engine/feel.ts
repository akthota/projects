/**
 * Minimal FEEL (Friendly Enough Expression Language) evaluator.
 *
 * Evaluates boolean FEEL expressions for Sentry ifPart conditions.
 * Supports:
 *   - Comparison:  a == b, a != b, a < b, a <= b, a > b, a >= b
 *   - Boolean:     true, false
 *   - Null check:  x != null, x == null
 *   - Logical:     expr and expr, expr or expr
 *   - Property:    dot-path access into context (e.g. "order.amount > 1000")
 *
 * For full FEEL compliance, replace evaluate() with a proper FEEL library.
 */

export interface FEELContext {
  [key: string]: unknown;
}

/**
 * Evaluates a FEEL expression string against a context object.
 * Returns true/false. Throws on parse errors.
 */
export function evaluateFEEL(expression: string, context: FEELContext): boolean {
  const trimmed = expression.trim();

  // Short-circuit literals
  if (trimmed === 'true')  return true;
  if (trimmed === 'false') return false;

  // Logical AND / OR (simple split — no parentheses nesting)
  if (/ and /i.test(trimmed)) {
    return trimmed.split(/ and /i).every((part) => evaluateFEEL(part.trim(), context));
  }
  if (/ or /i.test(trimmed)) {
    return trimmed.split(/ or /i).some((part) => evaluateFEEL(part.trim(), context));
  }

  // Comparison operators
  for (const op of ['==', '!=', '<=', '>=', '<', '>']) {
    const idx = trimmed.indexOf(op);
    if (idx !== -1) {
      const left  = trimmed.slice(0, idx).trim();
      const right = trimmed.slice(idx + op.length).trim();
      const lv = resolvePath(left, context);
      const rv = parseValue(right, context);
      return compare(lv, op, rv);
    }
  }

  // Bare boolean path reference (e.g. "order.approved")
  const val = resolvePath(trimmed, context);
  return Boolean(val);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function resolvePath(path: string, context: FEELContext): unknown {
  const parts = path.split('.');
  let current: unknown = context;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function parseValue(raw: string, context: FEELContext): unknown {
  if (raw === 'null')  return null;
  if (raw === 'true')  return true;
  if (raw === 'false') return false;
  if (/^".*"$/.test(raw)) return raw.slice(1, -1);
  if (/^'.*'$/.test(raw)) return raw.slice(1, -1);
  const num = Number(raw);
  if (!isNaN(num)) return num;
  // Treat as context path
  return resolvePath(raw, context);
}

function compare(left: unknown, op: string, right: unknown): boolean {
  switch (op) {
    case '==': return left === right || (left == null && right == null);
    case '!=': return left !== right;
    case '<':  return (left as number) < (right as number);
    case '<=': return (left as number) <= (right as number);
    case '>':  return (left as number) > (right as number);
    case '>=': return (left as number) >= (right as number);
    default:   return false;
  }
}
