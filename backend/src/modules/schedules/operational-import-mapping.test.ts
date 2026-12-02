import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOperationalBuildingOverride, mapOperationalRows, suggestOperationalMapping } from './operational-import-mapping';

test('weekly timetable mappings normalize source headers and preserve optional context', () => {
  const headers = ['Building ID', 'Course Name', 'Weekday', 'Start', 'End', 'Time Zone', 'Expected Occupancy'];
  const mapping = suggestOperationalMapping('ACADEMIC_TIMETABLE', headers);
  assert.equal(mapping.activity_name, 'Course Name');
  const rows = mapOperationalRows('ACADEMIC_TIMETABLE', [{ 'Building ID': 'b-1', 'Course Name': 'Physics', Weekday: 'Monday', Start: '09:00', End: '10:00', 'Time Zone': 'Asia/Kolkata', 'Expected Occupancy': '32' }], mapping);
  assert.equal(rows[0].activity_name, 'Physics');
  assert.equal(rows[0].expected_occupancy, '32');
});

test('dated calendar mapping preserves explicit event classification and source columns', () => {
  const headers = ['Event', 'Classification', 'Start Date', 'End Date', 'Timezone'];
  const mapping = suggestOperationalMapping('ACADEMIC_CALENDAR', headers);
  const rows = mapOperationalRows('ACADEMIC_CALENDAR', [{ Event: 'Examination week', Classification: 'EXAMINATION', 'Start Date': '2027-01-01 00:00', 'End Date': '2027-01-08 00:00', Timezone: 'Asia/Kolkata' }], mapping);
  assert.equal(rows[0].title, 'Examination week');
  assert.equal(rows[0].event_type, 'EXAMINATION');
});

test('I-BLEND dated calendar with working-day metadata does not require fabricated event fields', () => {
  const headers = ['date', 'working_day', 'activity'];
  const mapping = suggestOperationalMapping('ACADEMIC_CALENDAR', headers);
  const rows = mapOperationalRows('ACADEMIC_CALENDAR', [{ date: '2016-05-01', working_day: '0', activity: 'Sunday' }], mapping);
  assert.deepEqual(rows[0], { start_datetime: '2016-05-01', date: '2016-05-01', working_day: '0', activity: 'Sunday' });
});

test('invalid required or unknown mappings fail clearly', () => {
  assert.throws(() => mapOperationalRows('ACADEMIC_TIMETABLE', [{ title: 'Missing fields' }], { activity_name: 'title' }), /day_of_week/);
  assert.throws(() => mapOperationalRows('ACADEMIC_CALENDAR', [{ date: '2027-01-01' }], { title: 'date', event_type: 'date', start_datetime: 'date', end_datetime: 'date', made_up: 'date' }), /Unsupported target field/);
});

test('reviewed organization building override is applied to every row after column mapping', () => {
  const rows = applyOperationalBuildingOverride([{ activity_name: 'Class A', building: 'old source label' }, { activity_name: 'Class B', building: 'other label' }], 'tenant-building-id');
  assert.deepEqual(rows.map(row => row.building_id), ['tenant-building-id', 'tenant-building-id']);
});
