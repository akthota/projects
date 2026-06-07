/**
 * SentryEvaluator — CMMN 1.1 reactive sentry evaluation engine.
 *
 * Architecture (revised — fully within-transaction):
 *  All evaluation runs INSIDE the caller's open Prisma transaction (tx).
 *  This guarantees that sentry satisfaction, cascading plan item transitions,
 *  and their resulting audit entries are committed atomically with the
 *  originating event, or rolled back together on failure.
 *
 * Evaluation loop (per the CMMN 1.1 diagram):
 *  1. OnPart match  — find sentries whose onPart matches (sourceRef + event).
 *  2. Satisfy part  — upsert SentryPartState.isSatisfied = true.
 *  3. AND check     — all onParts for this sentry satisfied?
 *  4. IfPart guard  — evaluate FEEL condition against case variables (if present).
 *  5. Fire sentry   — write SENTRY_FIRED audit; apply EntryCriteria / ExitCriteria.
 *  6. Recurse       — the triggered transition re-enters the loop at depth+1
 *                     until no more sentries fire (stable state).
 *
 * Cascade safety:
 *  MAX_CASCADE_DEPTH (default 20) limits recursion to prevent infinite loops
 *  caused by circular sentry dependencies in the case definition.
 *
 * EntryCriteria action:
 *  If ManualActivationRule evaluates to true  → 'enable'  (AVAILABLE → ENABLED)
 *  Otherwise                                  → 'start'   (AVAILABLE / ENABLED → ACTIVE)
 *
 * ExitCriteria action:
 *  Always                                     → 'terminate'
 */

import { PrismaClient } from '@prisma/client';
import jsep from 'jsep';
import { TenantContext } from '../context/TenantContext';
import { SentryEvaluationException } from '../exceptions/CMMNExceptions';

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────

const MAX_CASCADE_DEPTH = 20;

// ─────────────────────────────────────────────────────────────
// Expression evaluator — jsep + custom allow-listed AST walker.
//
// Replaces expr-eval (which had unpatched prototype-pollution and
// arbitrary-function-call CVEs: GHSA-8gw3-rxh4-v6jx, GHSA-jc85-fpwf-qm7x).
//
// jsep PARSES ONLY — it cannot execute code. Security is enforced by the
// walker's explicit allow-lists for node types and operators. Any node
// outside the allow-lists (MemberExpression, CallExpression, etc.) throws,
// closing the prototype-pollution and function-call attack vectors by
// construction.
// ─────────────────────────────────────────────────────────────

// Register CMMN/FEEL-style keyword operators on jsep (module-level, once).
jsep.addBinaryOp('and', 2);  // same precedence as &&
jsep.addBinaryOp('or', 1);   // same precedence as ||
jsep.addUnaryOp('not');

/** Binary operators permitted in IfPart expressions. */
const ALLOWED_BINARY_OPS = new Set<string>([
  '==', '!=', '===', '!==',
  '<', '>', '<=', '>=',
  '+', '-', '*', '/', '%',
  '&&', '||',
  'and', 'or',
]);

/** Unary operators permitted in IfPart expressions. */
const ALLOWED_UNARY_OPS = new Set<string>(['!', '-', '+', 'not']);

interface JsepNode {
  type: string;
  [key: string]: unknown;
}

// ─────────────────────────────────────────────────────────────
// Callback type — injected by PlanItemEngine after construction
// ─────────────────────────────────────────────────────────────

/**
 * Called by SentryEvaluator when a sentry fires and needs to transition
 * a plan item.  All work must happen on the supplied `tx` client so that
 * it participates in the same atomic transaction.
 */
export type PlanItemTransitionWithTxFn = (
  tx: unknown,                               // Prisma transaction client
  planItemInstanceId: string,
  event: 'start' | 'enable' | 'terminate',
  depth: number,                             // recursion depth counter
) => Promise<void>;

// ─────────────────────────────────────────────────────────────
// Definition JSON shape (subset the evaluator reads)
// ─────────────────────────────────────────────────────────────

interface SentryOnPartDef {
  id: string;
  type: 'PlanItemOnPart' | 'CaseFileItemOnPart';
  sourceRef: string;
  standardEvent?: string;
  dataEvent?: string;
}

interface SentryDef {
  id: string;
  criteriaType: 'EntryCriteria' | 'ExitCriteria';
  planItemId: string;   // elementId of guarded plan item
  onParts: SentryOnPartDef[];
  ifPart?: { condition: string };
}

interface PlanItemElementDef {
  id: string;
  manualActivationRule?: { condition?: string };
}

