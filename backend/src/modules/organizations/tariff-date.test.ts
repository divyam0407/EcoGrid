import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveDate } from './tariff.controller';

test('date-only tariff effective bounds use tariff-local dates, not UTC calendar dates', () => {
  assert.equal(effectiveDate('2024-01-01', 'Asia/Kolkata').toISOString(), '2023-12-31T18:30:00.000Z');
  assert.equal(effectiveDate('2024-01-01', 'Asia/Kolkata', true).toISOString(), '2024-01-01T18:29:59.999Z');
  assert.throws(() => effectiveDate('2024-02-31', 'Asia/Kolkata'), /invalid/);
});
