import test from 'node:test';
import assert from 'node:assert/strict';
import { alignOccupancy } from './occupancy-alignment';

const energy = (organizationId: string, buildingId: string, minute: number) => ({ organizationId, buildingId, timestamp: new Date(Date.UTC(2020, 0, 1, 0, minute)) });
const occupancy = (organizationId: string, buildingId: string, minute: number, occupancyCount = 5, extra: Record<string, unknown> = {}) => ({ organizationId, buildingId, timestamp: new Date(Date.UTC(2020, 0, 1, 0, minute)), occupancyCount, granularity: 'BUILDING_LEVEL', sourceType: 'WIFI_ASSOCIATION', ...extra });

test('prefers exact matches and preserves source timestamp and zero occupancy', () => {
  const source = [energy('org', 'b1', 10)];
  const result = alignOccupancy(source, [occupancy('org', 'b1', 0, 8), occupancy('org', 'b1', 10, 0)]);
  assert.equal(result[0].occupancyCount, 0); assert.equal(result[0].occupancyMatch, 'EXACT');
  assert.equal(result[0].occupancyTimestamp, source[0].timestamp.toISOString()); assert.equal(result[0].occupancyAgeMs, 0);
});

test('uses latest previous observation within tolerance and never a future sample', () => {
  const matched = alignOccupancy([energy('org', 'b1', 10)], [occupancy('org', 'b1', 5, 3)]);
  assert.equal(matched[0].occupancyMatch, 'PREVIOUS'); assert.equal(matched[0].occupancyAgeMs, 5 * 60_000);
  const futureOnly = alignOccupancy([energy('org', 'b1', 10)], [occupancy('org', 'b1', 11, 9)]);
  assert.equal(futureOnly[0].occupancyMatch, 'UNMATCHED');
});

test('leaves missing, stale, cross-building, and cross-organization occupancy unmatched', () => {
  const e = [energy('org', 'b1', 10), energy('org', 'b2', 10), energy('other', 'b1', 10), energy('org', 'b1', 30)];
  const o = [occupancy('org', 'b1', 9, 4)];
  assert.deepEqual(alignOccupancy(e, o).map(x => x.occupancyMatch), ['PREVIOUS', 'UNMATCHED', 'UNMATCHED', 'UNMATCHED']);
});

test('excludes room-level and non-observed occupancy records', () => {
  const e = [energy('org', 'b1', 10)];
  const rows = [occupancy('org', 'b1', 10, 20, { roomId: 'r1' }), occupancy('org', 'b1', 10, 30, { granularity: 'ROOM_LEVEL' }), occupancy('org', 'b1', 10, 40, { sourceType: 'ESTIMATED' })];
  assert.equal(alignOccupancy(e, rows)[0].occupancyMatch, 'UNMATCHED');
});

test('keeps coincident main and UPS meter readings separate', () => {
  const rows = [{ ...energy('org', 'dorm', 10), meterId: 'main' }, { ...energy('org', 'dorm', 10), meterId: 'ups' }];
  const aligned = alignOccupancy(rows, [occupancy('org', 'dorm', 10, 12)]);
  assert.equal(aligned.length, 2);
  assert.deepEqual(aligned.map(row => row.meterId), ['main', 'ups']);
  assert.deepEqual(aligned.map(row => row.occupancyCount), [12, 12]);
});
