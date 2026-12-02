import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deterministicCampusInterpretation, interpretCampusFile, reconcileCampusFiles, validateCampusInterpretation } from './campus-discovery';
import { inspectCampusCollection } from './campus-discovery.controller';
import { prisma } from '../../config';
import { authenticate } from '../../middleware/auth';

test('I-BLEND mains and UPS discovery produces evidence-backed distinct source identities', () => {
  const main = deterministicCampusInterpretation({ name: 'boys_hostel_mains.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '1200' }] });
  const ups = deterministicCampusInterpretation({ name: 'boys_hostel_ups.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '100' }] });
  const transformer = deterministicCampusInterpretation({ name: 'transformer_1.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '3000' }] });
  assert.equal(main.category, 'ENERGY_READINGS'); assert.equal(main.confidence, 'HIGH'); assert.ok(main.evidence.some(item => item.includes('IBLEND_BH_MAINS')));
  assert.ok(ups.evidence.some(item => item.includes('IBLEND_BH_UPS')));
  assert.equal(transformer.category, 'TRANSFORMER_MEASUREMENTS'); assert.match(transformer.warning || '', /transformer assets/);
});

test('daily I-BLEND calendar is kept distinct from timetable and retains working_day regardless of activity', () => {
  const proposal = deterministicCampusInterpretation({ name: 'calendar.csv', headers: ['Date', 'working_day', 'activity'], samples: [{ Date: '2025-01-01', working_day: '1', activity: 'low' }] });
  assert.equal(proposal.category, 'ACADEMIC_CALENDAR');
  assert.deepEqual(proposal.proposedMappings, { date: 'Date', working_day: 'working_day', activity: 'activity' });
  assert.match(proposal.warning || '', /not interpreted as a holiday/);
});

test('known schedule, occupancy and weather-like headers are categorized with review warnings', () => {
  assert.equal(deterministicCampusInterpretation({ name: 'unknown.csv', headers: ['weekday', 'start_time', 'end_time'], samples: [] }).category, 'OPERATIONAL_TIMETABLE');
  assert.equal(deterministicCampusInterpretation({ name: 'unknown.csv', headers: ['timestamp', 'occupancy_count'], samples: [] }).category, 'OCCUPANCY');
  const weather = deterministicCampusInterpretation({ name: 'unknown.csv', headers: ['timestamp', 'air_temperature'], samples: [] });
  assert.equal(weather.category, 'WEATHER_CANDIDATE'); assert.match(weather.warning || '', /No I-BLEND weather source/);
});

test('unknown files stay low confidence and provider output is schema and header validated', async () => {
  const summary = { name: 'mystery.csv', headers: ['x', 'y'], samples: [] };
  const unknown = deterministicCampusInterpretation(summary);
  assert.equal(unknown.category, 'UNKNOWN'); assert.equal(unknown.confidence, 'LOW');
  assert.equal(validateCampusInterpretation({ category: 'ENERGY_READINGS', confidence: 'HIGH', evidence: [], proposedMappings: { timestamp: 'secret_field' } }, summary.headers), null);
  const result = await interpretCampusFile(summary, { name: 'test-provider', interpret: async () => ({ sql: 'DROP TABLE' }) });
  assert.equal(result.provider, 'deterministic-fallback'); assert.equal(result.configuredProvider, false); assert.equal(result.proposal.category, 'UNKNOWN');
});

test('mixed collection reconciles multiple buildings, mains/UPS, occupancy, calendar, timetable, weather and transformer files', () => {
  const buildings = [
    { id: 'acb-id', name: 'Academic Building', externalId: 'IBLEND_ACB', meters: [{ id: 'acb-main', meterName: 'Main feeder', externalMeterId: 'IBLEND_ACB_MAINS', meterType: 'MAIN_FEEDER' }] },
    { id: 'bh-id', name: "Boys' Dormitory Building", externalId: 'IBLEND_BH', meters: [{ id: 'bh-main', meterName: 'Main feeder', externalMeterId: 'IBLEND_BH_MAINS', meterType: 'MAIN_FEEDER' }, { id: 'bh-ups', meterName: 'UPS feeder', externalMeterId: 'IBLEND_BH_UPS', meterType: 'UPS_FEEDER' }] },
  ];
  const summaries = [
    { name: 'acad_build_mains.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '1000' }] },
    { name: 'boys_hostel_ups.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '100' }] },
    { name: 'occupancy.csv', headers: ['timestamp', 'occupancy_count', 'building_code'], samples: [{ timestamp: '2016-05-01 09:00:00', occupancy_count: '12', building_code: 'BH' }] },
    { name: 'term.csv', headers: ['Date', 'working_day', 'activity'], samples: [{ Date: '2016-05-01', working_day: '1', activity: 'low' }] },
    { name: 'schedule.csv', headers: ['building_code', 'room', 'activity_name', 'day_of_week', 'start_time', 'end_time'], samples: [{ building_code: 'ACB', room: '101', activity_name: 'Lecture', day_of_week: 'Monday', start_time: '09:00', end_time: '10:00' }] },
    { name: 'station.csv', headers: ['timestamp', 'air_temperature'], samples: [{ timestamp: '2016-05-01T09:00:00Z', air_temperature: '28' }] },
    { name: 'transformer_1.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '3000' }] },
  ];
  const result = reconcileCampusFiles(summaries, buildings, 'IIIT Delhi');
  assert.deepEqual(result.map(file => file.interpretation.category), ['ENERGY_READINGS', 'ENERGY_READINGS', 'OCCUPANCY', 'ACADEMIC_CALENDAR', 'OPERATIONAL_TIMETABLE', 'WEATHER_CANDIDATE', 'TRANSFORMER_MEASUREMENTS']);
  assert.equal(result[0].building.existingId, 'acb-id'); assert.equal(result[0].meter?.existingId, 'acb-main');
  assert.equal(result[1].building.existingId, 'bh-id'); assert.equal(result[1].meter?.existingId, 'bh-ups');
  assert.equal(result[2].building.existingId, 'bh-id');
  assert.equal(result[3].building.match, 'NONE');
  assert.equal(result[4].building.existingId, 'acb-id');
  assert.equal(result[5].importReadiness, 'AWAITING_IMPLEMENTATION');
  assert.equal(result[6].importReadiness, 'AWAITING_IMPLEMENTATION');
});

test('I-BLEND candidates are never silently reconciled into a different organization', () => {
  const summary = { name: 'lecture_build_mains.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '1000' }] };
  const result = reconcileCampusFiles([summary], [{ id: 'x', name: 'Lecture Building', externalId: 'OTHER_CAMPUS_LCB', meters: [] }], 'ABC University');
  assert.equal(result[0].building.match, 'ORGANIZATION_MISMATCH');
  assert.equal(result[0].building.existingId, undefined);
  assert.equal(result[0].importReadiness, 'REVIEW_MAPPING');
});

test('same-name campus entity with a conflicting external ID remains an explicit conflict', () => {
  const summary = { name: 'lecture_build_mains.csv', headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '1000' }] };
  const result = reconcileCampusFiles([summary], [{ id: 'legacy', name: 'Lecture Building', externalId: 'LEGACY_LCB', meters: [] }], 'IIIT Delhi');
  assert.equal(result[0].building.match, 'CONFLICT');
  assert.equal(result[0].building.existingId, undefined);
  assert.equal(result[0].importReadiness, 'REVIEW_MAPPING');
});

test('same-source files with intersecting bounded timestamp samples are flagged as possible overlaps', () => {
  const buildings = [{ id: 'acb-id', name: 'Academic Building', externalId: 'IBLEND_ACB', meters: [{ id: 'main', meterName: 'Main feeder', externalMeterId: 'IBLEND_ACB_MAINS', meterType: 'MAIN_FEEDER' }] }];
  const files = ['acad_build_mains.csv', 'academic_build_copy.csv'].map(name => ({ name, headers: ['timestamp', 'power_w'], samples: [{ timestamp: '2016-05-01 09:00:00', power_w: '1000' }] }));
  const result = reconcileCampusFiles(files, buildings, 'IIIT Delhi');
  assert.deepEqual(result[0].possibleOverlaps, ['academic_build_copy.csv']);
  assert.deepEqual(result[1].possibleOverlaps, ['acad_build_mains.csv']);
});

test('discovery controller scopes existing-building reads to the authenticated organization', async () => {
  const db: any = prisma;
  const previousOrganization = db.organization.findUnique;
  const previousBuildings = db.building.findMany;
  let receivedOrganizationId = '';
  db.organization.findUnique = async ({ where }: any) => { assert.equal(where.id, 'tenant-one'); return { name: 'Campus One' }; };
  db.building.findMany = async ({ where }: any) => { receivedOrganizationId = where.organizationId; return []; };
  let status = 200; let body: any;
  const response: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
  try {
    await inspectCampusCollection({ user: { organizationId: 'tenant-one' }, body: { files: [{ name: 'unknown.csv', headers: ['a'], samples: [] }] } } as any, response);
    assert.equal(status, 200); assert.equal(receivedOrganizationId, 'tenant-one');
    assert.equal(body.files[0].importReadiness, 'UNSUPPORTED');
  } finally { db.organization.findUnique = previousOrganization; db.building.findMany = previousBuildings; }
});

test('discovery controller rejects missing organization context before querying records', async () => {
  let status = 200; let body: any;
  const response: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
  await inspectCampusCollection({ body: { files: [] } } as any, response);
  assert.equal(status, 401);
  assert.match(body.error, /authenticated active organization/);
});

test('unauthorized requests are rejected before discovery controller execution', async () => {
  let status = 200; let body: any; let continued = false;
  const response: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
  await authenticate({ headers: {} } as any, response, () => { continued = true; });
  assert.equal(status, 401); assert.equal(continued, false);
  assert.equal(body.error, 'Authentication required. No token provided.');
});

test('database lookup failures return a sanitized API diagnostic rather than claiming authentication failed', async () => {
  const db: any = prisma; const previousOrganization = db.organization.findUnique; const previousBuildings = db.building.findMany;
  db.organization.findUnique = async () => ({ name: 'Campus One' });
  db.building.findMany = async () => { throw new Error('private database detail'); };
  let status = 200; let body: any;
  const response: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
  try {
    await inspectCampusCollection({ user: { organizationId: 'tenant-one' }, requestId: 'req-safe', body: { files: [{ name: 'unknown.csv', headers: ['a'], samples: [] }] } } as any, response);
    assert.equal(status, 500); assert.doesNotMatch(JSON.stringify(body), /private database detail/);
    assert.equal(body.requestId, 'req-safe');
  } finally { db.organization.findUnique = previousOrganization; db.building.findMany = previousBuildings; }
});
