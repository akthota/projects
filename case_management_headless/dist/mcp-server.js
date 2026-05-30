"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mcp_js_1 = require("@modelcontextprotocol/sdk/server/mcp.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const zod_1 = require("zod");
const dotenv_1 = __importDefault(require("dotenv"));
const client_1 = require("@prisma/client");
const baseRepository_1 = require("./repository/baseRepository");
const planItemEngine_1 = require("./engine/planItemEngine");
const sentryEvaluator_1 = require("./engine/sentryEvaluator");
dotenv_1.default.config();
/**
 * MCP Server for Case Management
 *
 * Exposes the same 5 operations as the REST API as MCP tools.
 * Since MCP has no HTTP headers, tenantId and userId are explicit tool parameters.
 *
 * Tools:
 *   deploy_case_definition     →  POST /api/cases/deploy
 *   create_case_instance       →  POST /api/cases/instance
 *   get_case_instance          →  GET  /api/cases/instance/:id
 *   transition_task            →  POST /api/cases/tasks/:planItemId/transition
 *   get_case_history           →  GET  /api/cases/instance/:id/history
 */
const server = new mcp_js_1.McpServer({
    name: 'case-management',
    version: '1.0.0',
});
// ─── deploy_case_definition ──────────────────────────────────────────────────
server.tool('deploy_case_definition', 'Deploy (create) a new case definition. Equivalent to POST /api/cases/deploy.', {
    tenantId: zod_1.z.string().describe('Tenant identifier'),
    userId: zod_1.z.string().describe('User performing the action'),
    key: zod_1.z.string().describe('Unique key for the case definition'),
    version: zod_1.z.number().int().optional().describe('Version number (default 1)'),
    jsonDefinition: zod_1.z.any().describe('JSON object describing the case structure (planItems, sentries, etc.)'),
}, async (args) => {
    const { tenantId, userId, key, version, jsonDefinition } = args;
    return baseRepository_1.TenantContext.run({ tenantId, userId }, async () => {
        const def = await baseRepository_1.prisma.caseDefinition.create({
            data: { tenantId, key, version: version ?? 1, jsonDefinition },
        });
        return { content: [{ type: 'text', text: JSON.stringify(def) }] };
    });
});
// ─── create_case_instance ────────────────────────────────────────────────────
server.tool('create_case_instance', 'Create a new case instance from a deployed definition. Equivalent to POST /api/cases/instance.', {
    tenantId: zod_1.z.string().describe('Tenant identifier'),
    userId: zod_1.z.string().describe('User performing the action'),
    caseDefinitionId: zod_1.z.string().describe('ID of the CaseDefinition to instantiate'),
    caseFileItems: zod_1.z.any().optional().describe('Initial case file data (key-value pairs)'),
}, async (args) => {
    const { tenantId, userId, caseDefinitionId, caseFileItems } = args;
    return baseRepository_1.TenantContext.run({ tenantId, userId }, async () => {
        const def = await baseRepository_1.prisma.caseDefinition.findFirst({
            where: { id: caseDefinitionId, tenantId },
        });
        if (!def) {
            return {
                content: [{ type: 'text', text: JSON.stringify({ error: 'CaseDefinition not found' }) }],
                isError: true,
            };
        }
        const jsonDef = def.jsonDefinition;
        const planItemDefs = jsonDef.planItems ?? [];
        const instance = await baseRepository_1.prisma.$transaction(async (tx) => {
            const ci = await tx.caseInstance.create({
                data: { tenantId, caseDefinitionId, caseFileItems: caseFileItems ?? {} },
            });
            const createdItems = await Promise.all(planItemDefs.map((pd) => tx.planItemInstance.create({
                data: {
                    tenantId,
                    caseInstanceId: ci.id,
                    elementId: pd.id,
                    elementType: pd.elementType ?? client_1.ElementType.TASK,
                    state: client_1.PlanItemState.AVAILABLE,
                },
            })));
            await tx.caseAuditLog.create({
                data: {
                    tenantId,
                    caseInstanceId: ci.id,
                    action: client_1.AuditAction.INIT,
                    payload: { planItemCount: createdItems.length },
                    triggeredBy: userId,
                },
            });
            return ci;
        });
        return { content: [{ type: 'text', text: JSON.stringify(instance) }] };
    });
});
// ─── get_case_instance ───────────────────────────────────────────────────────
server.tool('get_case_instance', 'Retrieve a case instance with its plan items. Equivalent to GET /api/cases/instance/:id.', {
    tenantId: zod_1.z.string().describe('Tenant identifier'),
    userId: zod_1.z.string().describe('User performing the action'),
    id: zod_1.z.string().describe('Case instance ID'),
}, async (args) => {
    const { tenantId, userId, id } = args;
    return baseRepository_1.TenantContext.run({ tenantId, userId }, async () => {
        const instance = await baseRepository_1.prisma.caseInstance.findFirst({
            where: { id, tenantId },
            include: { planItems: true },
        });
        if (!instance) {
            return {
                content: [{ type: 'text', text: JSON.stringify({ error: 'Case instance not found' }) }],
                isError: true,
            };
        }
        return { content: [{ type: 'text', text: JSON.stringify(instance) }] };
    });
});
// ─── transition_task ─────────────────────────────────────────────────────────
server.tool('transition_task', 'Transition a plan item to a new CMMN lifecycle state. Equivalent to POST /api/cases/tasks/:planItemId/transition. Valid actions: enable | start | complete | terminate.', {
    tenantId: zod_1.z.string().describe('Tenant identifier'),
    userId: zod_1.z.string().describe('User performing the action'),
    planItemId: zod_1.z.string().describe('ID of the PlanItemInstance to transition'),
    action: zod_1.z.enum(['enable', 'start', 'complete', 'terminate']).describe('Lifecycle action'),
}, async (args) => {
    const { tenantId, userId, planItemId, action } = args;
    return baseRepository_1.TenantContext.run({ tenantId, userId }, async () => {
        try {
            switch (action) {
                case 'enable':
                    await planItemEngine_1.PlanItemEngine.enable(planItemId);
                    break;
                case 'start':
                    await planItemEngine_1.PlanItemEngine.start(planItemId);
                    break;
                case 'complete': {
                    await planItemEngine_1.PlanItemEngine.complete(planItemId);
                    const item = await baseRepository_1.prisma.planItemInstance.findUnique({ where: { id: planItemId } });
                    if (item)
                        await (0, sentryEvaluator_1.evaluateSentries)(item.caseInstanceId);
                    break;
                }
                case 'terminate':
                    await planItemEngine_1.PlanItemEngine.terminate(planItemId);
                    break;
            }
            return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
        }
        catch (err) {
            return {
                content: [{ type: 'text', text: JSON.stringify({ error: err.message }) }],
                isError: true,
            };
        }
    });
});
// ─── get_case_history ────────────────────────────────────────────────────────
server.tool('get_case_history', 'Retrieve the audit log for a case instance in chronological order. Equivalent to GET /api/cases/instance/:id/history.', {
    tenantId: zod_1.z.string().describe('Tenant identifier'),
    userId: zod_1.z.string().describe('User performing the action'),
    id: zod_1.z.string().describe('Case instance ID'),
}, async (args) => {
    const { tenantId, userId, id } = args;
    return baseRepository_1.TenantContext.run({ tenantId, userId }, async () => {
        const exists = await baseRepository_1.prisma.caseInstance.findFirst({ where: { id, tenantId } });
        if (!exists) {
            return {
                content: [{ type: 'text', text: JSON.stringify({ error: 'Case instance not found' }) }],
                isError: true,
            };
        }
        const logs = await baseRepository_1.prisma.caseAuditLog.findMany({
            where: { caseInstanceId: id, tenantId },
            orderBy: { createdAt: 'asc' },
        });
        return { content: [{ type: 'text', text: JSON.stringify(logs) }] };
    });
});
// ─── Start ───────────────────────────────────────────────────────────────────
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    console.error('Case Management MCP server running on stdio');
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
