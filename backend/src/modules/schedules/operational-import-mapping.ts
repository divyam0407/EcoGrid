export type OperationalImportKind = 'ACADEMIC_TIMETABLE' | 'ACADEMIC_CALENDAR';

export type OperationalFieldMapping = Record<string, string>;

export function parseDailyCalendarRow(row: Record<string, string>) {
  const date = row.date || '';
  const workingDay = row.working_day || '';
  const activity = row.activity || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date must use YYYY-MM-DD.');
  const [year, month, day] = date.split('-').map(Number);
  const dateOnly = new Date(Date.UTC(year, month - 1, day));
  if (dateOnly.toISOString().slice(0, 10) !== date) throw new Error('Date is not a valid calendar date.');
  if (!['0', '1'].includes(workingDay)) throw new Error('working_day must be 0 or 1.');
  if (!['H', 'L'].includes(activity)) throw new Error('activity must preserve a supported source code: H or L.');
  return { calendarDate: dateOnly, workingDay: Number(workingDay), activityCode: activity };
}

const FIELD_ALIASES: Record<OperationalImportKind, Record<string, string[]>> = {
  ACADEMIC_TIMETABLE: {
    building_id: ['building_id'], building: ['building', 'building_name'], room_id: ['room_id'], room: ['room', 'room_number'], department_id: ['department_id'], department: ['department', 'department_name'],
    activity_name: ['activity_name', 'class_name', 'course_name', 'activity'],
    activity_type: ['activity_type', 'class_type'], day_of_week: ['day_of_week', 'weekday', 'day'],
    date: ['date'], start_time: ['start_time', 'start'], end_time: ['end_time', 'end'],
    timezone: ['timezone', 'time_zone'], recurrence: ['recurrence', 'recurrence_rule'],
    recurrence_end: ['recurrence_end'], expected_occupancy: ['expected_occupancy'], status: ['status'],
  },
  ACADEMIC_CALENDAR: {
    building_id: ['building_id'], building: ['building', 'building_name'], room_id: ['room_id'], room: ['room', 'room_number'], department_id: ['department_id'], department: ['department', 'department_name'],
    title: ['title', 'event', 'event_name'], event_type: ['event_type', 'activity_type', 'classification'],
    start_datetime: ['start_datetime', 'start_date'], end_datetime: ['end_datetime', 'end_date'],
    timezone: ['timezone', 'time_zone'], all_day: ['all_day'], status: ['status'],
    date: ['date'], activity: ['activity'], working_day: ['working_day'],
  },
};

export function normalizeOperationalHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function suggestOperationalMapping(kind: OperationalImportKind, headers: string[]): OperationalFieldMapping {
  const byNormalized = new Map(headers.map(header => [normalizeOperationalHeader(header), header]));
  const mapping: OperationalFieldMapping = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES[kind])) {
    const match = aliases.map(alias => byNormalized.get(alias)).find(Boolean);
    if (match) mapping[field] = match;
  }
  return mapping;
}

export function mapOperationalRows(kind: OperationalImportKind, rows: Record<string, string>[], mapping: OperationalFieldMapping): Record<string, string>[] {
  const aliases = FIELD_ALIASES[kind];
  const available = new Set(rows.length ? Object.keys(rows[0]).map(normalizeOperationalHeader) : []);
  const required = kind === 'ACADEMIC_TIMETABLE'
    ? ['activity_name', 'day_of_week', 'start_time', 'end_time', 'timezone']
    : ['title', 'event_type', 'start_datetime', 'end_datetime'];
  const isDailyBlendCalendar = kind === 'ACADEMIC_CALENDAR'
    && ['date', 'activity', 'working_day'].every(field => mapping[field] && available.has(normalizeOperationalHeader(mapping[field])));
  if (!isDailyBlendCalendar) for (const field of required) {
    const source = mapping[field];
    if (!source || !available.has(normalizeOperationalHeader(source))) throw new Error(`Map a source column to ${field}.`);
  }
  for (const [field, source] of Object.entries(mapping)) {
    if (!(field in aliases)) throw new Error(`Unsupported target field ${field}.`);
    if (source && !available.has(normalizeOperationalHeader(source))) throw new Error(`Mapped source column for ${field} was not found.`);
  }
  return rows.map(row => {
    const normalizedRow = new Map(Object.entries(row).map(([header, value]) => [normalizeOperationalHeader(header), value]));
    return Object.fromEntries(Object.entries(mapping).map(([target, source]) => [target, normalizedRow.get(normalizeOperationalHeader(source)) ?? '']));
  });
}

export function applyOperationalBuildingOverride(rows: Record<string, string>[], buildingId: string): Record<string, string>[] {
  return rows.map(row => ({ ...row, building_id: buildingId }));
}
