import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchExistingIBlendBuilding, occupancyStageTargets, occupancyValidationMessage } from './occupancy-import-data.ts';

test('all seven I-BLEND building codes resolve to the corresponding existing IIIT Delhi building', () => {
  const buildings = [
    { id: 'a', name: 'Academic Building' }, { id: 'b', name: "Boys' Dormitory Building" },
    { id: 'd', name: 'Dining Building' }, { id: 'g', name: "Girls' Dormitory Building" },
    { id: 'l', name: 'Library Building' }, { id: 'lc', name: 'Lecture Building' }, { id: 's', name: 'Facilities Building' },
  ];
  for (const [code, id] of [['ACB', 'a'], ['BH', 'b'], ['DB', 'd'], ['GH', 'g'], ['LB', 'l'], ['LCB', 'lc'], ['SRB', 's']]) {
    assert.equal(matchExistingIBlendBuilding(buildings, code)?.id, id);
  }
  assert.equal(matchExistingIBlendBuilding([{ id: '1', name: 'Academic Building' }, { id: '2', name: 'Academic Block' }], 'ACB'), undefined);
  assert.equal(matchExistingIBlendBuilding([{ id: 'x', name: 'Other name', externalId: 'IBLEND_LCB' }], 'LCB')?.id, 'x');
});

test('failed files can be retried independently without restaging validated or imported files', () => {
  const entries = ['FAILED', 'VALIDATED', 'IMPORTED', 'DUPLICATE'].map((status, index) => ({ status, mapping: { buildingId: String(index), timestampColumn: 'timestamp', valueColumn: 'occupancy_count', timezone: 'UTC' } }));
  assert.deepEqual(occupancyStageTargets(entries, () => true), [entries[0]]);
  assert.equal(occupancyStageTargets(entries, entry => Boolean(entry.mapping.buildingId))[0], entries[0]);
});

test('validation message identifies missing columns and the first rejected source row', () => {
  assert.match(occupancyValidationMessage({ missingColumns: ['timestamp'], invalidCount: 2, issues: [{ rowNumber: 7, reason: 'Occupancy count must be a finite non-negative whole number.' }] }), /Missing columns: timestamp.*2 rows.*Row 7/);
});
