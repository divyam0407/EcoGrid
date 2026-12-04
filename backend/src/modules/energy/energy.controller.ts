import { Request, Response } from 'express';
import { prisma, config } from '../../config';
import csvParser from 'csv-parser';
import { Readable } from 'stream';
import { calculateCoveredEnergyCost } from './tariff-cost';
import { calculateCycleCharges, compareActualBill, localDateToUtc, localMonthBounds } from './tariff-calculation';
import { Prisma } from '@prisma/client';

const DEMO_ORGANIZATION_ID = 'a1000000-0000-4000-8000-000000000001';
const TELEMETRY_SOURCE = 'SIMULATED_LIVE_TELEMETRY';
const CAMPUS_TIMEZONE = 'Asia/Kolkata';


function telemetryDisabled(res: Response) {
  return res.status(404).json({ error: 'Simulated telemetry is disabled for this environment.' });
}

export const getTelemetryStatus = async (req: Request, res: Response) => {
  if (!config.demoTelemetryEnabled || config.nodeEnv === 'production' || req.user?.organizationId !== DEMO_ORGANIZATION_ID) return telemetryDisabled(res);
  try {
    const organizationId = req.user!.organizationId;
    const [organization, meters, latestReading, recentReadings] = await Promise.all([
      prisma.organization.findFirst({ where: { id: organizationId, tier: 'DEMO_SANDBOX' }, select: { timezone: true } }),
      prisma.meter.findMany({ where: { organizationId, dataSource: 'SYNTHETIC_DEMO', status: 'ACTIVE' }, select: { id: true, meterName: true, buildingId: true, building: { select: { name: true } } }, orderBy: { meterName: 'asc' } }),
      prisma.energyReading.findFirst({ where: { organizationId, dataSource: 'SYNTHETIC_DEMO' }, orderBy: { timestamp: 'desc' }, select: { timestamp: true } }),
      prisma.energyReading.findMany({
        where: { organizationId, dataSource: 'SYNTHETIC_DEMO', source: TELEMETRY_SOURCE },
        orderBy: { timestamp: 'desc' }, take: 100,
        include: { meter: { select: { id: true, meterName: true, building: { select: { name: true } } } } },
      }),
    ]);
    if (!organization || organization.timezone !== CAMPUS_TIMEZONE) return res.status(409).json({ error: 'The demo campus timezone must be corrected before live telemetry is enabled.' });
    const selectedMeterId = typeof req.query.meterId === 'string' ? req.query.meterId : undefined;
    const historicalMeter = selectedMeterId ? meters.find((meter) => meter.id === selectedMeterId) : meters[0];
    if (selectedMeterId && !historicalMeter) return res.status(404).json({ error: 'Meter not found in this organization.' });
    const historicalReadings = historicalMeter ? await prisma.energyReading.findMany({ where: { organizationId, meterId: historicalMeter.id, dataSource: 'SYNTHETIC_DEMO', source: { not: TELEMETRY_SOURCE } }, orderBy: { timestamp: 'desc' }, take: 168, select: { timestamp: true, consumptionKwh: true, powerKw: true } }) : [];
    return res.json({ enabled: true, synthetic: true, timezone: organization.timezone, intervalMinutes: 60,
      meters, latestCampusTimestamp: latestReading?.timestamp || null,
      lastIngestedAt: recentReadings[0]?.createdAt || null,
      historicalReadings: historicalReadings.reverse(),
      recentReadings: recentReadings.reverse().map((reading) => ({ timestamp: reading.timestamp, consumptionKwh: reading.consumptionKwh, powerKw: reading.powerKw, meterId: reading.meterId, meterName: reading.meter.meterName, buildingName: reading.meter.building.name, qualityStatus: reading.qualityStatus, source: reading.source })),
    });
  } catch { return res.status(500).json({ error: 'Telemetry status could not be loaded.' }); }
};

