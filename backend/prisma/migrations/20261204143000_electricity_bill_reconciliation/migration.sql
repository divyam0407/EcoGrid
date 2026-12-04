-- Additive actual-bill reconciliation storage and explicit percentage-component bases.
-- No existing records are updated or deleted.
ALTER TABLE "TariffComponent" ADD COLUMN "explicitBaseAmount" DECIMAL(14,6);

CREATE TABLE "ElectricityBillReconciliation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "tariffId" TEXT,
  "billingPeriodStart" TIMESTAMP(3) NOT NULL,
  "billingPeriodEnd" TIMESTAMP(3) NOT NULL,
  "currency" TEXT NOT NULL,
  "actualBillAmount" DECIMAL(14,2) NOT NULL,
  "actualEnergy" DECIMAL(14,4),
  "actualEnergyUnit" TEXT,
  "actualChargesJson" JSONB,
  "sourceReference" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ElectricityBillReconciliation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ElectricityBillReconciliation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ElectricityBillReconciliation_organizationId_billingPeriodStart_billingPeriodEnd_idx" ON "ElectricityBillReconciliation"("organizationId", "billingPeriodStart", "billingPeriodEnd");
CREATE INDEX "ElectricityBillReconciliation_organizationId_tariffId_idx" ON "ElectricityBillReconciliation"("organizationId", "tariffId");
