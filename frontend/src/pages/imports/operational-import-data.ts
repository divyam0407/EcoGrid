export type OperationalKind = 'ACADEMIC_TIMETABLE' | 'ACADEMIC_CALENDAR';

export function createOperationalImportForm(file: File, mapping: Record<string, string>) {
  const form = new FormData();
  form.set('fieldMapping', JSON.stringify(mapping));
  form.set('file', file, file.name);
  return form;
}

export function isDailyCalendarMapping(mapping: Record<string, string>) {
  return ['date', 'working_day', 'activity'].every(field => Boolean(mapping[field]));
}

export function operationalUploadMapping(kind: OperationalKind, mapping: Record<string, string>) {
  if (kind === 'ACADEMIC_CALENDAR' && isDailyCalendarMapping(mapping)) {
    return { date: mapping.date, working_day: mapping.working_day, activity: mapping.activity };
  }
  return { ...mapping };
}

export function parseOperationalCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const input = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index++;
      row.push(field); field = '';
      if (row.some(value => value.length)) records.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.');
  row.push(field);
  if (row.some(value => value.length)) records.push(row);
  const headers = records.shift()?.map(value => value.trim()) || [];
  if (!headers.length || headers.some(value => !value) || new Set(headers.map(value => value.toLowerCase())).size !== headers.length) throw new Error('CSV needs a header row with unique, non-empty column names.');
  const rows = records.map((values, index) => {
    if (values.length !== headers.length) throw new Error(`CSV row ${index + 2} has ${values.length} columns; expected ${headers.length}.`);
    return Object.fromEntries(headers.map((header, column) => [header, values[column]]));
  });
  if (!rows.length) throw new Error('CSV contains no data rows.');
  return { headers, rows };
}

export const operationalFields: Record<OperationalKind, Array<{ key: string; label: string; required: boolean }>> = {
  ACADEMIC_TIMETABLE: [
    { key: 'building_id', label: 'Building ID', required: false }, { key: 'building', label: 'Building name', required: false },
    { key: 'room_id', label: 'Room ID', required: false }, { key: 'room', label: 'Room number', required: false },
    { key: 'department_id', label: 'Department ID', required: false }, { key: 'department', label: 'Department name', required: false }, { key: 'activity_name', label: 'Activity / course', required: true },
    { key: 'activity_type', label: 'Activity type', required: false }, { key: 'day_of_week', label: 'Day of week', required: true },
    { key: 'date', label: 'Date (one-off schedule)', required: false }, { key: 'start_time', label: 'Start time', required: true },
    { key: 'end_time', label: 'End time', required: true }, { key: 'timezone', label: 'IANA timezone', required: true },
    { key: 'recurrence', label: 'Recurrence (WEEKLY / NONE)', required: false }, { key: 'recurrence_end', label: 'Recurrence end', required: false },
    { key: 'expected_occupancy', label: 'Expected occupancy (not observed)', required: false }, { key: 'status', label: 'Status', required: false },
  ],
  ACADEMIC_CALENDAR: [
    { key: 'building_id', label: 'Building ID', required: false }, { key: 'building', label: 'Building name', required: false },
    { key: 'room_id', label: 'Room ID', required: false }, { key: 'room', label: 'Room number', required: false },
    { key: 'department_id', label: 'Department ID', required: false }, { key: 'department', label: 'Department name', required: false }, { key: 'title', label: 'Event / activity title', required: true },
    { key: 'event_type', label: 'Event classification', required: true }, { key: 'start_datetime', label: 'Start date/time', required: true },
    { key: 'end_datetime', label: 'End date/time', required: false }, { key: 'date', label: 'Date (I-BLEND daily calendar)', required: false },
    { key: 'working_day', label: 'Working day value (I-BLEND)', required: false }, { key: 'activity', label: 'Activity (I-BLEND)', required: false },
    { key: 'timezone', label: 'IANA timezone', required: false }, { key: 'all_day', label: 'All day', required: false }, { key: 'status', label: 'Status', required: false },
  ],
};

const aliases: Record<string, string[]> = {
  building_id: ['building_id'], building: ['building', 'building_name'], room_id: ['room_id'], room: ['room', 'room_number'], department_id: ['department_id'], department: ['department', 'department_name'],
  activity_name: ['activity_name', 'course_name', 'class_name', 'activity'], activity_type: ['activity_type', 'class_type'],
  day_of_week: ['day_of_week', 'weekday', 'day'], date: ['date'], start_time: ['start_time', 'start'], end_time: ['end_time', 'end'],
  timezone: ['timezone', 'time_zone'], recurrence: ['recurrence', 'recurrence_rule'], recurrence_end: ['recurrence_end'],
  expected_occupancy: ['expected_occupancy'], status: ['status'], title: ['title', 'event', 'event_name'],
  event_type: ['event_type', 'activity_type', 'classification'], start_datetime: ['start_datetime', 'start_date'],
  end_datetime: ['end_datetime', 'end_date'], all_day: ['all_day'], working_day: ['working_day'], activity: ['activity'],
};
const normalize = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, '_');

