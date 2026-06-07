-- CreateEnum
CREATE TYPE "CaseInstanceState" AS ENUM ('ACTIVE', 'COMPLETED', 'TERMINATED', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "CaseFileItemMultiplicity" AS ENUM ('ZeroOrOne', 'ZeroOrMore', 'ExactlyOne', 'OneOrMore', 'Unspecified', 'Unknown');

-- CreateEnum
CREATE TYPE "PlanItemType" AS ENUM ('HUMAN_TASK', 'CASE_TASK', 'PROCESS_TASK', 'DECISION_TASK', 'STAGE', 'MILESTONE', 'TIMER_EVENT_LISTENER', 'USER_EVENT_LISTENER');

-- CreateEnum
CREATE TYPE "PlanItemState" AS ENUM ('AVAILABLE', 'ENABLED', 'ACTIVE', 'COMPLETED', 'DISABLED', 'TERMINATED', 'SUSPENDED', 'FAILED');

-- CreateEnum
CREATE TYPE "AuditEventType" AS ENUM ('PLAN_ITEM_TRANSITION', 'CASE_FILE_ITEM_MUTATION', 'SENTRY_FIRED', 'SYSTEM_CASCADE');

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseDefinition" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "targetNamespace" TEXT NOT NULL,
    "expressionLanguage" TEXT NOT NULL DEFAULT 'FEEL',
    "exporter" TEXT,
    "exporterVersion" TEXT,
    "jsonDefinition" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaseDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseDefinitionId" TEXT NOT NULL,
    "state" "CaseInstanceState" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaseInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseFileItemInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "definitionRef" TEXT NOT NULL,
    "multiplicity" "CaseFileItemMultiplicity" NOT NULL DEFAULT 'Unspecified',
    "data" JSONB,
    "parentId" TEXT,
    "sourceRefs" JSONB,
    "targetRefs" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaseFileItemInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanItemInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PlanItemType" NOT NULL,
    "state" "PlanItemState" NOT NULL DEFAULT 'AVAILABLE',
    "parentId" TEXT,
    "itemControl" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanItemInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SentryPartState" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "sentryRef" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "isSatisfied" BOOLEAN NOT NULL DEFAULT false,
    "satisfiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SentryPartState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseAuditLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "planItemInstanceId" TEXT,
    "caseFileItemInstanceId" TEXT,
    "eventType" "AuditEventType" NOT NULL,
    "action" TEXT NOT NULL,
    "oldState" TEXT,
    "newState" TEXT NOT NULL,
    "payload" JSONB,
    "triggeredBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaseAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Tenant_id_idx" ON "Tenant"("id");

-- CreateIndex
CREATE INDEX "CaseDefinition_tenantId_idx" ON "CaseDefinition"("tenantId");

-- CreateIndex
CREATE INDEX "CaseDefinition_tenantId_id_idx" ON "CaseDefinition"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CaseDefinition_tenantId_name_idx" ON "CaseDefinition"("tenantId", "name");

-- CreateIndex
CREATE INDEX "CaseInstance_tenantId_idx" ON "CaseInstance"("tenantId");

-- CreateIndex
CREATE INDEX "CaseInstance_tenantId_id_idx" ON "CaseInstance"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CaseInstance_tenantId_state_idx" ON "CaseInstance"("tenantId", "state");

-- CreateIndex
CREATE INDEX "CaseInstance_tenantId_caseDefinitionId_idx" ON "CaseInstance"("tenantId", "caseDefinitionId");

-- CreateIndex
CREATE INDEX "CaseFileItemInstance_tenantId_idx" ON "CaseFileItemInstance"("tenantId");

-- CreateIndex
CREATE INDEX "CaseFileItemInstance_tenantId_id_idx" ON "CaseFileItemInstance"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CaseFileItemInstance_tenantId_caseInstanceId_idx" ON "CaseFileItemInstance"("tenantId", "caseInstanceId");

-- CreateIndex
CREATE INDEX "CaseFileItemInstance_tenantId_caseInstanceId_definitionRef_idx" ON "CaseFileItemInstance"("tenantId", "caseInstanceId", "definitionRef");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_idx" ON "PlanItemInstance"("tenantId");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_id_idx" ON "PlanItemInstance"("tenantId", "id");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_caseInstanceId_idx" ON "PlanItemInstance"("tenantId", "caseInstanceId");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_caseInstanceId_elementId_idx" ON "PlanItemInstance"("tenantId", "caseInstanceId", "elementId");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_state_idx" ON "PlanItemInstance"("tenantId", "state");

-- CreateIndex
CREATE INDEX "SentryPartState_tenantId_idx" ON "SentryPartState"("tenantId");

-- CreateIndex
CREATE INDEX "SentryPartState_tenantId_id_idx" ON "SentryPartState"("tenantId", "id");

-- CreateIndex
CREATE INDEX "SentryPartState_tenantId_caseInstanceId_idx" ON "SentryPartState"("tenantId", "caseInstanceId");

-- CreateIndex
CREATE INDEX "SentryPartState_tenantId_caseInstanceId_sentryRef_idx" ON "SentryPartState"("tenantId", "caseInstanceId", "sentryRef");

-- CreateIndex
CREATE UNIQUE INDEX "SentryPartState_tenantId_caseInstanceId_sentryRef_partId_key" ON "SentryPartState"("tenantId", "caseInstanceId", "sentryRef", "partId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_idx" ON "CaseAuditLog"("tenantId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_id_idx" ON "CaseAuditLog"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_caseInstanceId_idx" ON "CaseAuditLog"("tenantId", "caseInstanceId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_caseInstanceId_eventType_idx" ON "CaseAuditLog"("tenantId", "caseInstanceId", "eventType");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_planItemInstanceId_idx" ON "CaseAuditLog"("tenantId", "planItemInstanceId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_caseFileItemInstanceId_idx" ON "CaseAuditLog"("tenantId", "caseFileItemInstanceId");

-- AddForeignKey
ALTER TABLE "CaseInstance" ADD CONSTRAINT "CaseInstance_caseDefinitionId_fkey" FOREIGN KEY ("caseDefinitionId") REFERENCES "CaseDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseFileItemInstance" ADD CONSTRAINT "CaseFileItemInstance_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseFileItemInstance" ADD CONSTRAINT "CaseFileItemInstance_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "CaseFileItemInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanItemInstance" ADD CONSTRAINT "PlanItemInstance_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanItemInstance" ADD CONSTRAINT "PlanItemInstance_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "PlanItemInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SentryPartState" ADD CONSTRAINT "SentryPartState_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_planItemInstanceId_fkey" FOREIGN KEY ("planItemInstanceId") REFERENCES "PlanItemInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_caseFileItemInstanceId_fkey" FOREIGN KEY ("caseFileItemInstanceId") REFERENCES "CaseFileItemInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
