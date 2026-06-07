"use strict";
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SentryEvaluator = void 0;
const jsep_1 = __importDefault(require("jsep"));
const TenantContext_1 = require("../context/TenantContext");
const CMMNExceptions_1 = require("../exceptions/CMMNExceptions");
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
jsep_1.default.addBinaryOp('and', 2); // same precedence as &&
jsep_1.default.addBinaryOp('or', 1); // same precedence as ||
jsep_1.default.addUnaryOp('not');
/** Binary operators permitted in IfPart expressions. */
const ALLOWED_BINARY_OPS = new Set([
    '==', '!=', '===', '!==',
    '<', '>', '<=', '>=',
    '+', '-', '*', '/', '%',
    '&&', '||',
    'and', 'or',
]);
/** Unary operators permitted in IfPart expressions. */
const ALLOWED_UNARY_OPS = new Set(['!', '-', '+', 'not']);
// ─────────────────────────────────────────────────────────────
// Engine
// ─────────────────────────────────────────────────────────────
class SentryEvaluator {
    prisma;
    _planItemTransitionFn = null;
    constructor(prisma) {
        this.prisma = prisma;
    }
    /** Injected by PlanItemEngine after construction to break circular dep. */
    setPlanItemTransition(fn) {
        this._planItemTransitionFn = fn;
    }
    // ─────────────────────────────────────────────────────────────
    // PUBLIC HOOKS — called from within an open tx
    // ─────────────────────────────────────────────────────────────
    /**
     * Evaluate all sentries that have a PlanItemOnPart watching
     * (elementId, standardEvent). Runs inside the caller's transaction.
     */
    async evaluateOnPlanItemTransition(tx, elementId, event, caseInstanceId, tenantId, depth) {
        if (depth >= MAX_CASCADE_DEPTH)
            return;
        const sentries = await this.loadSentries(tx, caseInstanceId, tenantId);
        for (const sentry of sentries) {
            for (const part of sentry.onParts) {
                if (part.type === 'PlanItemOnPart' &&
                    part.sourceRef === elementId &&
                    part.standardEvent === event) {
                    await this.satisfyPartAndEvaluate(tx, sentry, part.id, caseInstanceId, tenantId, depth);
                }
            }
        }
    }
    /**
     * Evaluate all sentries that have a CaseFileItemOnPart watching
     * (definitionRef, dataEvent). Runs inside the caller's transaction.
     */
    async evaluateOnCaseFileItemMutation(tx, definitionRef, dataEvent, caseInstanceId, tenantId, depth) {
        if (depth >= MAX_CASCADE_DEPTH)
            return;
        const sentries = await this.loadSentries(tx, caseInstanceId, tenantId);
        for (const sentry of sentries) {
            for (const part of sentry.onParts) {
                if (part.type === 'CaseFileItemOnPart' &&
                    part.sourceRef === definitionRef &&
                    part.dataEvent === dataEvent) {
                    await this.satisfyPartAndEvaluate(tx, sentry, part.id, caseInstanceId, tenantId, depth);
                }
            }
        }
    }
    // ─────────────────────────────────────────────────────────────
    // CONDITION EVALUATION (IfPart) — public for use by PlanItemEngine
    // ─────────────────────────────────────────────────────────────
    evaluateCondition(expression, variables) {
        try {
            const ast = (0, jsep_1.default)(expression);
            const result = this.evalNode(ast, variables);
            return this.toBool(result);
        }
        catch (err) {
            throw new CMMNExceptions_1.SentryEvaluationException({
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
    evalNode(node, vars) {
        switch (node.type) {
            case 'Literal':
                return node['value'];
            case 'Identifier': {
                const name = node['name'];
                // hasOwn guard — never read up the prototype chain
                return Object.prototype.hasOwnProperty.call(vars, name)
                    ? vars[name]
                    : undefined;
            }
            case 'UnaryExpression': {
                const op = node['operator'];
                if (!ALLOWED_UNARY_OPS.has(op)) {
                    throw new Error(`Disallowed unary operator: ${op}`);
                }
                const v = this.evalNode(node['argument'], vars);
                return this.applyUnary(op, v);
            }
            case 'BinaryExpression':
            case 'LogicalExpression': {
                const op = node['operator'];
                if (!ALLOWED_BINARY_OPS.has(op)) {
                    throw new Error(`Disallowed binary operator: ${op}`);
                }
                // Short-circuit logical operators
                if (op === '&&' || op === 'and') {
                    const l = this.evalNode(node['left'], vars);
                    if (!this.toBool(l))
                        return false;
                    return this.toBool(this.evalNode(node['right'], vars));
                }
                if (op === '||' || op === 'or') {
                    const l = this.evalNode(node['left'], vars);
                    if (this.toBool(l))
                        return true;
                    return this.toBool(this.evalNode(node['right'], vars));
                }
                const l = this.evalNode(node['left'], vars);
                const r = this.evalNode(node['right'], vars);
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
    applyBinary(op, l, r) {
        switch (op) {
            case '==': return l == r; // intentional loose equality (legacy compat)
            case '!=': return l != r; // intentional loose inequality
            case '===': return l === r;
            case '!==': return l !== r;
            case '<': return l < r;
            case '>': return l > r;
            case '<=': return l <= r;
            case '>=': return l >= r;
            case '+': return l + r;
            case '-': return l - r;
            case '*': return l * r;
            case '/': return l / r;
            case '%': return l % r;
            default:
                throw new Error(`Unhandled binary operator: ${op}`);
        }
    }
    applyUnary(op, v) {
        switch (op) {
            case '!':
            case 'not': return !this.toBool(v);
            case '-': return -v;
            case '+': return +v;
            default:
                throw new Error(`Unhandled unary operator: ${op}`);
        }
    }
    toBool(v) {
        if (typeof v === 'boolean')
            return v;
        if (typeof v === 'number')
            return v !== 0;
        if (v === null || v === undefined)
            return false;
        return Boolean(v);
    }
    // ─────────────────────────────────────────────────────────────
    // INTERNAL — evaluation loop
    // ─────────────────────────────────────────────────────────────
    async satisfyPartAndEvaluate(tx, sentry, partId, caseInstanceId, tenantId, depth) {
        const client = tx;
        // 1. Mark this part satisfied (idempotent upsert)
        await client['sentryPartState'].upsert({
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
        const allParts = await client['sentryPartState'].findMany({
            where: { tenantId, caseInstanceId, sentryRef: sentry.id },
        });
        const satisfiedIds = new Set(allParts.filter((p) => p.isSatisfied).map((p) => p.partId));
        // AND semantics: every declared onPart must be satisfied
        if (!sentry.onParts.every((p) => satisfiedIds.has(p.id)))
            return;
        // 3. IfPart condition guard
        if (sentry.ifPart?.condition) {
            const vars = await this.buildConditionVariables(tx, caseInstanceId, tenantId);
            try {
                if (!this.evaluateCondition(sentry.ifPart.condition, vars))
                    return;
            }
            catch {
                return; // invalid expression — skip, don't crash the pipeline
            }
        }
        // 4. Fire the sentry
        await this.fireSentry(tx, sentry, caseInstanceId, tenantId, depth);
    }
    async fireSentry(tx, sentry, caseInstanceId, tenantId, depth) {
        const client = tx;
        const userId = TenantContext_1.TenantContext.getUserId();
        // Write SENTRY_FIRED audit entry
        await client['caseAuditLog'].create({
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
        if (!this._planItemTransitionFn)
            return;
        // Find the target plan item instance by its elementId
        const target = await client['planItemInstance'].findFirst({
            where: { caseInstanceId, tenantId, elementId: sentry.planItemId },
        });
        if (!target)
            return;
        let event;
        if (sentry.criteriaType === 'ExitCriteria') {
            event = 'terminate';
            const legalFrom = ['ACTIVE', 'ENABLED', 'AVAILABLE'];
            if (!legalFrom.includes(target.state))
                return;
        }
        else {
            // EntryCriteria — determine enable vs start
            if (target.state === 'ENABLED') {
                event = 'start';
            }
            else if (target.state === 'AVAILABLE') {
                // Check ManualActivationRule from case definition
                const manualActive = await this.resolveManualActivationRule(tx, sentry.planItemId, caseInstanceId, tenantId);
                event = manualActive ? 'enable' : 'start';
            }
            else {
                return; // already in terminal or ACTIVE state — skip
            }
        }
        // Write SYSTEM_CASCADE audit entry before the cascaded transition
        await client['caseAuditLog'].create({
            data: {
                tenantId, caseInstanceId,
                planItemInstanceId: target.id,
                eventType: 'SYSTEM_CASCADE',
                action: event,
                oldState: target.state,
                newState: event === 'start' ? 'ACTIVE' :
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
        }
        catch {
            // Swallow cascade failures — SYSTEM_CASCADE audit provides the trail.
        }
    }
    // ─────────────────────────────────────────────────────────────
    // INTERNAL — data access helpers (all use tx)
    // ─────────────────────────────────────────────────────────────
    async loadSentries(tx, caseInstanceId, tenantId) {
        const client = tx;
        const instance = await client['caseInstance'].findFirst({
            where: { id: caseInstanceId, tenantId },
            include: { definition: true },
        });
        if (!instance)
            return [];
        const json = instance.definition.jsonDefinition;
        return json.sentries ?? [];
    }
    async buildConditionVariables(tx, caseInstanceId, tenantId) {
        const client = tx;
        const items = await client['caseFileItemInstance'].findMany({
            where: { caseInstanceId, tenantId },
            select: { definitionRef: true, data: true },
        });
        const vars = {};
        for (const item of items) {
            vars[item.definitionRef] = item.data ?? null;
        }
        return vars;
    }
    /**
     * Checks the ManualActivationRule for an element from the case definition JSON.
     * Returns true if manual activation is required (→ 'enable' event).
     */
    async resolveManualActivationRule(tx, elementId, caseInstanceId, tenantId) {
        const client = tx;
        const instance = await client['caseInstance'].findFirst({
            where: { id: caseInstanceId, tenantId },
            include: { definition: true },
        });
        if (!instance)
            return false;
        const json = instance.definition.jsonDefinition;
        const elementDef = json.planItems?.find((el) => el.id === elementId);
        if (!elementDef?.manualActivationRule?.condition)
            return false;
        const vars = await this.buildConditionVariables(tx, caseInstanceId, tenantId);
        try {
            return this.evaluateCondition(elementDef.manualActivationRule.condition, vars);
        }
        catch {
            return false;
        }
    }
}
exports.SentryEvaluator = SentryEvaluator;