export function suggestOperationalFields(kind: OperationalKind, headers: string[]) {
  const byName = new Map(headers.map(header => [normalize(header), header]));
  const mapping: Record<string, string> = {};
  for (const field of operationalFields[kind]) {
    const match = (aliases[field.key] || [field.key]).map(alias => byName.get(alias)).find(Boolean);
    if (match) mapping[field.key] = match;
  }
  if (kind === 'ACADEMIC_CALENDAR' && isDailyCalendarMapping(mapping)) delete mapping.start_datetime;
  return mapping;
}

const IBLEND_CALENDAR_FILES = ['calender_year_2013_(1).csv', 'calender_year_2014_(2).csv', 'calender_year_2015_(1).csv', 'calender_year_2016_(2).csv', 'calender_year_2017_(2).csv'];
const IBLEND_CALENDAR_START = '2013-08-01';
const IBLEND_CALENDAR_END = '2017-12-31';
const dateIsValid = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === value;
};

export type DailyCalendarFileInput = { filename: string; rows: Record<string, string>[]; mapping: Record<string, string> };
export type DailyCalendarIssue = { filename: string; rowNumber: number; date: string; reason: string };

export function appendUniqueOperationalFiles<T extends { file: { name: string; size: number; lastModified: number } }>(current: T[], additions: T[]) {
  const seen = new Set(current.map(entry => `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`));
  return [...current, ...additions.filter(entry => {
    const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })];
}

export function pendingOperationalFiles<T extends { status?: string; error?: string }>(entries: T[]) {
  return entries.filter(entry => !entry.error && entry.status !== 'IMPORTED');
}

/** Validates a selected I-BLEND daily calendar group without changing source values. */
export function validateDailyCalendarGroup(files: DailyCalendarFileInput[]) {
  const candidates = files.filter(file => ['date', 'working_day', 'activity'].some(field => Boolean(file.mapping[field])));
  const dateValues = new Map<string, { workingDay: string; activity: string; filename: string; rowNumber: number }>();
  const invalidRows: DailyCalendarIssue[] = [];
  const conflicts: Array<{ date: string; files: string[]; sourceRows: number[] }> = [];
  const exactDuplicates: DailyCalendarIssue[] = [];
  let rows = 0;
  let validRows = 0;
  for (const file of candidates) {
    for (const field of ['date', 'working_day', 'activity']) {
      if (!file.mapping[field] || !file.rows.some(row => Object.prototype.hasOwnProperty.call(row, file.mapping[field]))) {
        invalidRows.push({ filename: file.filename, rowNumber: 1, date: '', reason: `Required ${field} source column is not mapped.` });
      }
    }
    for (const [index, row] of file.rows.entries()) {
      rows++;
      const date = row[file.mapping.date] ?? '';
      const workingDay = row[file.mapping.working_day] ?? '';
      const activity = row[file.mapping.activity] ?? '';
      const errors = [
        !dateIsValid(date) ? 'Date must be a valid YYYY-MM-DD calendar date.' : '',
        !['0', '1'].includes(workingDay) ? 'working_day must be 0 or 1.' : '',
        !['H', 'L'].includes(activity) ? 'activity must be H or L.' : '',
      ].filter(Boolean);
      if (errors.length) { invalidRows.push({ filename: file.filename, rowNumber: index + 2, date, reason: errors.join(' ') }); continue; }
      validRows++;
      const previous = dateValues.get(date);
      if (!previous) dateValues.set(date, { workingDay, activity, filename: file.filename, rowNumber: index + 2 });
      else if (previous.workingDay === workingDay && previous.activity === activity) exactDuplicates.push({ filename: file.filename, rowNumber: index + 2, date, reason: `Exact duplicate of ${previous.filename} row ${previous.rowNumber}; it will be skipped.` });
      else {
        const existing = conflicts.find(conflict => conflict.date === date);
        if (existing) { existing.files.push(file.filename); existing.sourceRows.push(index + 2); }
        else conflicts.push({ date, files: [previous.filename, file.filename], sourceRows: [previous.rowNumber, index + 2] });
      }
    }
  }
  const selectedNames = new Set(files.map(file => file.filename.toLowerCase()));
  const completeSourceSet = IBLEND_CALENDAR_FILES.every(name => selectedNames.has(name));
  const knownDates = new Set(dateValues.keys());
  const missingDates: string[] = [];
  if (completeSourceSet) {
    for (let date = new Date(`${IBLEND_CALENDAR_START}T00:00:00Z`), end = new Date(`${IBLEND_CALENDAR_END}T00:00:00Z`); date <= end; date = new Date(date.getTime() + 86400000)) {
      const key = date.toISOString().slice(0, 10);
      if (!knownDates.has(key)) missingDates.push(key);
    }
  }
  const rowCountMismatch = completeSourceSet && rows !== 1614;
  return { isDailyCalendar: candidates.length > 0, fileCount: candidates.length, rows, validRows, uniqueDates: knownDates.size,
    invalidRows, exactDuplicates, conflicts, completeSourceSet, expectedRows: completeSourceSet ? 1614 : null,
    rowCountMismatch, missingDates, outOfRangeDates: completeSourceSet ? [...knownDates].filter(date => date < IBLEND_CALENDAR_START || date > IBLEND_CALENDAR_END) : [] };
}

