-- Additive tariff configuration extensions. Existing tariff and usage rows are preserved.
ALTER TABLE "ElectricityTariff"
  ADD COLUMN "energyUnit" TEXT NOT NULL DEFAULT 'KWH',
  ADD COLUMN "slabCalculation" TEXT NOT NULL DEFAULT 'PROGRESSIVE',
  ADD COLUMN "connectionScope" TEXT NOT NULL DEFAULT 'DEFAULT',
  ADD COLUMN "demandChargeBasis" TEXT,
  ADD COLUMN "demandBillingFrequency" TEXT,
  ADD COLUMN "contractedDemandKw" DECIMAL(12,4),
  ADD COLUMN "contractedDemandKva" DECIMAL(12,4),
  ADD COLUMN "minimumBillingDemand" DECIMAL(12,4),
  ADD COLUMN "minimumBillingDemandUnit" TEXT,
  ADD COLUMN "fixedChargeBasis" TEXT,
  ADD COLUMN "fixedBillingFrequency" TEXT;
ALTER TABLE "ElectricityTariff" ADD COLUMN "demandChargeRate" DECIMAL(12,6);

ALTER TABLE "TariffPeriod"
  ADD COLUMN "adjustmentType" TEXT NOT NULL DEFAULT 'ABSOLUTE',
  ADD COLUMN "energyUnit" TEXT NOT NULL DEFAULT 'KWH',
  ADD COLUMN "applicableDaysJson" JSONB,
  ADD COLUMN "season" TEXT,
  ADD COLUMN "effectiveFrom" TIMESTAMP(3),
  ADD COLUMN "effectiveTo" TIMESTAMP(3);

ALTER TABLE "TariffSlab"
  ADD COLUMN "energyUnit" TEXT NOT NULL DEFAULT 'KWH',
  ADD COLUMN "billingCycle" TEXT,
  ADD COLUMN "progressive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "effectiveFrom" TIMESTAMP(3),
  ADD COLUMN "effectiveTo" TIMESTAMP(3);

CREATE TABLE "TariffComponent" (
  "id" TEXT NOT NULL,
  "tariffId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "calculationType" TEXT NOT NULL,
  "calculationBasis" TEXT NOT NULL,
  "rate" DECIMAL(14,6) NOT NULL,
  "energyUnit" TEXT,
  "billingFrequency" TEXT,
  "effectiveFrom" TIMESTAMP(3),
  "effectiveTo" TIMESTAMP(3),
  "mandatory" BOOLEAN NOT NULL DEFAULT false,
  "classification" TEXT NOT NULL DEFAULT 'SURCHARGE',
  "includeInEstimatedTotal" BOOLEAN NOT NULL DEFAULT false,
  "sourceReference" TEXT,
  "notes" TEXT,
  CONSTRAINT "TariffComponent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TariffComponent_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "ElectricityTariff"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "TariffComponent_tariffId_effectiveFrom_effectiveTo_idx" ON "TariffComponent"("tariffId", "effectiveFrom", "effectiveTo");
CREATE INDEX "ElectricityTariff_org_scope_status_effective_idx" ON "ElectricityTariff"("organizationId", "providerName", "consumerCategory", "connectionScope", "status", "effectiveFrom", "effectiveTo");

