import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney } from '../../utils/currency.ts';
import {
  buildSourceChartRows,
  formatMonitoringTimestamp,
  isSyntheticDemoOrganization,
  loadImportProvenance,
  loadMeterReadings,
  loadOrganizationMeters,
  readingSourceKey,
  sameHourMedian,
  sourceLabel,
} from './monitoring-data.ts';

const sampleReading = (overrides = {}) => ({
  id: 'r1', meterId: 'meter-iiit', timestamp: '2013-08-10T01:30:00.000Z', consumptionKwh: 5.03,
  powerKw: 5.03, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD', source: 'IBLEND_REAL_WORLD', qualityStatus: 'CALCULATED_INTERVAL',
  building: { id: 'b1', name: 'Lecture Building' }, meter: { id: 'meter-iiit', meterName: 'Main feeder' }, ...overrides,
});

test('IIIT organization loads its existing buildings and meters through authenticated API paths', async () => {
  const api = { get: async (path) => ({ data: { buildings: [{ id: 'b1', name: 'Lecture Building', meters: [{ id: 'm1', meterName: 'Mains', dataSource: 'IBLEND_REAL_WORLD', unit: 'kWh', status: 'ACTIVE' }] }] } }) };
  const meters = await loadOrganizationMeters(api);
  assert.equal(meters[0].building.name, 'Lecture Building');
  assert.equal(meters[0].dataSource, 'IBLEND_REAL_WORLD');
  assert.equal(meters[0].unit, 'kWh');
});

test('meter history uses the selected meter and preserves I-BLEND provenance fields', async () => {
  const api = { get: async (_path, config) => ({ data: { count: 1, total: 1, readings: [sampleReading({ meterId: config.params.meterId })] } }) };
  const result = await loadMeterReadings(api, 'meter-iiit');
  assert.equal(result.readings.length, 1);
  assert.equal(result.readings[0].dataSource, 'IBLEND_REAL_WORLD');
  assert.equal(result.readings[0].qualityStatus, 'CALCULATED_INTERVAL');
  assert.equal(readingSourceKey(result.readings[0]), 'IBLEND_REAL_WORLD');
});

test('demo organization classification retains simulator mode only for the synthetic sandbox tier', () => {
  assert.equal(isSyntheticDemoOrganization({ name: 'ABC University', tier: 'DEMO_SANDBOX', isBenchmark: false }), true);
  assert.equal(isSyntheticDemoOrganization({ name: 'IIIT Delhi', tier: 'COMMERCIAL_PRODUCTION', isBenchmark: false }), false);
  assert.equal(isSyntheticDemoOrganization({ name: 'Other Campus', tier: 'DEMO_SANDBOX', isBenchmark: false }), false);
  assert.equal(isSyntheticDemoOrganization({ name: 'ABC University', tier: 'DEMO_SANDBOX', isBenchmark: true }), false);
});

test('non-demo monitoring data never invokes the simulator endpoint', async () => {
  const calls = [];
  const api = { get: async (path) => { calls.push(path); return { data: { buildings: [] } }; } };
  await loadOrganizationMeters(api);
  assert.deepEqual(calls, ['/buildings']);
});

test('empty history stays empty rather than creating chart placeholder readings', async () => {
  const api = { get: async () => ({ data: { count: 0, total: 0, readings: [] } }) };
  const result = await loadMeterReadings(api, 'empty-meter');
  assert.deepEqual(result.readings, []);
  assert.deepEqual(buildSourceChartRows(result.readings, 'Asia/Kolkata').rows, []);
});

test('synthetic records and simulator-created records have separate provenance keys', () => {
  const historic = sampleReading({ dataSource: 'SYNTHETIC_DEMO', source: 'CSV_UPLOAD' });
  const simulated = sampleReading({ dataSource: 'SYNTHETIC_DEMO', source: 'SIMULATED_LIVE_TELEMETRY' });
  assert.equal(readingSourceKey(historic), 'SYNTHETIC_DEMO');
  assert.equal(readingSourceKey(simulated), 'SIMULATED_LIVE_TELEMETRY');
  assert.match(sourceLabel(readingSourceKey(simulated)), /Simulated telemetry/);
});

test('all-source chart keeps each data source on a distinct series', () => {
  const result = buildSourceChartRows([
    sampleReading({ id: 'a', timestamp: '2013-08-10T01:30:00Z' }),
    sampleReading({ id: 'b', timestamp: '2013-08-10T01:30:00Z', dataSource: 'SYNTHETIC_DEMO', source: 'CSV_UPLOAD', consumptionKwh: 9 }),
  ], 'Asia/Kolkata');
  assert.equal(result.sources.length, 2);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0][result.keyFor('IBLEND_REAL_WORLD')], 5.03);
  assert.equal(result.rows[0][result.keyFor('SYNTHETIC_DEMO')], 9);
});

test('meter switching requests readings only for the newly selected meter', async () => {
  const requested = [];
  const api = { get: async (_path, config) => { requested.push(config.params.meterId); return { data: { count: 1, total: 1, readings: [sampleReading({ meterId: config.params.meterId })] } }; } };
  const first = await loadMeterReadings(api, 'meter-a');
  const second = await loadMeterReadings(api, 'meter-b');
  assert.deepEqual(requested, ['meter-a', 'meter-b']);
  assert.equal(first.readings[0].meterId, 'meter-a');
  assert.equal(second.readings[0].meterId, 'meter-b');
});

test('UTC instants render in the organization Asia/Kolkata timezone', () => {
  assert.match(formatMonitoringTimestamp('2013-08-10T01:30:00.000Z', 'Asia/Kolkata'), /10 Aug 2013, 7:00 AM/);
});

test('same-hour comparison requires enough samples and uses the same source', () => {
  const latest = sampleReading({ id: 'latest', timestamp: '2013-08-10T01:30:00Z' });
  const sameSource = [0, 1, 2, 3].map((offset) => sampleReading({ id: `r${offset}`, timestamp: new Date(Date.parse('2013-08-09T01:30:00Z') - offset * 7 * 86400000).toISOString(), consumptionKwh: 2 + offset }));
  const otherSource = sampleReading({ id: 'synthetic', dataSource: 'SYNTHETIC_DEMO', source: 'CSV_UPLOAD', consumptionKwh: 100 });
  assert.equal(sameHourMedian([latest, ...sameSource, otherSource], 'IBLEND_REAL_WORLD', latest, 'Asia/Kolkata'), 3.5);
  assert.equal(sameHourMedian([latest, sameSource[0]], 'IBLEND_REAL_WORLD', latest, 'Asia/Kolkata'), null);
});

test('I-BLEND import history exposes source attribution and license; INR formatting stays organization-specific', async () => {
  const calls = [];
  const api = { get: async (path, config) => { calls.push([path, config.params.dataSource]); return { data: { batches: [{ dataSource: 'IBLEND_REAL_WORLD', license: 'CC-BY-4.0', sourceUrl: 'https://example.invalid/source' }] } }; } };
  const batches = await loadImportProvenance(api, 'IBLEND_REAL_WORLD');
  assert.deepEqual(calls, [['/imports', 'IBLEND_REAL_WORLD']]);
  assert.equal(batches[0].license, 'CC-BY-4.0');
  assert.match(formatMoney(100, 'INR'), /₹/);
  assert.doesNotMatch(formatMoney(100, 'INR'), /\$/);
});
