"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.evaluateSentries = evaluateSentries;
const client_1 = require("@prisma/client");
const baseRepository_1 = require("../repository/baseRepository");
const planItemEngine_1 = require("./planItemEngine");
async function evaluateSentries(caseInstanceId) {
    const tenantId = (0, baseRepository_1.getTenantId)();
    const caseInstance = await baseRepository_1.prisma.caseInstance.findFirst({
        where: { id: caseInstanceId, tenantId },
        include: { caseDefinition: true },
    });
    if (!caseInstance)
        return;
    const definition = caseInstance.caseDefinition.jsonDefinition;
    const planItemDefs = definition.planItems ?? [];
    const liveItems = await baseRepository_1.prisma.planItemInstance.findMany({
        where: { caseInstanceId, tenantId },
    });
    const itemByElementId = new Map(liveItems.map((i) => [i.elementId, i]));
    for (const itemDef of planItemDefs) {
        if (!itemDef.entryCriteria?.length)
            continue;
        const targetItem = itemByElementId.get(itemDef.elementId);
        if (!targetItem || targetItem.state !== client_1.PlanItemState.AVAILABLE)
            continue;
        for (const criterion of itemDef.entryCriteria) {
            const sourceItem = itemByElementId.get(criterion.ifPart.sourceElementId);
            if (!sourceItem)
                continue;
            const eventMet = sourceItem.state === criterion.ifPart.standardEvent;
            if (eventMet) {
                await planItemEngine_1.PlanItemEngine.systemEnable(targetItem.id, caseInstanceId);
                break;
            }
        }
    }
}
