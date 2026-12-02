CREATE TABLE "WeatherObservation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "importFileId" TEXT NOT NULL,
    "stationId" TEXT,
    "sourceKey" TEXT NOT NULL,
    "variable" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "sourceLocalTimestamp" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "rawValue" TEXT NOT NULL,
    "rawUnit" TEXT NOT NULL,
    "normalizedValue" DOUBLE PRECISION NOT NULL,
    "normalizedUnit" TEXT NOT NULL,
    "qualityStatus" TEXT NOT NULL DEFAULT 'VALIDATED',
    "sourceRow" INTEGER NOT NULL,
    "provenanceJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WeatherObservation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WeatherObservation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WeatherObservation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "DataImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WeatherObservation_importFileId_fkey" FOREIGN KEY ("importFileId") REFERENCES "ImportFile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "WeatherObservation_organizationId_sourceKey_timestamp_variable_key" ON "WeatherObservation"("organizationId", "sourceKey", "timestamp", "variable");
CREATE INDEX "WeatherObservation_organizationId_timestamp_idx" ON "WeatherObservation"("organizationId", "timestamp");
CREATE INDEX "WeatherObservation_organizationId_stationId_timestamp_idx" ON "WeatherObservation"("organizationId", "stationId", "timestamp");
CREATE INDEX "WeatherObservation_batchId_idx" ON "WeatherObservation"("batchId");
CREATE INDEX "WeatherObservation_importFileId_idx" ON "WeatherObservation"("importFileId");
CREATE INDEX "WeatherObservation_organizationId_variable_timestamp_idx" ON "WeatherObservation"("organizationId", "variable", "timestamp");
