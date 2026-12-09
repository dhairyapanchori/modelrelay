-- AlterTable
ALTER TABLE "public"."UsageRecord" ADD COLUMN     "attemptCount" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "fallbackUsed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "requestedModelAlias" TEXT,
ADD COLUMN     "traceId" TEXT;