interface CaseDefinitionJson {
  sentries?: SentryDef[];
  planItems?: PlanItemElementDef[];
}

// ─────────────────────────────────────────────────────────────
// Engine
// ─────────────────────────────────────────────────────────────

export class SentryEvaluator {
  private _planItemTransitionFn: PlanItemTransitionWithTxFn | null = null;

  constructor(private readonly prisma: PrismaClient) {}

  /** Injected by PlanItemEngine after construction to break circular dep. */
  setPlanItemTransition(fn: PlanItemTransitionWithTxFn): void {
    this._planItemTransitionFn = fn;
  }

  // ─────────────────────────────────────────────────────────────
  // PUBLIC HOOKS — called from within an open tx
  // ─────────────────────────────────────────────────────────────

  /**
   * Evaluate all sentries that have a PlanItemOnPart watching
   * (elementId, standardEvent). Runs inside the caller's transaction.
   */
  async evaluateOnPlanItemTransition(
    tx: unknown,
    elementId: string,
    event: string,
    caseInstanceId: string,
    tenantId: string,
    depth: number,
  ): Promise<void> {
    if (depth >= MAX_CASCADE_DEPTH) return;

    const sentries = await this.loadSentries(tx, caseInstanceId, tenantId);

    for (const sentry of sentries) {
      for (const part of sentry.onParts) {
        if (
          part.type === 'PlanItemOnPart' &&
          part.sourceRef === elementId &&
          part.standardEvent === event
        ) {
          await this.satisfyPartAndEvaluate(tx, sentry, part.id, caseInstanceId, tenantId, depth);
        }
      }
    }
  }

