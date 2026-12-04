import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalReadingsWhere, nextForecastHour, parseForecastMode, validateForecastSeries } from './forecast-mode';

test('live forecasts remain anchored to current UTC hour and reject unknown modes', () => {
  const latest = new Date('2017-12-31T23:00:00.000Z');
  const now = new Date('2026-12-02T10:15:00.000Z');
  assert.equal(parseForecastMode(undefined), 'LIVE');
  assert.equal(parseForecastMode('historical'), null);
  assert.equal(nextForecastHour('LIVE', latest, now).toISOString(), '2026-12-02T11:00:00.000Z');
});

test('historical demo starts after its anchor and scopes history at or before that instant', () => {
  const anchor = new Date('2017-12-31T23:00:00.000Z');
  assert.equal(nextForecastHour('HISTORICAL_DEMO', anchor).toISOString(), '2018-01-01T00:00:00.000Z');
  assert.deepEqual(historicalReadingsWhere('org', 'meter', 'building', 'IBLEND_REAL_WORLD', anchor), {
    organizationId: 'org', meterId: 'meter', buildingId: 'building', dataSource: 'IBLEND_REAL_WORLD',
    qualityStatus: { in: ['VALIDATED', 'MEASURED', 'CALCULATED_INTERVAL'] }, timestamp: { lte: anchor },
  });
});

test('forecast series validation requires exactly hourly finite values at the requested horizon', () => {
  const start = new Date('2018-01-01T00:00:00.000Z');
  const valid = Array.from({ length: 24 }, (_, index) => ({ timestamp: new Date(start.getTime() + index * 3600000).toISOString(), predicted_consumption_kwh: 3 }));
  assert.equal(validateForecastSeries(valid, start, 24).length, 24);
  assert.throws(() => validateForecastSeries(valid.slice(0, 23), start, 24), /expected 24/);
  assert.throws(() => validateForecastSeries([{ ...valid[0], timestamp: '2018-01-01T01:00:00.000Z' }, ...valid.slice(1)], start, 24), /invalid hourly/);
});
