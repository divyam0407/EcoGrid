import test from 'node:test';
import assert from 'node:assert/strict';
import { appendUniqueOperationalFiles, createOperationalImportForm, operationalUploadMapping, parseOperationalCsv, pendingOperationalFiles, suggestOperationalFields, validateDailyCalendarGroup } from './operational-import-data.ts';

test('CSV preview handles quoted commas, escaped quotes, BOM and embedded newlines', () => {
  const parsed = parseOperationalCsv('\uFEFFtitle,event_type,start_datetime,end_datetime,timezone\r\n"Exam, week",EXAMINATION,"2027-01-01 09:00","2027-01-02 17:00",Asia/Kolkata\r\n"Lab ""A""\nsection",LECTURE,2027-01-03 09:00,2027-01-03 10:00,Asia/Kolkata');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].title, 'Exam, week');
  assert.equal(parsed.rows[1].title, 'Lab "A"\nsection');
});

test('calendar and timetable previews suggest supported headers without guessing missing columns', () => {
  const timetable = suggestOperationalFields('ACADEMIC_TIMETABLE', ['Course Name', 'Weekday', 'Start Time', 'End Time', 'Timezone']);
  assert.equal(timetable.activity_name, 'Course Name');
  assert.equal(timetable.day_of_week, 'Weekday');
  assert.equal(timetable.building_id, undefined);
  const calendar = suggestOperationalFields('ACADEMIC_CALENDAR', ['date', 'working_day', 'activity']);
  assert.equal(calendar.working_day, 'working_day');
  assert.equal(calendar.activity, 'activity');
  assert.equal(calendar.start_datetime, undefined);
});

test('calendar upload form sends exactly one named CSV with daily mappings per request', () => {
  const file = new File(['Date,working_day,activity\n2016-05-01,1,L'], 'calendar-2016.csv', { type: 'text/csv' });
  const mapping = { date: 'Date', working_day: 'working_day', activity: 'activity' };
  const form = createOperationalImportForm(file, mapping);
  assert.equal(form.getAll('file').length, 1);
  assert.equal(form.get('file').name, 'calendar-2016.csv');
  assert.deepEqual(JSON.parse(form.get('fieldMapping')), mapping);
  assert.equal('start_datetime' in JSON.parse(form.get('fieldMapping')), false);
  assert.deepEqual(operationalUploadMapping('ACADEMIC_CALENDAR', { ...mapping, start_datetime: 'Date', title: 'activity' }), mapping);
});

test('malformed CSV preview fails with a row or header explanation', () => {
  assert.throws(() => parseOperationalCsv('title,event_type\n"unfinished,EXAMINATION'), /unterminated/);
  assert.throws(() => parseOperationalCsv('title,title\nA,B'), /unique/);
});

test('five annual I-BLEND files validate as one continuous 1,614-date calendar group', () => {
  const files = [
    'calender_year_2013_(1).csv', 'calender_year_2014_(2).csv', 'calender_year_2015_(1).csv',
    'calender_year_2016_(2).csv', 'calender_year_2017_(2).csv',
  ].map(filename => ({ filename, rows: [], mapping: { date: 'Date', working_day: 'working_day', activity: 'activity' } }));
  for (let date = new Date('2013-08-01T00:00:00Z'), end = new Date('2017-12-31T00:00:00Z'); date <= end; date = new Date(date.getTime() + 86400000)) {
    const value = date.toISOString().slice(0, 10);
    const year = Number(value.slice(0, 4));
    const file = files[year - 2013];
    file.rows.push({ Date: value, working_day: value.endsWith('-01') ? '0' : '1', activity: value.endsWith('-01') ? 'L' : 'H' });
  }
  const result = validateDailyCalendarGroup(files);
  assert.equal(result.rows, 1614);
  assert.equal(result.validRows, 1614);
  assert.equal(result.uniqueDates, 1614);
  assert.equal(result.expectedRows, 1614);
  assert.equal(result.completeSourceSet, true);
  assert.equal(result.rowCountMismatch, false);
  assert.deepEqual(result.missingDates, []);
  assert.deepEqual(result.outOfRangeDates, []);
  assert.equal(files[0].rows[0].working_day, '0');
  assert.equal(files[0].rows[0].activity, 'L');
});

test('cross-file exact date duplicates are safely identified and conflicting values require review', () => {
  const mapping = { date: 'Date', working_day: 'working_day', activity: 'activity' };
  const first = { filename: 'calender_year_2013_(1).csv', mapping, rows: [{ Date: '2013-08-01', working_day: '1', activity: 'L' }] };
  const exact = { filename: 'calender_year_2014_(2).csv', mapping, rows: [{ Date: '2013-08-01', working_day: '1', activity: 'L' }] };
  const conflict = { filename: 'calender_year_2015_(1).csv', mapping, rows: [{ Date: '2013-08-01', working_day: '0', activity: 'L' }] };
  const exactResult = validateDailyCalendarGroup([first, exact]);
  assert.equal(exactResult.exactDuplicates.length, 1);
  assert.equal(exactResult.conflicts.length, 0);
  const conflictResult = validateDailyCalendarGroup([first, conflict]);
  assert.equal(conflictResult.conflicts[0].date, '2013-08-01');
  assert.equal(conflictResult.conflicts[0].files.length, 2);
});

test('daily calendar validation reports invalid dates, working-day values and activity codes', () => {
  const result = validateDailyCalendarGroup([{ filename: 'bad.csv', mapping: { date: 'Date', working_day: 'working_day', activity: 'activity' }, rows: [
    { Date: '2017-02-30', working_day: '2', activity: 'L' },
    { Date: '2017-02-28', working_day: '1.0', activity: 'low' },
  ] }]);
  assert.equal(result.invalidRows.length, 2);
  assert.match(result.invalidRows[0].reason, /valid YYYY-MM-DD/);
  assert.match(result.invalidRows[0].reason, /working_day must be 0 or 1/);
  assert.match(result.invalidRows[1].reason, /activity must be H or L/);
});

test('adding annual files one at a time retains one session and excludes successful files from retry', () => {
  const file = (name, status = 'READY') => ({ file: { name, size: 100, lastModified: 10 }, status });
  let session = [];
  for (const name of ['calender_year_2013_(1).csv', 'calender_year_2014_(2).csv', 'calender_year_2015_(1).csv', 'calender_year_2016_(2).csv', 'calender_year_2017_(2).csv']) {
    session = appendUniqueOperationalFiles(session, [file(name)]);
  }
  session = appendUniqueOperationalFiles(session, [file('calender_year_2017_(2).csv')]);
  assert.equal(session.length, 5);
  session[1].status = 'IMPORTED';
  session[2].status = 'FAILED';
  const retry = pendingOperationalFiles(session);
  assert.equal(retry.length, 4);
  assert.ok(!retry.some(entry => entry.file.name === 'calender_year_2014_(2).csv'));
});
