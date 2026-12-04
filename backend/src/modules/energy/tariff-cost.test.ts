import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCoveredEnergyCost } from './tariff-cost';

const tariffs = [{ id: 't1', tariffName: 'test', effectiveFrom: new Date('2024-01-01T00:00:00Z'), effectiveTo: new Date('2024-01-02T00:00:00Z'), pricePerKwh: 5, periods: [] }];

test('prices only covered intervals and excludes fixed/demand charges from the calculation', () => {
  const result = calculateCoveredEnergyCost([{ timestamp: new Date('2024-01-01T10:00:00Z'), consumptionKwh: 2, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tariffs, 'Asia/Kolkata');
  assert.equal(result.total, 10);
  assert.equal(result.complete, true);
});

test('marks tariff gaps and time-of-use boundary crossings unavailable', () => {
  const gap = calculateCoveredEnergyCost([{ timestamp: new Date('2023-12-31T23:30:00Z'), consumptionKwh: 1, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tariffs, 'Asia/Kolkata');
  assert.equal(gap.complete, false);
  assert.equal(gap.unavailableReadings, 1);
  const tou = [{ ...tariffs[0], periods: [{ periodName: 'night', startTime: '00:00', endTime: '06:00', dayType: 'ALL', pricePerKwh: 5 }, { periodName: 'day', startTime: '06:00', endTime: '24:00', dayType: 'ALL', pricePerKwh: 7 }] }];
  const boundary = calculateCoveredEnergyCost([{ timestamp: new Date('2024-01-01T05:30:00Z'), consumptionKwh: 1, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tou, 'UTC');
  assert.equal(boundary.complete, false);
});

test('does not price an interval whose endpoints match but a different rate window falls inside', () => {
  const tou = [{ ...tariffs[0], periods: [
    { periodName: 'same', startTime: '00:00', endTime: '10:15', dayType: 'ALL', pricePerKwh: 5 },
    { periodName: 'brief peak', startTime: '10:15', endTime: '10:30', dayType: 'ALL', pricePerKwh: 9 },
    { periodName: 'same', startTime: '10:30', endTime: '24:00', dayType: 'ALL', pricePerKwh: 5 },
  ] }];
  const result = calculateCoveredEnergyCost([{ timestamp: new Date('2024-01-01T09:45:00Z'), consumptionKwh: 1, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tou, 'UTC');
  assert.equal(result.unavailableReadings, 1);
  assert.equal(result.complete, false);
});

test('selects local time-of-day price for an interval with uniform coverage', () => {
  const tou = [{ ...tariffs[0], periods: [{ periodName: 'night', startTime: '00:00', endTime: '06:00', dayType: 'ALL', pricePerKwh: 3 }, { periodName: 'day', startTime: '06:00', endTime: '24:00', dayType: 'ALL', pricePerKwh: 6 }] }];
  const result = calculateCoveredEnergyCost([{ timestamp: new Date('2024-01-01T01:00:00Z'), consumptionKwh: 2, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tou, 'UTC');
  assert.equal(result.total, 6);
  assert.equal(result.complete, true);
});

test('converts kWh meter energy to a configured MWh rate and leaves kVAh unpriced', () => {
  const reading = [{ timestamp: new Date('2024-01-01T10:00:00Z'), consumptionKwh: 1000, intervalMinutes: 60, dataSource: 'CSV' }];
  const mwh = calculateCoveredEnergyCost(reading, [{ ...tariffs[0], energyUnit: 'MWH', pricePerKwh: 4 }], 'UTC');
  assert.equal(mwh.total, 4);
  const kvah = calculateCoveredEnergyCost(reading, [{ ...tariffs[0], energyUnit: 'KVAH', pricePerKwh: 4 }], 'UTC');
  assert.equal(kvah.unavailableReadings, 1);
});

test('applies percentage TOU adjustment to base rate and handles midnight crossing', () => {
  const tariff = [{ ...tariffs[0], pricePerKwh: 10, periods: [
    { periodName: 'night rebate', startTime: '22:00', endTime: '06:00', dayType: 'ALL', pricePerKwh: -20, adjustmentType: 'PERCENTAGE' },
    { periodName: 'day', startTime: '06:00', endTime: '22:00', dayType: 'ALL', pricePerKwh: 10, adjustmentType: 'PERCENTAGE' },
  ] }];
  const start = new Date('2024-01-01T23:00:00Z');
  const result = calculateCoveredEnergyCost([{ timestamp: start, consumptionKwh: 2, intervalMinutes: 60, dataSource: 'CSV' }], tariff, 'UTC');
  assert.equal(result.total, 16);
  const cross = calculateCoveredEnergyCost([{ timestamp: new Date('2024-01-01T21:30:00Z'), consumptionKwh: 1, intervalMinutes: 60, dataSource: 'IBLEND_REAL_WORLD' }], tariff, 'UTC');
  assert.equal(cross.unavailableReadings, 1);
});

test('supports bounded-page costing without retaining one result object per reading', () => {
  const readings = Array.from({ length: 5000 }, (_, index) => ({ timestamp: new Date(Date.UTC(2024, 0, 1, 0, index % 1440)), consumptionKwh: 1, intervalMinutes: 60, dataSource: 'CSV' }));
  let visited = 0;
  const result = calculateCoveredEnergyCost(readings, tariffs, 'UTC', { collectItems: false, onItem: () => { visited++; } });
  assert.equal(visited, readings.length);
  assert.equal(result.total, 25_000);
  assert.equal(result.items.length, 0);
});
