import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, prisma } from '../../config';
import { getEnergyReadings, ingestTelemetry } from './energy.controller';

async function invoke(handler: any, req: any) {
  let status = 200; let body: any;
  const res: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
  await handler(req, res);
  return { status, body };
}

test('historical reading paging stays bound to authenticated organization and requested meter', async () => {
  const db: any = prisma.energyReading;
  const findMany = db.findMany; const count = db.count;
  let findArgs: any; let countArgs: any;
  db.findMany = async (args: any) => { findArgs = args; return [{ id: 'reading-a', meterId: 'meter-a' }]; };
  db.count = async (args: any) => { countArgs = args; return 1501; };
  try {
    const result = await invoke(getEnergyReadings, {
      user: { organizationId: 'org-authenticated' },
      query: { meterId: 'meter-a', limit: '1000', skip: '1000', organizationId: 'org-attacker' },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.total, 1501);
    assert.equal(result.body.skip, 1000);
    assert.equal(result.body.limit, 1000);
    assert.deepEqual(findArgs.where, { organizationId: 'org-authenticated', meterId: 'meter-a' });
    assert.equal(findArgs.skip, 1000);
    assert.equal(findArgs.take, 1000);
    assert.deepEqual(countArgs.where, findArgs.where);
  } finally { db.findMany = findMany; db.count = count; }
});

test('non-ABC organization is denied by telemetry ingestion even when demo flag is enabled', async () => {
  const previous = config.demoTelemetryEnabled;
  (config as any).demoTelemetryEnabled = true;
  try {
    const result = await invoke(ingestTelemetry, {
      user: { organizationId: 'iiit-delhi-org' },
      body: { readings: [{ meterId: 'iblend-meter', timestamp: '2026-11-28T00:00:00Z', value: 1, unit: 'kWh', measurementType: 'INTERVAL_ENERGY' }] },
    });
    assert.equal(result.status, 404);
    assert.match(result.body.error, /disabled/);
  } finally { (config as any).demoTelemetryEnabled = previous; }
});
