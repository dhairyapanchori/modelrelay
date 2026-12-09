-- CreateEnum
CREATE TYPE "public"."BudgetPeriodType" AS ENUM ('DAILY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "public"."ReservationStatus" AS ENUM ('RESERVED', 'SETTLED', 'RELEASED', 'EXPIRED', 'RECONCILIATION_REQUIRED');

-- CreateEnum
CREATE TYPE "public"."UsageSource" AS ENUM ('REPORTED', 'ESTIMATED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "public"."UsageStatus" AS ENUM ('SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "public"."Tenant" ADD COLUMN     "dailyBudgetUsd" DECIMAL(20,8),
ADD COLUMN     "monthlyBudgetUsd" DECIMAL(20,8);

-- CreateTable
CREATE TABLE "public"."ModelPricing" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "inputPricePerMillion" DECIMAL(20,8) NOT NULL,
    "outputPricePerMillion" DECIMAL(20,8) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "version" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelPricing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."BudgetPeriod" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "periodType" "public"."BudgetPeriodType" NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "limitAmount" DECIMAL(20,8) NOT NULL,
    "spentAmount" DECIMAL(20,8) NOT NULL DEFAULT 0,
    "reservedAmount" DECIMAL(20,8) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."BudgetReservation" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "dailyBudgetPeriodId" TEXT,
    "monthlyBudgetPeriodId" TEXT,
    "pricingId" TEXT,
    "pricingVersion" TEXT,
    "estimatedInputTokens" INTEGER NOT NULL,
    "maximumOutputTokens" INTEGER NOT NULL,
    "reservedAmount" DECIMAL(20,8) NOT NULL,
    "actualCost" DECIMAL(20,8),
    "status" "public"."ReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."UsageRecord" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "totalTokens" INTEGER,
    "usageSource" "public"."UsageSource" NOT NULL,
    "costAmount" DECIMAL(20,8),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "pricingId" TEXT,
    "pricingVersion" TEXT,
    "latencyMs" INTEGER NOT NULL,
    "status" "public"."UsageStatus" NOT NULL,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModelPricing_providerId_modelId_isActive_idx" ON "public"."ModelPricing"("providerId", "modelId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ModelPricing_providerId_modelId_version_key" ON "public"."ModelPricing"("providerId", "modelId", "version");

-- CreateIndex
CREATE INDEX "BudgetPeriod_tenantId_periodType_periodStart_idx" ON "public"."BudgetPeriod"("tenantId", "periodType", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetPeriod_tenantId_periodType_periodStart_key" ON "public"."BudgetPeriod"("tenantId", "periodType", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetReservation_requestId_key" ON "public"."BudgetReservation"("requestId");

-- CreateIndex
CREATE INDEX "BudgetReservation_tenantId_status_idx" ON "public"."BudgetReservation"("tenantId", "status");

-- CreateIndex
CREATE INDEX "BudgetReservation_status_expiresAt_idx" ON "public"."BudgetReservation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "BudgetReservation_requestId_idx" ON "public"."BudgetReservation"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "UsageRecord_requestId_key" ON "public"."UsageRecord"("requestId");

-- CreateIndex
CREATE INDEX "UsageRecord_tenantId_createdAt_idx" ON "public"."UsageRecord"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageRecord_apiKeyId_createdAt_idx" ON "public"."UsageRecord"("apiKeyId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageRecord_providerId_modelId_createdAt_idx" ON "public"."UsageRecord"("providerId", "modelId", "createdAt");

-- CreateIndex
CREATE INDEX "UsageRecord_status_createdAt_idx" ON "public"."UsageRecord"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "public"."BudgetPeriod" ADD CONSTRAINT "BudgetPeriod_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."BudgetReservation" ADD CONSTRAINT "BudgetReservation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."BudgetReservation" ADD CONSTRAINT "BudgetReservation_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "public"."ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."BudgetReservation" ADD CONSTRAINT "BudgetReservation_dailyBudgetPeriodId_fkey" FOREIGN KEY ("dailyBudgetPeriodId") REFERENCES "public"."BudgetPeriod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."BudgetReservation" ADD CONSTRAINT "BudgetReservation_monthlyBudgetPeriodId_fkey" FOREIGN KEY ("monthlyBudgetPeriodId") REFERENCES "public"."BudgetPeriod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."BudgetReservation" ADD CONSTRAINT "BudgetReservation_pricingId_fkey" FOREIGN KEY ("pricingId") REFERENCES "public"."ModelPricing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."UsageRecord" ADD CONSTRAINT "UsageRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."UsageRecord" ADD CONSTRAINT "UsageRecord_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "public"."ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."UsageRecord" ADD CONSTRAINT "UsageRecord_pricingId_fkey" FOREIGN KEY ("pricingId") REFERENCES "public"."ModelPricing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce at most one active pricing version per (providerId, modelId)
CREATE UNIQUE INDEX "ModelPricing_active_provider_model_key" ON "public"."ModelPricing"("providerId", "modelId") WHERE "isActive" = true;
