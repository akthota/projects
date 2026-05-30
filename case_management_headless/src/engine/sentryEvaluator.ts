import { PlanItemInstance, PlanItemState } from '@prisma/client';
import { prisma, getTenantId } from '../repository/baseRepository';
import { PlanItemEngine } from './planItemEngine';

interface EntryCriteria {
  entryId: string;
  ifPart: {
    sourceElementId: string;
    standardEvent: string;
  };
}

interface CaseDefinitionJson {
  planItems?: Array<{ id: string; elementId: string; entryCriteria?: EntryCriteria[] }>;
}

export async function evaluateSentries(caseInstanceId: string): Promise<void> {
  const tenantId = getTenantId();

  const caseInstance = await prisma.caseInstance.findFirst({
    where: { id: caseInstanceId, tenantId },
    include: { caseDefinition: true },
  });

  if (!caseInstance) return;

  const definition = caseInstance.caseDefinition.jsonDefinition as CaseDefinitionJson;
  const planItemDefs = definition.planItems ?? [];

  const liveItems = await prisma.planItemInstance.findMany({
    where: { caseInstanceId, tenantId },
  });

  const itemByElementId = new Map<string, PlanItemInstance>(
    liveItems.map((i: any) => [i.elementId, i])
  );

  for (const itemDef of planItemDefs) {
    if (!itemDef.entryCriteria?.length) continue;

    const targetItem = itemByElementId.get(itemDef.elementId);
    if (!targetItem || targetItem.state !== PlanItemState.AVAILABLE) continue;

    for (const criterion of itemDef.entryCriteria) {
      const sourceItem = itemByElementId.get(criterion.ifPart.sourceElementId);
      if (!sourceItem) continue;

      const eventMet = (sourceItem.state as string) === criterion.ifPart.standardEvent;
      if (eventMet) {
        await PlanItemEngine.systemEnable(targetItem.id, caseInstanceId);
        break;
      }
    }
  }
}
