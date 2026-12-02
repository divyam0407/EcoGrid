import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectionPlaceholder,
  isImportMappingReady,
  isValidInspection,
  restoreSessionEntries,
} from './resumable-session.ts';

const inspection = (name) => ({
  name, kind: 'BUILDING_MAINS', status: 'MAPPED', importable: true,
  buildingCode: 'LB', sourceMeterId: 'M1',
  detection: { confidence: 'HIGH', warnings: [], timestampColumn: 'timestamp', valueColumn: 'kwh', unit: 'kWh', measurementType: 'INTERVAL_ENERGY', timestampFormat: 'OFFSET_DATETIME' },
});
const mapping = {
  autoCreate: true, sourceBuildingId: 'LB', sourceMeterId: 'M1', timestampColumn: 'timestamp', valueColumn: 'kwh',
  timestampFormat: 'OFFSET_DATETIME', unit: 'kWh', measurementType: 'INTERVAL_ENERGY', timezone: 'Asia/Kolkata', sourceLicense: 'fixture',
};
const file = { name: 'building.csv', size: 100 };
const manifest = (overrides = {}) => ({ fileId: 'file-1', name: file.name, sizeBytes: file.size, uploadedBytes: 40, mapping, ...overrides });

test('restores a session when every file has valid saved inspection data', () => {
  const restored = restoreSessionEntries([file], [manifest()], { 'file-1': inspection(file.name) });
  assert.equal(restored[0].inspectionValid, true);
  assert.equal(restored[0].inspection.kind, 'BUILDING_MAINS');
  assert.equal(isImportMappingReady(restored[0]), true);
});

test('restores a missing inspection as a clear reinspection state', () => {
  const restored = restoreSessionEntries([file], [manifest()], {});
  assert.equal(restored[0].inspectionValid, false);
  assert.equal(restored[0].status, 'Inspection required');
  assert.match(restored[0].inspection.inspectionError, /Inspection is required/);
  assert.equal(isImportMappingReady(restored[0]), false);
});

test('rejects malformed inspection payloads and does not allow confirmation', () => {
  const restored = restoreSessionEntries([file], [manifest()], { 'file-1': { ...inspection(file.name), detection: null } });
  assert.equal(restored[0].inspectionValid, false);
  assert.equal(isImportMappingReady(restored[0]), false);
});

test('restores incomplete upload offsets exactly for continuation', () => {
  const restored = restoreSessionEntries([file], [manifest({ uploadedBytes: 40 })], { 'file-1': inspection(file.name) });
  assert.equal(restored[0].uploadedBytes, 40);
  assert.equal(restored[0].progress, 40);
  assert.equal(restored[0].status, 'Resume available');
});

test('refuses malformed session manifests without throwing during render preparation', () => {
  assert.throws(() => restoreSessionEntries([file], [manifest({ uploadedBytes: -1 })], {}), /incomplete or does not match/);
  const placeholder = inspectionPlaceholder(file.name);
  assert.equal(isImportMappingReady({ inspection: placeholder, inspectionValid: false, mapping }), false);
  assert.equal(placeholder.detection.confidence, 'REVIEW');
});

test('valid inspection shape requires required fields and matching filename', () => {
  assert.equal(isValidInspection(inspection(file.name), file.name), true);
  assert.equal(isValidInspection({ ...inspection(file.name), detection: { confidence: 'HIGH', warnings: 'bad' } }, file.name), false);
  assert.equal(isValidInspection({ ...inspection(file.name), status: 'INSPECTION_ERROR', inspectionError: 'bad sample' }, file.name), false);
  assert.equal(isValidInspection(inspection('other.csv'), file.name), false);
});

test('known calendar, occupancy, timetable and weather candidates cannot enter the energy pipeline', () => {
  for (const category of ['ACADEMIC_CALENDAR', 'OCCUPANCY', 'OPERATIONAL_TIMETABLE', 'WEATHER_CANDIDATE', 'TRANSFORMER_MEASUREMENTS']) {
    const candidate = { ...inspection(file.name), discovery: { category } };
    assert.equal(isImportMappingReady({ inspection: candidate, inspectionValid: true, mapping }), false, category);
  }
  assert.equal(isImportMappingReady({ inspection: { ...inspection(file.name), discovery: { category: 'ENERGY_READINGS' } }, inspectionValid: true, mapping }), true);
});
