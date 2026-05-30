import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import dotenv from 'dotenv';
import { AuditAction, ElementType, PlanItemState, Prisma } from '@prisma/client';
import { prisma, TenantContext } from './repository/baseRepository';
import { PlanItemEngine } from './engine/planItemEngine';
import { evaluateSentries } from './engine/sentryEvaluator';

dotenv.config();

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
const server = new McpServer({
  name: 'case-management',
  version: '1.0.0',
});

// ─── deploy_case_definition ──────────────────────────────────────────────────
server.tool(
  'deploy_case_definition',
  'Deploy (create) a new case definition. Equivalent to POST /api/cases/deploy.',
  {
    tenantId:       z.string().describe('Tenant identifier'),
    userId:         z.string().describe('User performing the action'),
    key:            z.string().describe('Unique key for the case definition'),
    version:        z.number().int().optional().describe('Version number (default 1)'),
    jsonDefinition: z.any().describe('JSON object describing the case structure (planItems, sentries, etc.)'),
  },
  async (args) => {
    const { tenantId, userId, key, version, jsonDefinition } = args;
    return TenantContext.run({ tenantId, userId }, async () => {
      const def = await prisma.caseDefinition.create({
        data: { tenantId, key, version: version ?? 1, jsonDefinition },
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(def) }] };
    });
  }
);

// ─── create_case_instance ────────────────────────────────────────────────────
server.tool(
  'create_case_instance',
  'Create a new case instance from a deployed definition. Equivalent to POST /api/cases/instance.',
  {
    tenantId:        z.string().describe('Tenant identifier'),
    userId:          z.string().describe('User performing the action'),
    caseDefinitionId: z.string().describe('ID of the CaseDefinition to instantiate'),
    caseFileItems:   z.any().optional().describe('Initial case file data (key-value pairs)'),
  },
  async (args) => {
    const { tenantId, userId, caseDefinitionId, caseFileItems } = args;
    return TenantContext.run({ tenantId, userId }, async () => {
      const def = await prisma.caseDefinition.findFirst({
        where: { id: caseDefinitionId, tenantId },
      });
      if (!def) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: 'CaseDefinition not found' }) }],
          isError: true,
        };
      }

      const jsonDef = def.jsonDefinition as any;
      const planItemDefs: Array<{ id: string; elementType?: string }> = jsonDef.planItems ?? [];

      const instance = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const ci = await tx.caseInstance.create({
          data: { tenantId, caseDefinitionId, caseFileItems: caseFileItems ?? {} },
        });

        const createdItems = await Promise.all(
          planItemDefs.map((pd) =>
            tx.planItemInstance.create({
              data: {
                tenantId,
                caseInstanceId: ci.id,
                elementId: pd.id,
                elementType: (pd.elementType as ElementType) ?? ElementType.TASK,
                state: PlanItemState.AVAILABLE,
              },
            })
          )
        );

        await tx.caseAuditLog.create({
          data: {
            tenantId,
            caseInstanceId: ci.id,
            action: AuditAction.INIT,
            payload: { planItemCount: createdItems.length },
            triggeredBy: userId,
          },
        });

        return ci;
      });

      return { content: [{ type: 'text' as const, text: JSON.stringify(instance) }] };
    });
  }
);

// ─── get_case_instance ───────────────────────────────────────────────────────
server.tool(
  'get_case_instance',
  'Retrieve a case instance with its plan items. Equivalent to GET /api/cases/instance/:id.',
  {
    tenantId: z.string().describe('Tenant identifier'),
    userId:   z.string().describe('User performing the action'),
    id:       z.string().describe('Case instance ID'),
  },
  async (args) => {
    const { tenantId, userId, id } = args;
    return TenantContext.run({ tenantId, userId }, async () => {
      const instance = await prisma.caseInstance.findFirst({
        where: { id, tenantId },
        include: { planItems: true },
      });
      if (!instance) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Case instance not found' }) }],
          isError: true,
        };
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(instance) }] };
    });
  }
);

// ─── transition_task ─────────────────────────────────────────────────────────
server.tool(
  'transition_task',
  'Transition a plan item to a new CMMN lifecycle state. Equivalent to POST /api/cases/tasks/:planItemId/transition. Valid actions: enable | start | complete | terminate.',
  {
    tenantId:   z.string().describe('Tenant identifier'),
    userId:     z.string().describe('User performing the action'),
    planItemId: z.string().describe('ID of the PlanItemInstance to transition'),
    action:     z.enum(['enable', 'start', 'complete', 'terminate']).describe('Lifecycle action'),
  },
  async (args) => {
    const { tenantId, userId, planItemId, action } = args;
    return TenantContext.run({ tenantId, userId }, async () => {
      try {
        switch (action) {
          case 'enable':
            await PlanItemEngine.enable(planItemId);
            break;
          case 'start':
            await PlanItemEngine.start(planItemId);
            break;
          case 'complete': {
            await PlanItemEngine.complete(planItemId);
            const item = await prisma.planItemInstance.findUnique({ where: { id: planItemId } });
            if (item) await evaluateSentries(item.caseInstanceId);
            break;
          }
          case 'terminate':
            await PlanItemEngine.terminate(planItemId);
            break;
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify({ success: true }) }] };
      } catch (err: any) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: err.message }) }],
          isError: true,
        };
      }
    });
  }
);

// ─── get_case_history ────────────────────────────────────────────────────────
server.tool(
  'get_case_history',
  'Retrieve the audit log for a case instance in chronological order. Equivalent to GET /api/cases/instance/:id/history.',
  {
    tenantId: z.string().describe('Tenant identifier'),
    userId:   z.string().describe('User performing the action'),
    id:       z.string().describe('Case instance ID'),
  },
  async (args) => {
    const { tenantId, userId, id } = args;
    return TenantContext.run({ tenantId, userId }, async () => {
      const exists = await prisma.caseInstance.findFirst({ where: { id, tenantId } });
      if (!exists) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Case instance not found' }) }],
          isError: true,
        };
      }
      const logs = await prisma.caseAuditLog.findMany({
        where: { caseInstanceId: id, tenantId },
        orderBy: { createdAt: 'asc' },
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(logs) }] };
    });
  }
);

// ─── Start ───────────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Case Management MCP server running on stdio');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
