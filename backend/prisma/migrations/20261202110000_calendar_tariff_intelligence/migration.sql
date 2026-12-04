-- Additive campus calendar and tariff configuration support.
-- This migration intentionally does not update or delete existing records.

CREATE TABLE "DailyAcademicCalendarRecord" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "calendarDate" DATE NOT NULL,
  "workingDay" INTEGER NOT NULL,
  "activityCode" TEXT NOT NULL,
  "sourceFilename" TEXT NOT NULL,
  "sourceTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "sourceRow" INTEGER NOT NULL,
  "importBatchId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DailyAcademicCalendarRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DailyAcademicCalendarRecord_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DailyAcademicCalendarRecord_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "DataImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "DailyAcademicCalendarRecord_workingDay_check" CHECK ("workingDay" IN (0, 1)),
  CONSTRAINT "DailyAcademicCalendarRecord_activityCode_check" CHECK ("activityCode" IN ('H', 'L'))
);
CREATE UNIQUE INDEX "DailyAcademicCalendarRecord_organizationId_calendarDate_key" ON "DailyAcademicCalendarRecord"("organizationId", "calendarDate");
CREATE INDEX "DailyCalendar_org_working_date_idx" ON "DailyAcademicCalendarRecord"("organizationId", "workingDay", "calendarDate");
CREATE INDEX "DailyCalendar_org_activity_date_idx" ON "DailyAcademicCalendarRecord"("organizationId", "activityCode", "calendarDate");
CREATE INDEX "DailyAcademicCalendarRecord_importBatchId_idx" ON "DailyAcademicCalendarRecord"("importBatchId");

ALTER TABLE "ElectricityTariff"
  ALTER COLUMN "effectiveFrom" DROP NOT NULL,
  ALTER COLUMN "pricePerKwh" DROP NOT NULL,
  ALTER COLUMN "fixedCharge" DROP NOT NULL,
  ADD COLUMN "providerName" TEXT,
  ADD COLUMN "consumerCategory" TEXT,
  ADD COLUMN "currency" TEXT,
  ADD COLUMN "billingCycle" TEXT,
  ADD COLUMN "timezone" TEXT,
  ADD COLUMN "electricityDutyPercent" DECIMAL(8,5),
  ADD COLUMN "fuelAdjustmentPerKwh" DECIMAL(12,6),
  ADD COLUMN "surchargePerKwh" DECIMAL(12,6),
  ADD COLUMN "sanctionedDemandKw" DECIMAL(12,4),
  ADD COLUMN "powerFactorThreshold" DOUBLE PRECISION,
  ADD COLUMN "powerFactorAdjustmentPerKwh" DECIMAL(12,6),
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE';

CREATE TABLE "TariffSlab" (
  "id" TEXT NOT NULL,
  "tariffId" TEXT NOT NULL,
  "lowerKwh" DOUBLE PRECISION NOT NULL,
  "upperKwh" DOUBLE PRECISION,
  "pricePerKwh" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "TariffSlab_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TariffSlab_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "ElectricityTariff"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TariffSlab_valid_range_check" CHECK ("lowerKwh" >= 0 AND ("upperKwh" IS NULL OR "upperKwh" > "lowerKwh")),
  CONSTRAINT "TariffSlab_nonnegative_rate_check" CHECK ("pricePerKwh" >= 0)
);
CREATE INDEX "TariffSlab_tariffId_lowerKwh_idx" ON "TariffSlab"("tariffId", "lowerKwh");
