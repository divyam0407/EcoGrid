import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { alignOccupancy, DEFAULT_OCCUPANCY_TOLERANCE_MS } from '../src/modules/forecasts/occupancy-alignment';

const prisma = new PrismaClient();
let identityVerified = false;

async function main() {
  const payload = await prisma.$transaction(async (tx: any) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const identityRows = await tx.$queryRaw<Array<{ database_name: string; database_user: string }>>`SELECT current_database() AS database_name, current_user AS database_user`;
    const identity = identityRows[0];
    if (!identity || identity.database_name !== 'ecogrid_demo') {
      throw new Error('Database identity is not ecogrid_demo; no inventory queries were run.');
    }
    identityVerified = true;
    process.stdout.write(`Verified read-only target: database=${identity.database_name}, user=${identity.database_user}\n`);

    const organizations = await tx.organization.findMany({ where: { name: { equals: 'IIIT Delhi', mode: 'insensitive' } }, select: { id: true, name: true, timezone: true } });
    if (organizations.length !== 1) throw new Error(`Expected exactly one IIIT Delhi organization; found ${organizations.length}. No dataset evaluation was run.`);
    const organization = organizations[0];
    const meters = await tx.meter.findMany({ where: { organizationId: organization.id, dataSource: 'IBLEND_REAL_WORLD' },
      select: { id: true, meterName: true, dataSource: true, buildingId: true, building: { select: { id: true, name: true } } }, orderBy: [{ building: { name: 'asc' } }, { meterName: 'asc' }] });
    const meterInputs: any[] = [];
    const buildings = new Map<string, { name: string; meters: any[] }>();
    for (const meter of meters) {
      const readings = await tx.energyReading.findMany({ where: { organizationId: organization.id, meterId: meter.id, buildingId: meter.buildingId,
        dataSource: 'IBLEND_REAL_WORLD', qualityStatus: { in: ['VALIDATED', 'MEASURED', 'CALCULATED_INTERVAL'] } },
        select: { timestamp: true, consumptionKwh: true, intervalMinutes: true, qualityStatus: true }, orderBy: { timestamp: 'asc' } });
      if (!readings.length) continue;
      const building = buildings.get(meter.buildingId) || { name: meter.building.name, meters: [] };
      building.meters.push({ meter, readings }); buildings.set(meter.buildingId, building);
    }
    for (const [buildingId, building] of buildings) {
      const readings = building.meters.flatMap(item => item.readings);
      const minTime = readings.reduce((value, row) => Math.min(value, row.timestamp.getTime()), Number.POSITIVE_INFINITY);
      const maxTime = readings.reduce((value, row) => Math.max(value, row.timestamp.getTime()), Number.NEGATIVE_INFINITY);
      const occupancy = await tx.occupancyRecord.findMany({ where: { organizationId: organization.id, buildingId, roomId: null, granularity: 'BUILDING_LEVEL',
        dataSource: 'IBLEND_REAL_WORLD', sourceType: { notIn: ['ESTIMATED', 'SCHEDULED'] },
        timestamp: { gte: new Date(minTime - DEFAULT_OCCUPANCY_TOLERANCE_MS), lte: new Date(maxTime) } },
        select: { organizationId: true, buildingId: true, roomId: true, granularity: true, sourceType: true, timestamp: true, occupancyCount: true }, orderBy: { timestamp: 'asc' } });
      for (const item of building.meters) {
        const aligned = alignOccupancy(item.readings.map((r: any) => ({ organizationId: organization.id, buildingId, meterId: item.meter.id, timestamp: r.timestamp })), occupancy);
        meterInputs.push({ meter_id: item.meter.id, meter_name: item.meter.meterName, building_id: buildingId, building_name: building.name,
          data_source: item.meter.dataSource, timezone: organization.timezone,
          readings: item.readings.map((r: any, index: number) => ({ timestamp: r.timestamp.toISOString(), consumption_kwh: r.consumptionKwh,
            interval_minutes: r.intervalMinutes, quality_status: r.qualityStatus,
            occupancy_count: aligned[index].occupancyCount, occupancy_timestamp: aligned[index].occupancyTimestamp,
            occupancy_age_ms: aligned[index].occupancyAgeMs, occupancy_match: aligned[index].occupancyMatch })) });
      }
    }
    if (!meterInputs.length) throw new Error('No valid IIIT Delhi I-BLEND meter readings were found.');
    process.stdout.write(`Read ${meterInputs.length} IIIT Delhi meter series across ${buildings.size} buildings; no other organization was queried.\n`);
    return { organization: { name: organization.name, timezone: organization.timezone }, meters: meterInputs };
  }, { timeout: 30 * 60 * 1000, maxWait: 10_000 });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecogrid-iblend-forecast-eval-'));
  const inputPath = path.join(tempDir, 'readonly-evaluation-input.json');
  try {
    fs.writeFileSync(inputPath, JSON.stringify(payload), { mode: 0o600 });
    const scriptPath = path.resolve(__dirname, '../../intelligence/scripts/evaluate_occupancy_iblend.py');
    const repoRoot = path.resolve(__dirname, '../..');
    const result = spawnSync(process.env.PYTHON_EXECUTABLE || 'python3', [scriptPath, inputPath], {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONPATH: repoRoot },
    });
    if (result.error) throw new Error(`Could not start Python evaluator (${result.error.name}).`);
    if (result.status !== 0) throw new Error(`Python evaluation failed (exit ${result.status}): ${(result.stderr || '').slice(0, 1200)}`);
    process.stdout.write(`${result.stdout}\n`);
  } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
}

main().catch((error: any) => {
  if (identityVerified) process.stderr.write(`Evaluation stopped: ${String(error?.message || 'read-only evaluation failed').slice(0, 1500)}\n`);
  else process.stderr.write(`Evaluation stopped before inventory: database identity verification failed (${error?.name || 'connection error'}). No inventory queries were run.\n`);
  process.exitCode = 1;
}).finally(async () => { await prisma.$disconnect(); });
