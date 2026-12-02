import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOperationalCsv, suggestOperationalFields } from './operational-import-data.ts';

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
});

test('malformed CSV preview fails with a row or header explanation', () => {
  assert.throws(() => parseOperationalCsv('title,event_type\n"unfinished,EXAMINATION'), /unterminated/);
  assert.throws(() => parseOperationalCsv('title,title\nA,B'), /unique/);
});
