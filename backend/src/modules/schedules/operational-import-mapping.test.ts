import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOperationalBuildingOverride, mapOperationalRows, parseDailyCalendarRow, suggestOperationalMapping } from './operational-import-mapping';
import { operationalImportTransactionFailure, sanitizeOperationalImportErrorMessage } from './operational-import-diagnostics';
import { toDailyCalendarCreateManyInput } from './daily-calendar-persistence';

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
  assert.deepEqual(rows[0], { date: '2016-05-01', working_day: '0', activity: 'Sunday' });
});

test('I-BLEND calendar validation preserves H/L and working-day values with a date-only UTC representation', () => {
  const parsed = parseDailyCalendarRow({ date: '2016-05-01', working_day: '0', activity: 'L' });
  assert.equal(parsed.calendarDate.toISOString(), '2016-05-01T00:00:00.000Z');
  assert.equal(parsed.workingDay, 0);
  assert.equal(parsed.activityCode, 'L');
  assert.throws(() => parseDailyCalendarRow({ date: '2016-02-31', working_day: '1', activity: 'H' }), /valid calendar date/);
  assert.throws(() => parseDailyCalendarRow({ date: '2016-05-01', working_day: '2', activity: 'H' }), /working_day must be 0 or 1/);
  assert.throws(() => parseDailyCalendarRow({ date: '2016-05-01', working_day: '1', activity: 'LOW' }), /H or L/);
});

test('invalid required or unknown mappings fail clearly', () => {
  assert.throws(() => mapOperationalRows('ACADEMIC_TIMETABLE', [{ title: 'Missing fields' }], { activity_name: 'title' }), /day_of_week/);
  assert.throws(() => mapOperationalRows('ACADEMIC_CALENDAR', [{ date: '2027-01-01' }], { title: 'date', event_type: 'date', start_datetime: 'date', end_datetime: 'date', made_up: 'date' }), /Unsupported target field/);
});

test('reviewed organization building override is applied to every row after column mapping', () => {
  const rows = applyOperationalBuildingOverride([{ activity_name: 'Class A', building: 'old source label' }, { activity_name: 'Class B', building: 'other label' }], 'tenant-building-id');
  assert.deepEqual(rows.map(row => row.building_id), ['tenant-building-id', 'tenant-building-id']);
});

test('transaction diagnostics retain safe Prisma context and redact connection credentials', () => {
  const result = operationalImportTransactionFailure({ code: 'P2022', message: 'column missing postgresql://user:secret@localhost/ecogrid_demo token=abc' }, 'persist date-only daily calendar records', 'req-fixture');
  assert.equal(result.status, 503);
  assert.equal(result.diagnostic.code, 'P2022');
  assert.equal(result.diagnostic.errorType, 'Object');
  assert.match(result.publicMessage, /schema is missing or incompatible/);
  assert.match(result.diagnostic.message, /\[database connection redacted\]/);
  assert.doesNotMatch(result.diagnostic.message, /secret|token=abc/);
  assert.equal(sanitizeOperationalImportErrorMessage('Bearer abcdef password:my-secret'), 'Bearer [redacted] password=[redacted]');
  assert.equal(sanitizeOperationalImportErrorMessage('x'.repeat(5000)).length, 4000);
});

test('daily calendar createMany payload includes required tenant ID and only supported scalars', () => {
  const payload = toDailyCalendarCreateManyInput({
    calendarDate: new Date('2017-01-01T00:00:00.000Z'),
    workingDay: 0, // I-BLEND source working_day=0 represents the false/non-working value.
    activityCode: 'L',
    sourceFilename: 'iblend-2017.csv',
    sourceTimezone: 'Asia/Kolkata',
    sourceRow: 2,
  }, 'test-organization', 'test-import-batch');
  assert.deepEqual(payload, {
    organizationId: 'test-organization',
    calendarDate: new Date('2017-01-01T00:00:00.000Z'),
    workingDay: 0,
    activityCode: 'L',
    sourceFilename: 'iblend-2017.csv',
    sourceTimezone: 'Asia/Kolkata',
    sourceRow: 2,
    importBatchId: 'test-import-batch',
  });
  assert.equal('organization' in payload, false);
  assert.equal('title' in payload, false);
  assert.equal('startDatetime' in payload, false);
  assert.equal('endDatetime' in payload, false);
});
