-- AlterEnum
ALTER TYPE "AuditEventType" ADD VALUE 'CASE_LIFECYCLE_TRANSITION';

-- AlterTable
ALTER TABLE "PlanItemInstance" ADD COLUMN     "suspendedByCase" BOOLEAN NOT NULL DEFAULT false;