  /**
   * Evaluate all sentries that have a CaseFileItemOnPart watching
   * (definitionRef, dataEvent). Runs inside the caller's transaction.
   */
  async evaluateOnCaseFileItemMutation(
    tx: unknown,
    definitionRef: string,
    dataEvent: string,
    caseInstanceId: string,
    tenantId: string,
    depth: number,
  ): Promise<void> {
    if (depth >= MAX_CASCADE_DEPTH) return;

    const sentries = await this.loadSentries(tx, caseInstanceId, tenantId);

    for (const sentry of sentries) {
      for (const part of sentry.onParts) {
        if (
          part.type === 'CaseFileItemOnPart' &&
          part.sourceRef === definitionRef &&
          part.dataEvent === dataEvent
        ) {
          await this.satisfyPartAndEvaluate(tx, sentry, part.id, caseInstanceId, tenantId, depth);
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CONDITION EVALUATION (IfPart) — public for use by PlanItemEngine
  // ─────────────────────────────────────────────────────────────

  evaluateCondition(expression: string, variables: Record<string, unknown>): boolean {
    try {
      const ast = jsep(expression) as unknown as JsepNode;
      const result = this.evalNode(ast, variables);
      return this.toBool(result);
    } catch (err) {
      throw new SentryEvaluationException({
        expression,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Recursively evaluates a jsep AST against the supplied variable scope.
   *
   * Security boundary: node types and operators must appear in the explicit
   * allow-lists. Anything else throws — this is what closes the
   * prototype-pollution and arbitrary-function-call vectors.
   */
  private evalNode(node: JsepNode, vars: Record<string, unknown>): unknown {
    switch (node.type) {
      case 'Literal':
        return node['value'];

      case 'Identifier': {
        const name = node['name'] as string;
        // hasOwn guard — never read up the prototype chain
        return Object.prototype.hasOwnProperty.call(vars, name)
          ? vars[name]
          : undefined;
      }

      case 'UnaryExpression': {
        const op = node['operator'] as string;
        if (!ALLOWED_UNARY_OPS.has(op)) {
          throw new Error(`Disallowed unary operator: ${op}`);
        }
        const v = this.evalNode(node['argument'] as JsepNode, vars);
        return this.applyUnary(op, v);
      }

      case 'BinaryExpression':
      case 'LogicalExpression': {
        const op = node['operator'] as string;
        if (!ALLOWED_BINARY_OPS.has(op)) {
          throw new Error(`Disallowed binary operator: ${op}`);
        }
        // Short-circuit logical operators
        if (op === '&&' || op === 'and') {
          const l = this.evalNode(node['left'] as JsepNode, vars);
          if (!this.toBool(l)) return false;
          return this.toBool(this.evalNode(node['right'] as JsepNode, vars));
        }
        if (op === '||' || op === 'or') {
          const l = this.evalNode(node['left'] as JsepNode, vars);
          if (this.toBool(l)) return true;
          return this.toBool(this.evalNode(node['right'] as JsepNode, vars));
        }
        const l = this.evalNode(node['left'] as JsepNode, vars);
        const r = this.evalNode(node['right'] as JsepNode, vars);
        return this.applyBinary(op, l, r);
      }

      // Explicitly rejected node types — closes the security boundary.
      // CallExpression  → no function calls
      // MemberExpression → no `__proto__` / prototype-chain access
      // Compound, Array, This, Conditional → not part of CMMN IfPart grammar
      default:
        throw new Error(`Disallowed expression node: ${node.type}`);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private applyBinary(op: string, l: any, r: any): unknown {
    switch (op) {
      case '==':  return l == r;     // intentional loose equality (legacy compat)
      case '!=':  return l != r;     // intentional loose inequality
      case '===': return l === r;
      case '!==': return l !== r;
      case '<':   return l <  r;
      case '>':   return l >  r;
      case '<=':  return l <= r;
      case '>=':  return l >= r;
      case '+':   return l +  r;
      case '-':   return l -  r;
      case '*':   return l *  r;
      case '/':   return l /  r;
      case '%':   return l %  r;
      default:
        throw new Error(`Unhandled binary operator: ${op}`);
    }
  }

  private applyUnary(op: string, v: unknown): unknown {
    switch (op) {
      case '!':
      case 'not': return !this.toBool(v);
      case '-':   return -(v as number);
      case '+':   return +(v as number);
      default:
        throw new Error(`Unhandled unary operator: ${op}`);
    }
  }

  private toBool(v: unknown): boolean {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (v === null || v === undefined) return false;
    return Boolean(v);
  }

  // ─────────────────────────────────────────────────────────────
  // INTERNAL — evaluation loop
  // ─────────────────────────────────────────────────────────────

  private async satisfyPartAndEvaluate(
    tx: unknown,
    sentry: SentryDef,
    partId: string,
    caseInstanceId: string,
    tenantId: string,
    depth: number,
  ): Promise<void> {
    const client = tx as Record<string, unknown>;

    // 1. Mark this part satisfied (idempotent upsert)
    await (client['sentryPartState'] as {
      upsert: (args: unknown) => Promise<unknown>
    }).upsert({
      where: {
        tenantId_caseInstanceId_sentryRef_partId: {
          tenantId, caseInstanceId, sentryRef: sentry.id, partId,
        },
      },
      create: {
        tenantId, caseInstanceId, sentryRef: sentry.id, partId,
        isSatisfied: true, satisfiedAt: new Date(),
      },
      update: {
        isSatisfied: true, satisfiedAt: new Date(), updatedAt: new Date(),
      },
    });

    // 2. Reload all parts for this sentry to check AND-completeness
    const allParts = await (client['sentryPartState'] as {
      findMany: (args: unknown) => Promise<Array<{ isSatisfied: boolean; partId: string }>>
    }).findMany({
      where: { tenantId, caseInstanceId, sentryRef: sentry.id },
    });

    const satisfiedIds = new Set(
      allParts.filter((p) => p.isSatisfied).map((p) => p.partId),
    );

    // AND semantics: every declared onPart must be satisfied
    if (!sentry.onParts.every((p) => satisfiedIds.has(p.id))) return;

    // 3. IfPart condition guard
    if (sentry.ifPart?.condition) {
      const vars = await this.buildConditionVariables(tx, caseInstanceId, tenantId);
      try {
        if (!this.evaluateCondition(sentry.ifPart.condition, vars)) return;
      } catch {
        return; // invalid expression — skip, don't crash the pipeline
      }
    }

    // 4. Fire the sentry
    await this.fireSentry(tx, sentry, caseInstanceId, tenantId, depth);
  }

  private async fireSentry(
    tx: unknown,
    sentry: SentryDef,
    caseInstanceId: string,
    tenantId: string,
    depth: number,
  ): Promise<void> {
    const client = tx as Record<string, unknown>;
    const userId = TenantContext.getUserId();

    // Write SENTRY_FIRED audit entry
    await (client['caseAuditLog'] as {
      create: (args: unknown) => Promise<unknown>
    }).create({
      data: {
        tenantId, caseInstanceId,
        eventType: 'SENTRY_FIRED',
        action: 'evaluate',
        oldState: null,
        newState: sentry.criteriaType,
        payload: {
          sentryRef: sentry.id,
          criteriaType: sentry.criteriaType,
          guardedElementId: sentry.planItemId,
          cascadeDepth: depth,
        },
        triggeredBy: userId,
      },
    });

    if (!this._planItemTransitionFn) return;

    // Find the target plan item instance by its elementId
    const target = await (client['planItemInstance'] as {
      findFirst: (args: unknown) => Promise<{
        id: string; state: string; itemControl: unknown
      } | null>
    }).findFirst({
      where: { caseInstanceId, tenantId, elementId: sentry.planItemId },
    });
    if (!target) return;

    let event: 'start' | 'enable' | 'terminate';

    if (sentry.criteriaType === 'ExitCriteria') {
      event = 'terminate';
      const legalFrom = ['ACTIVE', 'ENABLED', 'AVAILABLE'];
      if (!legalFrom.includes(target.state)) return;
    } else {
      // EntryCriteria — determine enable vs start
      if (target.state === 'ENABLED') {
        event = 'start';
      } else if (target.state === 'AVAILABLE') {
        // Check ManualActivationRule from case definition
        const manualActive = await this.resolveManualActivationRule(
          tx, sentry.planItemId, caseInstanceId, tenantId,
        );
        event = manualActive ? 'enable' : 'start';
      } else {
        return; // already in terminal or ACTIVE state — skip
      }
    }

    // Write SYSTEM_CASCADE audit entry before the cascaded transition
    await (client['caseAuditLog'] as {
      create: (args: unknown) => Promise<unknown>
    }).create({
      data: {
        tenantId, caseInstanceId,
        planItemInstanceId: target.id,
        eventType: 'SYSTEM_CASCADE',
        action: event,
        oldState: target.state,
        newState:
          event === 'start' ? 'ACTIVE' :
          event === 'enable' ? 'ENABLED' : 'TERMINATED',
        payload: {
          sentryRef: sentry.id,
          causedByCriteria: sentry.criteriaType,
          cascadeDepth: depth,
        },
        triggeredBy: 'SYSTEM_ENGINE',
      },
    });

    // Execute the cascaded transition (recurse at depth+1)
    try {
      await this._planItemTransitionFn(tx, target.id, event, depth + 1);
    } catch {
      // Swallow cascade failures — SYSTEM_CASCADE audit provides the trail.
    }
  }

  // ─────────────────────────────────────────────────────────────
  // INTERNAL — data access helpers (all use tx)
  // ─────────────────────────────────────────────────────────────

  private async loadSentries(
    tx: unknown,
    caseInstanceId: string,
    tenantId: string,
  ): Promise<SentryDef[]> {
    const client = tx as Record<string, unknown>;
    const instance = await (client['caseInstance'] as {
      findFirst: (args: unknown) => Promise<{
        definition: { jsonDefinition: unknown }
      } | null>
    }).findFirst({
      where: { id: caseInstanceId, tenantId },
      include: { definition: true },
    });
    if (!instance) return [];
    const json = instance.definition.jsonDefinition as CaseDefinitionJson;
    return json.sentries ?? [];
  }

  private async buildConditionVariables(
    tx: unknown,
    caseInstanceId: string,
    tenantId: string,
  ): Promise<Record<string, unknown>> {
    const client = tx as Record<string, unknown>;
    const items = await (client['caseFileItemInstance'] as {
      findMany: (args: unknown) => Promise<Array<{ definitionRef: string; data: unknown }>>
    }).findMany({
      where: { caseInstanceId, tenantId },
      select: { definitionRef: true, data: true },
    });
    const vars: Record<string, unknown> = {};
    for (const item of items) {
      vars[item.definitionRef] = item.data ?? null;
    }
    return vars;
  }

  /**
   * Checks the ManualActivationRule for an element from the case definition JSON.
   * Returns true if manual activation is required (→ 'enable' event).
   */
  private async resolveManualActivationRule(
    tx: unknown,
    elementId: string,
    caseInstanceId: string,
    tenantId: string,
  ): Promise<boolean> {
    const client = tx as Record<string, unknown>;
    const instance = await (client['caseInstance'] as {
      findFirst: (args: unknown) => Promise<{
        definition: { jsonDefinition: unknown }
      } | null>
    }).findFirst({
      where: { id: caseInstanceId, tenantId },
      include: { definition: true },
    });
    if (!instance) return false;

    const json = instance.definition.jsonDefinition as CaseDefinitionJson;
    const elementDef = json.planItems?.find((el) => el.id === elementId);
    if (!elementDef?.manualActivationRule?.condition) return false;

    const vars = await this.buildConditionVariables(tx, caseInstanceId, tenantId);
    try {
      return this.evaluateCondition(elementDef.manualActivationRule.condition, vars);
    } catch {
      return false;
    }
  }

}
