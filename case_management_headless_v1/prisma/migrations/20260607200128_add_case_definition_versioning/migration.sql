/*
  Warnings:

  - A unique constraint covering the columns `[tenantId,name,version]` on the table `CaseDefinition` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "CaseDefinition" ADD COLUMN     "deprecated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "versionOf" TEXT;

-- CreateIndex
CREATE INDEX "CaseDefinition_tenantId_versionOf_idx" ON "CaseDefinition"("tenantId", "versionOf");

-- CreateIndex
CREATE UNIQUE INDEX "CaseDefinition_tenantId_name_version_key" ON "CaseDefinition"("tenantId", "name", "version");

-- AddForeignKey
ALTER TABLE "CaseDefinition" ADD CONSTRAINT "CaseDefinition_versionOf_fkey" FOREIGN KEY ("versionOf") REFERENCES "CaseDefinition"("id") ON DELETE SET NULL ON UPDATE CASCADE;