export const ingestTelemetry = async (req: Request, res: Response) => {
  if (!config.demoTelemetryEnabled || config.nodeEnv === 'production' || req.user?.organizationId !== DEMO_ORGANIZATION_ID) return telemetryDisabled(res);
  const submitted = req.body?.readings;
  if (!Array.isArray(submitted) || submitted.length < 1 || submitted.length > 10) {
    return res.status(400).json({ error: 'Submit between 1 and 10 interval readings.' });
  }
  const normalized: Array<{ meterId: string; timestamp: Date; valueKwh: number; rawReading: number; rawUnit: string }> = [];
  const keys = new Set<string>();
  for (const [index, item] of submitted.entries()) {
    const rawTimestamp = typeof item?.timestamp === 'string' ? item.timestamp : '';
    const meterId = typeof item?.meterId === 'string' ? item.meterId.trim() : '';
    const measurementType = item?.measurementType;
    const unit = typeof item?.unit === 'string' ? item.unit.trim() : '';
    const rawReading = item?.value;
    const timestamp = new Date(rawTimestamp);
    const timestampPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
    const canonicalTimestamp = Number.isFinite(timestamp.getTime())
      ? (rawTimestamp.includes('.') ? timestamp.toISOString() : timestamp.toISOString().replace('.000Z', 'Z'))
      : '';
    if (!meterId || measurementType !== 'INTERVAL_ENERGY' || !timestampPattern.test(rawTimestamp) || canonicalTimestamp !== rawTimestamp) {
      return res.status(400).json({ error: `Reading ${index + 1} must include a meter ID, UTC timestamp ending in Z and measurementType INTERVAL_ENERGY.` });
    }
    if (typeof rawReading !== 'number' || !Number.isFinite(rawReading) || rawReading < 0 || rawReading > 50000) {
      return res.status(400).json({ error: `Reading ${index + 1} must have a finite, non-negative interval value no greater than 50000.` });
    }
    const factors: Record<string, number> = { kWh: 1, Wh: 0.001, MWh: 1000 };
    if (!Object.prototype.hasOwnProperty.call(factors, unit)) return res.status(400).json({ error: `Reading ${index + 1} has an unsupported energy unit. Use kWh, Wh or MWh.` });
    if (rawReading * factors[unit] > 50000) return res.status(400).json({ error: `Reading ${index + 1} exceeds the normalized 50000 kWh interval limit.` });
    const key = `${meterId}:${timestamp.toISOString()}`;
    if (keys.has(key)) return res.status(400).json({ error: 'A request cannot contain duplicate meter and timestamp pairs.' });
    keys.add(key);
    normalized.push({ meterId, timestamp, valueKwh: rawReading * factors[unit], rawReading, rawUnit: unit });
  }
  try {
    const organizationId = req.user!.organizationId;
    const result = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findFirst({ where: { id: organizationId, tier: 'DEMO_SANDBOX', timezone: CAMPUS_TIMEZONE }, select: { id: true } });
      if (!organization) throw Object.assign(new Error('Live telemetry requires the configured ABC University demo organization.'), { status: 403 });
      const meters = await tx.meter.findMany({ where: { id: { in: normalized.map((r) => r.meterId) }, organizationId, dataSource: 'SYNTHETIC_DEMO', status: 'ACTIVE' }, select: { id: true, buildingId: true } });
      if (meters.length !== new Set(normalized.map((r) => r.meterId)).size) throw Object.assign(new Error('One or more meters are not active synthetic-demo meters in this organization.'), { status: 403 });
      const byMeter = new Map(meters.map((meter) => [meter.id, meter]));
      const existing = await tx.energyReading.findMany({ where: { organizationId, OR: normalized.map(({ meterId, timestamp }) => ({ meterId, timestamp })) }, select: { meterId: true, timestamp: true, source: true } });
      const existingKeys = new Map(existing.map((row) => [`${row.meterId}:${row.timestamp.toISOString()}`, row.source]));
      if (existing.some((row) => row.source !== TELEMETRY_SOURCE)) throw Object.assign(new Error('A reading already exists for this meter and timestamp from another source.'), { status: 409 });
      const newRecords = normalized.filter((row) => !existingKeys.has(`${row.meterId}:${row.timestamp.toISOString()}`));
      const inserted = await tx.energyReading.createMany({ skipDuplicates: true, data: newRecords.map((row) => {
        const meter = byMeter.get(row.meterId)!;
        return { organizationId, buildingId: meter.buildingId, meterId: row.meterId, timestamp: row.timestamp,
          sourceLocalTime: (() => { const parts = new Intl.DateTimeFormat('en-US', { timeZone: CAMPUS_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(row.timestamp); const get = (type: string) => parts.find((part) => part.type === type)?.value || ''; return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}+05:30`; })(),
          consumptionKwh: row.valueKwh, powerKw: row.valueKwh, rawReading: row.rawReading, rawUnit: row.rawUnit,
          intervalMinutes: 60, dataSource: 'SYNTHETIC_DEMO', source: TELEMETRY_SOURCE, qualityStatus: 'MEASURED' };
      }) });
      return { insertedCount: inserted.count, duplicateCount: normalized.length - inserted.count, timezone: CAMPUS_TIMEZONE };
    }, { maxWait: 10000, timeout: 20000 });
    return res.status(result.insertedCount ? 201 : 200).json({ success: true, synthetic: true, ...result });
  } catch (error: any) {
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'Telemetry could not be persisted.' });
  }
};

export const previewCsv = async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No CSV file provided.' });
    }

    const results: any[] = [];
    const stream = Readable.from(req.file.buffer.toString('utf-8'));

    stream
      .pipe(csvParser())
      .on('data', (data) => {
        if (results.length < 10) {
          results.push(data);
        }
      })
      .on('end', () => {
        const headers = results.length > 0 ? Object.keys(results[0]) : [];
        return res.json({
          headers,
          previewRows: results,
          detectedRowCount: results.length,
          suggestedMappings: {
            timestamp: headers.find((h) => /time|date|timestamp/i.test(h)) || headers[0],
            consumptionKwh: headers.find((h) => /kwh|consumption|energy/i.test(h)) || headers[1],
            powerKw: headers.find((h) => /kw|power|demand/i.test(h)),
            buildingName: headers.find((h) => /building|facility|block/i.test(h)),
            meterName: headers.find((h) => /meter|feeder/i.test(h)),
            roomNumber: headers.find((h) => /room|lab/i.test(h)),
          },
        });
      })
      .on('error', (err) => {
        return res.status(400).json({ error: 'Failed to parse CSV file: ' + err.message });
      });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const uploadEnergyCsv = async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No CSV file uploaded.' });
    }

    const orgId = req.user?.organizationId!;
    const defaultBuildingId = req.body.defaultBuildingId;
    const mapping = req.body.mapping ? JSON.parse(req.body.mapping) : {};

    const timeCol = mapping.timestamp || 'timestamp';
    const kwhCol = mapping.consumptionKwh || 'consumption_kwh';
    const kwCol = mapping.powerKw || 'power_kw';
    const buildingCol = mapping.buildingName || 'building';
    const meterCol = mapping.meterName || 'meter';
    const roomCol = mapping.roomNumber || 'room';

    const rows: any[] = [];
    const errors: any[] = [];
    const stream = Readable.from(req.file.buffer.toString('utf-8'));

    // Cache existing buildings and meters for the organization
    const orgBuildings = await prisma.building.findMany({ where: { organizationId: orgId } });
    const bldgMap = new Map<string, string>();
    orgBuildings.forEach((b) => {
      bldgMap.set(b.name.toLowerCase().trim(), b.id);
      bldgMap.set(b.id, b.id);
    });

    const orgMeters = await prisma.meter.findMany({ where: { organizationId: orgId } });
    const meterMap = new Map<string, string>();
    orgMeters.forEach((m) => {
      meterMap.set(m.meterName.toLowerCase().trim(), m.id);
      meterMap.set(m.id, m.id);
    });

    let defaultMeterId = orgMeters[0]?.id;
    if (!defaultMeterId && orgBuildings[0]) {
      const createdMeter = await prisma.meter.create({
        data: {
          organizationId: orgId,
          buildingId: orgBuildings[0].id,
          meterName: 'Main Feeder 1',
          meterType: 'MAIN_FEEDER',
        },
      });
      defaultMeterId = createdMeter.id;
    }

    await new Promise((resolve, reject) => {
      stream
        .pipe(csvParser())
        .on('data', (row) => rows.push(row))
        .on('end', resolve)
        .on('error', reject);
    });

    const validReadings: any[] = [];
    const seenTimestamps = new Set<string>();

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const rawTime = r[timeCol] || r['Timestamp'] || r['time'] || r['Date'];
      const rawKwh = r[kwhCol] || r['Consumption kWh'] || r['kwh'] || r['consumption'];
      const rawKw = r[kwCol] || r['Power kW'] || r['kw'] || r['power'];
      const bldgVal = (r[buildingCol] || r['Building'] || '').toLowerCase().trim();
      const meterVal = (r[meterCol] || r['Meter'] || '').toLowerCase().trim();

      if (!rawTime) {
        errors.push({ row: i + 2, reason: 'Missing timestamp.' });
        continue;
      }

      const parsedDate = new Date(rawTime);
      if (isNaN(parsedDate.getTime())) {
        errors.push({ row: i + 2, reason: `Invalid timestamp format: "${rawTime}"` });
        continue;
      }

      const kwh = parseFloat(rawKwh);
      if (isNaN(kwh)) {
        errors.push({ row: i + 2, reason: `Invalid numeric value for consumption: "${rawKwh}"` });
        continue;
      }

      if (kwh < 0) {
        errors.push({ row: i + 2, reason: `Negative consumption not allowed: ${kwh} kWh` });
        continue;
      }

      if (kwh > 50000) {
        errors.push({ row: i + 2, reason: `Physically impossible consumption reading: ${kwh} kWh` });
        continue;
      }

      // Check duplicates
      const bldgId = bldgMap.get(bldgVal) || defaultBuildingId || orgBuildings[0]?.id;
      if (!bldgId) {
        errors.push({ row: i + 2, reason: `Referenced building "${r[buildingCol]}" does not exist.` });
        continue;
      }

      const meterId = meterMap.get(meterVal) || defaultMeterId;
      const key = `${meterId}_${parsedDate.toISOString()}`;
      if (seenTimestamps.has(key)) {
        errors.push({ row: i + 2, reason: `Duplicate reading for meter at ${parsedDate.toISOString()}` });
        continue;
      }
      seenTimestamps.add(key);

      validReadings.push({
        organizationId: orgId,
        buildingId: bldgId,
        meterId,
        timestamp: parsedDate,
        consumptionKwh: kwh,
        powerKw: rawKw ? parseFloat(rawKw) : kwh,
        source: 'CSV_UPLOAD',
        qualityStatus: 'VALIDATED',
      });
    }

    // Batch insert valid readings
    let insertedCount = 0;
    if (validReadings.length > 0) {
      // Chunk in blocks of 500
      for (let c = 0; c < validReadings.length; c += 500) {
        const chunk = validReadings.slice(c, c + 500);
        const res = await prisma.energyReading.createMany({
          data: chunk,
        });
        insertedCount += res.count;
      }
    }

    return res.json({
      success: true,
      totalRowsProcessed: rows.length,
      importedCount: insertedCount,
      errorCount: errors.length,
      errors: errors.slice(0, 50),
    });
  } catch (error: any) {
    console.error('CSV import error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const getEnergyReadings = async (req: Request, res: Response) => {
  try {
    const orgId = req.user?.organizationId!;
    const { buildingId, meterId, roomId, startDate, endDate, limit, dataSource } = req.query;

    const where: any = { organizationId: orgId };
    if (buildingId) where.buildingId = String(buildingId);
    if (meterId) where.meterId = String(meterId);
    if (roomId) where.roomId = String(roomId);
    if (dataSource && dataSource !== 'all') where.dataSource = String(dataSource);

    if (startDate || endDate) {
      where.timestamp = {};
      if (startDate) where.timestamp.gte = new Date(String(startDate));
      if (endDate) where.timestamp.lte = new Date(String(endDate));
    }

    const requestedLimit = limit ? parseInt(String(limit), 10) : 500;
    const requestedSkip = req.query.skip ? parseInt(String(req.query.skip), 10) : 0;
    const take = Number.isFinite(requestedLimit) ? Math.min(1000, Math.max(1, requestedLimit)) : 500;
    const skip = Number.isFinite(requestedSkip) ? Math.min(2_147_483_647, Math.max(0, requestedSkip)) : 0;
    const [readings, total] = await Promise.all([
      prisma.energyReading.findMany({
        where,
        orderBy: { timestamp: 'asc' },
        skip,
        take,
        include: {
          building: { select: { id: true, name: true } },
          meter: { select: { id: true, meterName: true } },
          room: { select: { id: true, roomNumber: true } },
        },
      }),
      prisma.energyReading.count({ where }),
    ]);

    return res.json({ count: readings.length, total, skip, limit: take, readings });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const getEnergySources = async (req: Request, res: Response) => {
  try {
    const organizationId = req.user!.organizationId;
    const sources = await prisma.energyReading.findMany({
      where: { organizationId },
      distinct: ['dataSource'],
      select: { dataSource: true },
      orderBy: { dataSource: 'asc' },
    });
    return res.json({ sources: sources.map((item) => item.dataSource) });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const getElectricityBills = async (req: Request, res: Response) => {
  const organizationId = req.user?.organizationId;
  if (!organizationId) return res.status(400).json({ error: 'Authenticated organization context is required.' });
  try {
    const bills = await prisma.electricityBillReconciliation.findMany({ where: { organizationId }, orderBy: [{ billingPeriodEnd: 'desc' }, { createdAt: 'desc' }], take: 50 });
    return res.json({ bills });
  } catch (error: any) { return res.status(error?.code === 'P2021' ? 503 : 500).json({ error: error?.code === 'P2021' ? 'Bill reconciliation storage is not available until its reviewed migration is deployed.' : 'Electricity bill reconciliation records could not be loaded.' }); }
};

export const createElectricityBill = async (req: Request, res: Response) => {
  const organizationId = req.user?.organizationId;
  if (!organizationId) return res.status(400).json({ error: 'Authenticated organization context is required.' });
  try {
    const startText = String(req.body?.billingPeriodStart || ''); const endText = String(req.body?.billingPeriodEnd || '');
    const validDate = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    if (!validDate(startText) || !validDate(endText)) return res.status(400).json({ error: 'Billing period dates must be valid calendar dates in YYYY-MM-DD format.' });
    const organization = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true } });
    const timezone = organization?.timezone || 'UTC';
    const start = /^\d{4}-\d\d-\d\d$/.test(startText) ? localDateToUtc(startText, timezone) : new Date('invalid');
    const [endYear, endMonth, endDay] = endText.split('-').map(Number);
    const nextDayText = Number.isFinite(endYear) && Number.isFinite(endMonth) && Number.isFinite(endDay) ? new Date(Date.UTC(endYear, endMonth - 1, endDay + 1)).toISOString().slice(0, 10) : '';
    const end = /^\d{4}-\d\d-\d\d$/.test(endText) ? new Date(localDateToUtc(nextDayText, timezone).getTime() - 1) : new Date('invalid');
    const amount = Number(req.body?.actualBillAmount);
    const energy = req.body?.actualEnergy === '' || req.body?.actualEnergy == null ? null : Number(req.body.actualEnergy);
    const currency = String(req.body?.currency || '').toUpperCase();
    const unit = req.body?.actualEnergyUnit || null;
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return res.status(400).json({ error: 'Billing period start and end must form a valid increasing date range.' });
    if (!Number.isFinite(amount) || amount < 0 || !/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'Actual bill amount must be non-negative and currency must be a three-letter code.' });
    if (energy !== null && (!Number.isFinite(energy) || energy < 0 || !['KWH','KVAH','MWH'].includes(unit))) return res.status(400).json({ error: 'Actual billed energy must be non-negative and include KWH, KVAH or MWH units.' });
    if (energy === null && unit !== null) return res.status(400).json({ error: 'An actual energy unit requires an actual energy value.' });
    const actualCharges = req.body?.actualCharges;
    if (actualCharges != null && (typeof actualCharges !== 'object' || Array.isArray(actualCharges))) return res.status(400).json({ error: 'Actual charge breakdown must be an object.' });
    const bill = await prisma.electricityBillReconciliation.create({ data: { organizationId, billingPeriodStart: start, billingPeriodEnd: end, currency, actualBillAmount: amount, actualEnergy: energy, actualEnergyUnit: unit, actualChargesJson: actualCharges, sourceReference: req.body?.sourceReference ? String(req.body.sourceReference).slice(0, 500) : null, notes: req.body?.notes ? String(req.body.notes).slice(0, 2000) : null } });
    return res.status(201).json({ bill });
  } catch (error: any) { return res.status(error?.code === 'P2021' ? 503 : 500).json({ error: error?.code === 'P2021' ? 'Bill reconciliation storage is not available until its reviewed migration is deployed.' : 'Electricity bill reconciliation could not be saved.' }); }
};

export const getEnergySummary = async (req: Request, res: Response) => {
  try {
    const orgId = req.user?.organizationId!;
    const { buildingId, days, dataSource } = req.query;

    const requestedDays = days ? String(days) : '30';
    const dayCount = requestedDays === 'all' ? null : Math.max(1, parseInt(requestedDays, 10) || 30);
    const sinceDate = dayCount === null ? null : new Date(Date.now() - dayCount * 24 * 60 * 60 * 1000);

    const where: any = {
      organizationId: orgId,
      ...(sinceDate ? { timestamp: { gte: sinceDate } } : {}),
    };
    if (buildingId) where.buildingId = String(buildingId);
    if (dataSource && dataSource !== 'all') where.dataSource = String(dataSource);

    // Aggregate core totals in PostgreSQL and stream the per-interval tariff
    // calculation in bounded pages. This keeps all-time dashboard queries from
    // materializing every reading and a second per-reading cost result at once.
    const sqlFilters = [Prisma.sql`"organizationId" = ${orgId}`];
    if (sinceDate) sqlFilters.push(Prisma.sql`"timestamp" >= ${sinceDate}`);
    if (buildingId) sqlFilters.push(Prisma.sql`"buildingId" = ${String(buildingId)}`);
    if (dataSource && dataSource !== 'all') sqlFilters.push(Prisma.sql`"dataSource" = ${String(dataSource)}`);
    const [statsRows, organization, meterMetadata, buildingMetadata, actualBills] = await Promise.all([
      prisma.$queryRaw<Array<{ rowCount: number; totalKwh: number; peakKw: number; firstTimestamp: Date | null; lastTimestamp: Date | null }>>(Prisma.sql`
        SELECT COUNT(*)::int AS "rowCount", COALESCE(SUM("consumptionKwh"), 0)::float8 AS "totalKwh",
          COALESCE(MAX(COALESCE("powerKw", "consumptionKwh" * 60.0 / NULLIF("intervalMinutes", 0))), 0)::float8 AS "peakKw",
          MIN("timestamp") AS "firstTimestamp", MAX("timestamp") AS "lastTimestamp"
        FROM "EnergyReading" WHERE ${Prisma.join(sqlFilters, ' AND ')}
      `),
      prisma.organization.findUnique({ where: { id: orgId }, select: { currency: true, timezone: true } }),
      prisma.meter.findMany({ where: { organizationId: orgId }, select: { id: true, meterName: true, meterType: true } }),
      prisma.building.findMany({ where: { organizationId: orgId }, select: { id: true, name: true } }),
      buildingId || (dataSource && dataSource !== 'all') ? Promise.resolve([]) : prisma.electricityBillReconciliation.findMany({ where: { organizationId: orgId, ...(sinceDate ? { billingPeriodEnd: { gte: sinceDate } } : {}), billingPeriodStart: { lte: new Date() } }, orderBy: { billingPeriodEnd: 'desc' }, take: 100 }).catch((error: any) => { if (error?.code === 'P2021') return []; throw error; }),
    ]);
    const stats = statsRows[0] || { rowCount: 0, totalKwh: 0, peakKw: 0, firstTimestamp: null, lastTimestamp: null };
    const metersById = new Map(meterMetadata.map(m => [m.id, m]));
    const buildingsById = new Map(buildingMetadata.map(b => [b.id, b]));

    const tariffs = await prisma.electricityTariff.findMany({ where: { organizationId: orgId, status: 'ACTIVE', ...(stats.lastTimestamp ? { effectiveFrom: { lte: stats.lastTimestamp }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: stats.firstTimestamp! } }] } : {}) }, include: { periods: true, components: true }, orderBy: { effectiveFrom: 'desc' } });
    const includeSolar = !dataSource || dataSource === 'all' || dataSource === 'SYNTHETIC_DEMO';
    const solarRows = includeSolar ? await prisma.$queryRaw<Array<{ totalSolarKwh: number }>>(Prisma.sql`
      SELECT COALESCE(SUM(s."generationKwh"), 0)::float8 AS "totalSolarKwh"
      FROM "SolarReading" s JOIN "SolarInstallation" i ON i."id" = s."installationId"
      WHERE s."organizationId" = ${orgId}
        ${sinceDate ? Prisma.sql`AND s."timestamp" >= ${sinceDate}` : Prisma.empty}
        ${buildingId ? Prisma.sql`AND i."buildingId" = ${String(buildingId)}` : Prisma.empty}
    `) : [{ totalSolarKwh: 0 }];
    const totalSolarKwh = Number(solarRows[0]?.totalSolarKwh || 0);

    const meterCosts = new Map<string, any>(); const dailyCosts = new Map<string, any>(); const monthlyCosts = new Map<string, any>(); const billingBuckets = new Map<string, any>(); const lastByMeter = new Map<string, { timestamp: Date; month: string }>(); const hourlyCosts = new Map<number, number>(); const costCurrencies = new Set<string>();
    const costFormatters = new Map<string, Intl.DateTimeFormat>();
    let totalExpenditure = 0; let estimatedNonEnergyTotal = 0; let coveredReadings = 0; let unavailableReadings = 0;
    const allocation = 'Energy cost is an estimate from the interval timestamp. For I-BLEND bucket-start intervals, any configured time-of-use boundary or timezone offset transition inside the interval is left unpriced; other sources use the stored timestamp as their representative rate instant.';
    let cursor: { timestamp: Date; id: string } | null = null;
    const pageSize = 5000;
    while (true) {
      const pageWhere = cursor ? { ...where, OR: [{ timestamp: { gt: cursor.timestamp } }, { timestamp: cursor.timestamp, id: { gt: cursor.id } }] } : where;
      const readings = await prisma.energyReading.findMany({
        where: pageWhere, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }], take: pageSize,
        select: { id: true, timestamp: true, consumptionKwh: true, powerKw: true, intervalMinutes: true, dataSource: true, meterId: true, buildingId: true },
      });
      if (!readings.length) break;
      const pageCost = organization ? calculateCoveredEnergyCost(readings, tariffs, organization.timezone, { collectItems: false, onItem: (reading, item) => {
      const meterKey = reading.meterId; const meterInfo = metersById.get(meterKey); const buildingInfo = buildingsById.get(reading.buildingId); const meter = meterCosts.get(meterKey) || { meterId: meterKey, meterName: meterInfo?.meterName || meterKey, meterType: meterInfo?.meterType || '', buildingId: reading.buildingId, buildingName: buildingInfo?.name || reading.buildingId, cost: 0, energyKwh: 0, currency: null, coveredReadings: 0, unavailableReadings: 0 };
      meter.energyKwh += Number(reading.consumptionKwh || 0);
      const tz = item?.tariffTimezone || organization?.timezone || 'UTC'; let formatter = costFormatters.get(tz); if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }); costFormatters.set(tz, formatter); }
      const parts = Object.fromEntries(formatter.formatToParts(reading.timestamp).map(p => [p.type, p.value])); const date = `${parts.year}-${parts.month}-${parts.day}`; const month = date.slice(0, 7); const hour = Number(parts.hour);
      const dailyKey = `${meterKey}|${date}`; const monthlyKey = `${meterKey}|${month}`;
      const bucket = billingBuckets.get(monthlyKey) || { meterId: meterKey, meterName: meter.meterName, meterType: meter.meterType, buildingId: meter.buildingId, buildingName: meter.buildingName, month, energyKwh: 0, count: 0, first: null as Date | null, last: null as Date | null, minInterval: Infinity, maxGapMs: 0, gapCheck: true };
      const intervalMs = Number(reading.intervalMinutes || 0) * 60000; const prior = lastByMeter.get(meterKey);
      if (prior?.month === month) { const gap = reading.timestamp.getTime() - prior.timestamp.getTime(); if (gap <= 0) bucket.gapCheck = false; bucket.maxGapMs = Math.max(bucket.maxGapMs, gap); }
      bucket.energyKwh += Number(reading.consumptionKwh || 0); bucket.count++; bucket.minInterval = Math.min(bucket.minInterval, intervalMs || Infinity); bucket.first = bucket.first || reading.timestamp; bucket.last = reading.timestamp;
      billingBuckets.set(monthlyKey, bucket); lastByMeter.set(meterKey, { timestamp: reading.timestamp, month });
      const daily = dailyCosts.get(dailyKey) || { meterId: meterKey, meterName: meter.meterName, buildingId: meter.buildingId, buildingName: meter.buildingName, currency: null, date, cost: 0, readingCount: 0, unavailableReadings: 0 };
      const monthly = monthlyCosts.get(monthlyKey) || { meterId: meterKey, meterName: meter.meterName, buildingId: meter.buildingId, buildingName: meter.buildingName, currency: null, month, cost: 0, readingCount: 0, unavailableReadings: 0 };
      if (item?.cost === null || item?.cost === undefined) { meter.unavailableReadings++; daily.unavailableReadings++; monthly.unavailableReadings++; }
      else {
        meter.cost += item.cost; meter.coveredReadings++; meter.currency = item.currency || organization?.currency || null; if (meter.currency) costCurrencies.add(meter.currency);
        daily.cost += item.cost; daily.readingCount++; daily.currency = meter.currency;
        monthly.cost += item.cost; monthly.readingCount++; monthly.currency = meter.currency;
        hourlyCosts.set(hour, (hourlyCosts.get(hour) || 0) + item.cost);
      }
      dailyCosts.set(dailyKey, daily); monthlyCosts.set(monthlyKey, monthly);
      meterCosts.set(meterKey, meter);
      } }) : { total: 0, coveredReadings: 0, unavailableReadings: readings.length, complete: false, items: [], allocation };
      totalExpenditure += pageCost.total; coveredReadings += pageCost.coveredReadings; unavailableReadings += pageCost.unavailableReadings;
      const last = readings[readings.length - 1]; cursor = { timestamp: last.timestamp, id: last.id };
      if (readings.length < pageSize) break;
    }
    const cycleBreakdown: any[] = [];
    const connectionScopeUnambiguous = meterCosts.size === 1;
    for (const [key, bucket] of billingBuckets) {
      const bounds = localMonthBounds(bucket.month, organization?.timezone || 'UTC');
      const matchingTariffs = tariffs.filter(t => t.effectiveFrom && t.effectiveFrom <= (bucket.last || bounds.to) && (!t.effectiveTo || t.effectiveTo >= (bucket.first || bounds.from)));
      const tariff = matchingTariffs.length === 1 ? matchingTariffs[0] : null;
      const monthly = monthlyCosts.get(key);
      const firstInterval = Number(bucket.minInterval || 0);
      const coverageAtStart = Boolean(bucket.first && bucket.first.getTime() <= bounds.from.getTime() + firstInterval);
      const coverageAtEnd = Boolean(bucket.last && bucket.last.getTime() + firstInterval >= bounds.to.getTime());
      const rangeIncludesStart = !sinceDate || sinceDate <= bounds.from;
      const maxGapOk = bucket.gapCheck && (!bucket.maxGapMs || bucket.maxGapMs <= firstInterval * 1.5);
      const fullObservedCoverage = coverageAtStart && coverageAtEnd && rangeIncludesStart && maxGapOk;
      const intervalEnergy = monthly && monthly.unavailableReadings === 0 ? Number(monthly.cost) : null;
      const matchingCycleBills = actualBills.filter(b => b.billingPeriodStart.getTime() === bounds.from.getTime() && b.billingPeriodEnd.getTime() === bounds.to.getTime());
      const billEvidence = connectionScopeUnambiguous && matchingCycleBills.length === 1 ? matchingCycleBills[0] : null;
      const billChargeDetails = billEvidence?.actualChargesJson && typeof billEvidence.actualChargesJson === 'object' && !Array.isArray(billEvidence.actualChargesJson) ? billEvidence.actualChargesJson as Record<string, unknown> : {};
      const actualBillingDemandKw = typeof billChargeDetails.billingDemandKw === 'number' && Number.isFinite(billChargeDetails.billingDemandKw) ? billChargeDetails.billingDemandKw : undefined;
      const actualBillingDemandKva = typeof billChargeDetails.billingDemandKva === 'number' && Number.isFinite(billChargeDetails.billingDemandKva) ? billChargeDetails.billingDemandKva : undefined;
      const cycle = calculateCycleCharges({ periodStart: bounds.from, periodEnd: bounds.to, observedStart: bucket.first, observedEnd: bucket.last ? new Date(bucket.last.getTime() + firstInterval) : null,
        energyKwh: bucket.energyKwh, estimatedEnergyCharge: intervalEnergy, energyChargeReason: monthly?.unavailableReadings ? `${monthly.unavailableReadings} intervals could not be priced.` : 'No compatible interval tariff rate was found.',
        fullPeriodRequested: fullObservedCoverage, connectionScopeUnambiguous, actualBillingDemandKw, actualBillingDemandKva }, tariff as any);
      const isSlab = tariff?.tariffType === 'TIERED';
      const energyCharge = isSlab ? cycle.slabCharge : intervalEnergy;
      const nonEnergy = (cycle.fixedCharge || 0) + (cycle.demandCharge || 0) + cycle.components.filter(c => c.included).reduce((sum, c) => sum + (c.amount || 0), 0);
      const cycleTotal = (energyCharge || 0) + nonEnergy;
      if (isSlab && cycle.slabCharge !== null && monthly) {
        totalExpenditure += cycle.slabCharge;
        unavailableReadings = Math.max(0, unavailableReadings - bucket.count); coveredReadings += bucket.count;
        monthly.unavailableReadings = Math.max(0, monthly.unavailableReadings - bucket.count); monthly.readingCount = bucket.count; monthly.cost = cycle.slabCharge; monthly.currency = tariff?.currency || organization?.currency || null;
        const meter = meterCosts.get(bucket.meterId); if (meter) { meter.unavailableReadings = Math.max(0, meter.unavailableReadings - bucket.count); meter.coveredReadings += bucket.count; meter.cost += cycle.slabCharge; meter.currency = monthly.currency; }
        if (monthly.currency) costCurrencies.add(monthly.currency);
      }
      if (nonEnergy > 0) {
        totalExpenditure += nonEnergy; estimatedNonEnergyTotal += nonEnergy;
        if (monthly) { monthly.cost = Number(monthly.cost || 0) + nonEnergy; monthly.currency = tariff?.currency || organization?.currency || null; }
        const meter = meterCosts.get(bucket.meterId); if (meter) { meter.cost += nonEnergy; meter.currency = tariff?.currency || organization?.currency || null; }
        if (tariff?.currency || organization?.currency) costCurrencies.add(tariff?.currency || organization?.currency);
      }
      cycleBreakdown.push({ meterId: bucket.meterId, meterName: bucket.meterName, buildingId: bucket.buildingId, month: bucket.month, periodStart: bounds.from, periodEnd: bounds.to,
        tariffId: cycle.tariffId, tariffName: cycle.tariffName, currency: cycle.currency || organization?.currency || null, observedEnergyKwh: Number(bucket.energyKwh.toFixed(4)), energyCharge,
        slabCharge: cycle.slabCharge, fixedCharge: cycle.fixedCharge, demandCharge: cycle.demandCharge, additionalComponents: cycle.components, estimatedTotal: cycleTotal,
        status: cycle.status, partialPeriod: cycle.partialPeriod || !fullObservedCoverage, demandInputSource: (actualBillingDemandKw !== undefined || actualBillingDemandKva !== undefined) ? { type: 'ACTUAL_BILL_CHARGE_BREAKDOWN', billId: billEvidence?.id } : null, warnings: cycle.unpriced });
    }
    const expenditureAvailable = stats.rowCount > 0 && unavailableReadings === 0;
    const unpricedComponents = tariffs.flatMap(t => (t.components || []).filter((c: any) => c.includeInEstimatedTotal && (!stats.firstTimestamp || !c.effectiveTo || c.effectiveTo >= stats.firstTimestamp) && (!stats.lastTimestamp || !c.effectiveFrom || c.effectiveFrom <= stats.lastTimestamp)).map((c: any) => ({ tariffId: t.id, componentId: c.id, name: c.name, status: 'UNPRICED', reason: 'The component could not be included for every applicable billing cycle; inspect the per-cycle breakdown for missing inputs.' })));
    const energyChargeEstimate = Math.max(0, totalExpenditure - estimatedNonEnergyTotal);
    const cycleWarnings = cycleBreakdown.flatMap(c => c.warnings.map((w: any) => ({ meterId: c.meterId, month: c.month, ...w })));
    const actualBillComparisons = actualBills.map(bill => {
      const estimates = cycleBreakdown.filter(c => new Date(c.periodStart).getTime() === bill.billingPeriodStart.getTime() && new Date(c.periodEnd).getTime() === bill.billingPeriodEnd.getTime());
      const estimate = estimates.length === 1 ? estimates[0] : null;
      const comparison = compareActualBill({ actualBillAmount: Number(bill.actualBillAmount), currency: bill.currency }, estimate ? { amount: estimate.estimatedTotal, currency: estimate.currency, status: estimate.status } : null);
      return { id: bill.id, billingPeriodStart: bill.billingPeriodStart, billingPeriodEnd: bill.billingPeriodEnd, currency: bill.currency, actualBillAmount: Number(bill.actualBillAmount), actualEnergy: bill.actualEnergy == null ? null : Number(bill.actualEnergy), actualEnergyUnit: bill.actualEnergyUnit, actualCharges: bill.actualChargesJson, sourceReference: bill.sourceReference, estimatedAmount: comparison.status === 'COMPARED' ? estimate?.estimatedTotal : null, ...comparison };
    });
    const cycleExcluded = cycleBreakdown.flatMap(c => c.additionalComponents.filter((x: any) => x.status === 'EXCLUDED').map((x: any) => ({ meterId:c.meterId, month:c.month, name:x.name, reason:x.reason, status:'EXCLUDED' })));
    const costCalculation = { total: totalExpenditure, estimatedEnergyCharges: energyChargeEstimate, estimatedBillAmount: totalExpenditure, coveredReadings, unavailableReadings, complete: expenditureAvailable, energyCoverageComplete: expenditureAvailable, billEstimateComplete: expenditureAvailable && cycleWarnings.length === 0 && cycleExcluded.length === 0 && cycleBreakdown.every(c => c.status === 'FULL_ESTIMATE') && unpricedComponents.length === 0, status: !tariffs.length ? 'TARIFF_NOT_CONFIGURED' : expenditureAvailable && cycleBreakdown.every(c => c.status === 'FULL_ESTIMATE') ? 'ESTIMATED_COMPLETE_COVERAGE' : 'PARTIAL_ESTIMATE', cycleBreakdown, unpricedComponents: [...unpricedComponents, ...cycleWarnings], excludedComponents: cycleExcluded, actualBillComparison: actualBillComparisons[0] || { status: 'NOT_PROVIDED' }, actualBillComparisons, items: [], allocation: organization ? `${allocation} Billing-cycle slabs, fixed/demand charges and configured components are included only when their cycle, unit and meter connection scope are supported. Partial cycles are labeled; unresolved charges remain unpriced.` : 'Organization tariff context is unavailable.' };
    const totalKwh = Number(stats.totalKwh);
    const peakDemandKw = Number(stats.peakKw);
    const hasMainAndUps = [...meterCosts.values()].some(main => /MAIN/i.test(`${main.meterType} ${main.meterName}`) && !/UPS/i.test(`${main.meterType} ${main.meterName}`) && [...meterCosts.values()].some(ups => ups.buildingId === main.buildingId && /UPS/i.test(`${ups.meterType} ${ups.meterName}`)));
    const currencyMismatch = costCurrencies.size > 1;
    const costCurrency = costCurrencies.size === 1 ? [...costCurrencies][0] : null;
    const buildingCosts = new Map<string, any>();
    for (const meter of meterCosts.values()) {
      const building = buildingCosts.get(meter.buildingId) || { buildingId: meter.buildingId, buildingName: meter.buildingName, meters: [], cost: null, currency: null, note: '' };
      building.meters.push({ meterId: meter.meterId, meterName: meter.meterName, meterType: meter.meterType, cost: meter.unavailableReadings ? null : Number(meter.cost.toFixed(2)), currency: meter.currency });
      buildingCosts.set(meter.buildingId, building);
    }
    for (const building of buildingCosts.values()) {
      if (building.meters.length === 1 && building.meters[0].cost !== null) { building.cost = building.meters[0].cost; building.currency = building.meters[0].currency; building.note = 'Single meter in the selected scope.'; }
      else building.note = 'Building total withheld because multiple meter readings may overlap; inspect the separate meter estimates.';
    }

    // Active anomalies count
    const activeAnomalies = await prisma.anomaly.count({
      where: { organizationId: orgId, status: { in: ['OPEN', 'INVESTIGATING'] } },
    });

    // Inefficiencies count
    const recommendations = await prisma.recommendation.aggregate({
      where: { organizationId: orgId, status: { in: ['NEW', 'UNDER_REVIEW', 'APPROVED', 'IN_PROGRESS'] }, generationSource: 'A7_ENGINE', financialEstimateAvailable: true },
      _sum: { estimatedCostSaving: true },
      _count: true,
    });
    const potentialSavings = Number(recommendations._sum.estimatedCostSaving || 0);

    res.locals.analyticsRows = stats.rowCount;
    return res.json({
      periodDays: dayCount,
      totalConsumptionKwh: Math.round(totalKwh),
      peakDemandKw: Math.round(peakDemandKw * 10) / 10,
      totalExpenditure: expenditureAvailable && !hasMainAndUps && !currencyMismatch ? Number(totalExpenditure.toFixed(2)) : null,
      averageCostPerKwh: expenditureAvailable && !hasMainAndUps && !currencyMismatch && totalKwh > 0 ? Number((energyChargeEstimate / totalKwh).toFixed(4)) : null,
      costCurrency,
      costCalculation: { ...costCalculation, billEstimateComplete: costCalculation.billEstimateComplete && !hasMainAndUps && !currencyMismatch, status: !tariffs.length ? 'TARIFF_NOT_CONFIGURED' : hasMainAndUps ? 'FEEDER_TOPOLOGY_UNVERIFIED' : currencyMismatch ? 'MIXED_CURRENCY' : costCalculation.billEstimateComplete ? costCalculation.status : 'PARTIAL_ESTIMATE', includedComponents: ['compatible energy charges', 'supported billing-cycle slab charges', 'supported fixed and demand charges', 'configured additional components marked for estimate'], excludedComponents: ['unsupported components described in unpricedComponents', 'actual bill variance where billing periods do not match', ...(hasMainAndUps ? ['combined campus/building totals because MAIN and UPS overlap has not been verified'] : []), ...(currencyMismatch ? ['combined totals because active tariff currencies differ'] : [])] },
      costAnalysis: { byBuilding: [...buildingCosts.values()], byMeter: [...meterCosts.values()].map(x => ({ ...x, averageCostPerKwh: x.unavailableReadings || x.energyKwh <= 0 ? null : Number((x.cost / x.energyKwh).toFixed(4)), cost: x.unavailableReadings ? null : Number(x.cost.toFixed(2)) })), daily: [...dailyCosts.values()].map(x => ({ ...x, cost: x.unavailableReadings ? null : Number(x.cost.toFixed(2)) })), monthly: [...monthlyCosts.values()].map(x => ({ ...x, cost: x.unavailableReadings ? null : Number(x.cost.toFixed(2)) })), timeOfDay: costCalculation.unavailableReadings || hasMainAndUps || currencyMismatch ? [] : [...hourlyCosts.entries()].sort((a,b) => a[0]-b[0]).map(([hour, cost]) => ({ hour, cost: Number(cost.toFixed(2)) })), peakHourExpenditure: costCalculation.unavailableReadings || hasMainAndUps || currencyMismatch ? [] : [...hourlyCosts.entries()].sort((a,b) => b[1]-a[1]).slice(0, 1).map(([hour, cost]) => ({ hour, cost: Number(cost.toFixed(2)) })), aggregation: hasMainAndUps ? 'Per-meter breakdown only; no combined campus total because MAIN and UPS overlap is unverified.' : currencyMismatch ? 'Per-meter breakdown only; active tariff currencies differ.' : 'Energy charges only; meter totals retain their distinct metering scopes.' },
      solarGenerationKwh: Math.round(totalSolarKwh),
      gridConsumptionKwh: Math.round(Math.max(0, totalKwh - totalSolarKwh)),
      activeAnomaliesCount: activeAnomalies,
      potentialSavingsCost: tariffs.length > 0 && recommendations._count > 0 ? Math.round(potentialSavings) : null,
      currency: organization?.currency || null,
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const getEnergyTrends = async (req: Request, res: Response) => {
  try {
    const orgId = req.user?.organizationId!;
    const { buildingId, interval, dataSource } = req.query; // 'hourly', 'daily', 'monthly'
    const [organization] = await Promise.all([prisma.organization.findUnique({ where: { id: orgId }, select: { timezone: true } })]);
    const timezone = organization?.timezone || 'UTC';
    const unit = interval === 'hourly' ? 'hour' : interval === 'monthly' ? 'month' : 'day';
    const format = interval === 'hourly' ? 'YYYY-MM-DD"T"HH24:MI:SS' : interval === 'monthly' ? 'YYYY-MM' : 'YYYY-MM-DD';
    const readingFilters = [Prisma.sql`"organizationId" = ${orgId}`];
    if (buildingId) readingFilters.push(Prisma.sql`"buildingId" = ${String(buildingId)}`);
    if (dataSource && dataSource !== 'all') readingFilters.push(Prisma.sql`"dataSource" = ${String(dataSource)}`);
    const bucket = Prisma.sql`date_trunc(${unit}, e."timestamp" AT TIME ZONE ${timezone})`;
    const energyPromise = prisma.$queryRaw<Array<{ timestamp: string; consumptionKwh: number; peakKw: number }>>(Prisma.sql`
      WITH energy_buckets AS (
        SELECT ${bucket} AS bucket,
          COALESCE(SUM(e."consumptionKwh"), 0)::float8 AS "consumptionKwh",
          COALESCE(MAX(COALESCE(e."powerKw", (e."consumptionKwh" * 60.0) / NULLIF(e."intervalMinutes", 0))), 0)::float8 AS "peakKw"
        FROM "EnergyReading" e WHERE ${Prisma.join(readingFilters, ' AND ')}
        GROUP BY 1
      )
      SELECT to_char(bucket, ${format}) AS "timestamp", "consumptionKwh", "peakKw"
      FROM energy_buckets
      ORDER BY bucket ASC
    `);
    const includeSolar = !dataSource || dataSource === 'all' || dataSource === 'SYNTHETIC_DEMO';
    const solarFilters = [Prisma.sql`s."organizationId" = ${orgId}`];
    if (buildingId) solarFilters.push(Prisma.sql`i."buildingId" = ${String(buildingId)}`);
    const solarPromise = includeSolar ? prisma.$queryRaw<Array<{ timestamp: string; solarKwh: number }>>(Prisma.sql`
      WITH solar_buckets AS (
        SELECT date_trunc(${unit}, s."timestamp" AT TIME ZONE ${timezone}) AS bucket,
          COALESCE(SUM(s."generationKwh"), 0)::float8 AS "solarKwh"
        FROM "SolarReading" s JOIN "SolarInstallation" i ON i."id" = s."installationId"
        WHERE ${Prisma.join(solarFilters, ' AND ')}
        GROUP BY 1
      )
      SELECT to_char(bucket, ${format}) AS "timestamp", "solarKwh"
      FROM solar_buckets
      ORDER BY bucket ASC
    `) : Promise.resolve([] as Array<{ timestamp: string; solarKwh: number }>);
    const [energy, solar] = await Promise.all([energyPromise, solarPromise]);
    const grouped = new Map<string, { timestamp: string; consumptionKwh: number; peakKw: number; solarKwh: number }>();
    for (const row of energy) grouped.set(row.timestamp, { timestamp: row.timestamp, consumptionKwh: Number(row.consumptionKwh), peakKw: Number(row.peakKw), solarKwh: 0 });
    for (const row of solar) { const item = grouped.get(row.timestamp) || { timestamp: row.timestamp, consumptionKwh: 0, peakKw: 0, solarKwh: 0 }; item.solarKwh = Number(row.solarKwh); grouped.set(row.timestamp, item); }
    const data = [...grouped.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).map(item => ({ timestamp: item.timestamp, consumptionKwh: Math.round(item.consumptionKwh), peakKw: Math.round(item.peakKw * 10) / 10, solarKwh: Math.round(item.solarKwh), gridKwh: Math.round(Math.max(0, item.consumptionKwh - item.solarKwh)) }));
    res.locals.analyticsRows = data.length;
    return res.json({ trends: data });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const getBuildingComparison = async (req: Request, res: Response) => {
  try {
    const orgId = req.user?.organizationId!;
    const dataSource = req.query.dataSource ? String(req.query.dataSource) : undefined;
    const [buildings, aggregates] = await Promise.all([
      prisma.building.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, buildingType: true, totalArea: true } }),
      prisma.$queryRaw<Array<{ buildingId: string; totalKwh: number; maxKw: number }>>(Prisma.sql`
        SELECT "buildingId", COALESCE(SUM("consumptionKwh"), 0)::float8 AS "totalKwh",
          COALESCE(MAX(COALESCE("powerKw", "consumptionKwh")), 0)::float8 AS "maxKw"
        FROM "EnergyReading" WHERE "organizationId" = ${orgId}
          ${dataSource && dataSource !== 'all' ? Prisma.sql`AND "dataSource" = ${dataSource}` : Prisma.empty}
        GROUP BY "buildingId"
      `),
    ]);
    const aggregateByBuilding = new Map(aggregates.map(row => [row.buildingId, row]));
    const comparison = buildings.map((b) => {
      const aggregate = aggregateByBuilding.get(b.id);
      const totalKwh = Number(aggregate?.totalKwh || 0);
      const maxKw = Number(aggregate?.maxKw || 0);
      return {
        buildingId: b.id,
        buildingName: b.name,
        buildingType: b.buildingType,
        totalAreaSqFt: b.totalArea,
        totalConsumptionKwh: Math.round(totalKwh),
        peakDemandKw: Math.round(maxKw * 10) / 10,
        energyIntensityKwhPerSqFt: b.totalArea ? Math.round((totalKwh / b.totalArea) * 10) / 10 : null,
      };
    });

    res.locals.analyticsRows = aggregates.length;
    return res.json({ comparison });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};
