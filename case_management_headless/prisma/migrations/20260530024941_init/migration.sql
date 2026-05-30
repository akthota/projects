-- CreateEnum
CREATE TYPE "CaseInstanceState" AS ENUM ('ACTIVE', 'SUSPENDED', 'COMPLETED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "ElementType" AS ENUM ('TASK', 'STAGE', 'MILESTONE');

-- CreateEnum
CREATE TYPE "PlanItemState" AS ENUM ('AVAILABLE', 'ENABLED', 'ACTIVE', 'COMPLETED', 'DISABLED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('INIT', 'TRANSITION', 'DATA_MUTATION');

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
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "jsonDefinition" JSONB NOT NULL,

    CONSTRAINT "CaseDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseDefinitionId" TEXT NOT NULL,
    "state" "CaseInstanceState" NOT NULL DEFAULT 'ACTIVE',
    "caseFileItems" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "CaseInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanItemInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "elementType" "ElementType" NOT NULL,
    "state" "PlanItemState" NOT NULL DEFAULT 'AVAILABLE',

    CONSTRAINT "PlanItemInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseAuditLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "caseInstanceId" TEXT NOT NULL,
    "planItemInstanceId" TEXT,
    "action" "AuditAction" NOT NULL,
    "oldState" TEXT,
    "newState" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "triggeredBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaseAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_name_key" ON "Tenant"("name");

-- CreateIndex
CREATE INDEX "CaseDefinition_tenantId_idx" ON "CaseDefinition"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CaseDefinition_tenantId_key_version_key" ON "CaseDefinition"("tenantId", "key", "version");

-- CreateIndex
CREATE INDEX "CaseInstance_tenantId_idx" ON "CaseInstance"("tenantId");

-- CreateIndex
CREATE INDEX "PlanItemInstance_tenantId_idx" ON "PlanItemInstance"("tenantId");

-- CreateIndex
CREATE INDEX "PlanItemInstance_caseInstanceId_idx" ON "PlanItemInstance"("caseInstanceId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_tenantId_caseInstanceId_idx" ON "CaseAuditLog"("tenantId", "caseInstanceId");

-- CreateIndex
CREATE INDEX "CaseAuditLog_createdAt_idx" ON "CaseAuditLog"("createdAt");

-- AddForeignKey
ALTER TABLE "CaseDefinition" ADD CONSTRAINT "CaseDefinition_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseInstance" ADD CONSTRAINT "CaseInstance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseInstance" ADD CONSTRAINT "CaseInstance_caseDefinitionId_fkey" FOREIGN KEY ("caseDefinitionId") REFERENCES "CaseDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanItemInstance" ADD CONSTRAINT "PlanItemInstance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanItemInstance" ADD CONSTRAINT "PlanItemInstance_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_caseInstanceId_fkey" FOREIGN KEY ("caseInstanceId") REFERENCES "CaseInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseAuditLog" ADD CONSTRAINT "CaseAuditLog_planItemInstanceId_fkey" FOREIGN KEY ("planItemInstanceId") REFERENCES "PlanItemInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
