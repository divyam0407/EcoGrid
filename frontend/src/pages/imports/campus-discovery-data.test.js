import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCampusHandoff, inspectCampusFiles } from './operational-csv.ts';

const csvFile = (name, text) => {
  const blob = new Blob([text], { type: 'text/csv' });
  Object.defineProperty(blob, 'name', { value: name });
  return blob;
};

test('mixed collection inspection reuses the shared CSV parser and returns bounded header/sample summaries', async () => {
  const files = [
    csvFile('acad_build_mains.csv', 'timestamp,power_w\n2016-05-01 09:00:00,1200\n'),
    csvFile('calendar.csv', 'Date,working_day,activity\n2016-05-01,1,low\n'),
    csvFile('notes.txt', 'not csv'),
  ];
  const result = await inspectCampusFiles(files);
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items[1].summary.headers, ['Date', 'working_day', 'activity']);
  assert.equal(result.items[1].summary.samples[0].activity, 'low');
  assert.match(result.errors[0], /unsupported extension/);
});

test('review corrections are preserved in category handoff with the original File objects', () => {
  const file = csvFile('calendar.csv', 'Date,working_day,activity\n2025-01-01,1,low\n');
  const entry = { file, columnMappings: { date: 'Date', working_day: 'working_day', activity: 'activity' }, buildingId: 'building-reviewed', meterId: '', proposal: { building: { existingId: '' } } };
  const handoff = buildCampusHandoff('ACADEMIC_CALENDAR', [entry]);
  assert.equal(handoff.category, 'ACADEMIC_CALENDAR');
  assert.equal(handoff.files[0], file);
  assert.deepEqual(handoff.mappings['calendar.csv'], entry.columnMappings);
  assert.equal(handoff.buildingMappings['calendar.csv'], 'building-reviewed');
  assert.throws(() => buildCampusHandoff('WEATHER_CANDIDATE', [entry]), /does not have an existing importer/);
});
