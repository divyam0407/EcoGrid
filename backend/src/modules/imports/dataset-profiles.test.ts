import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIBlendFile, detectIBlendColumns, IBLEND_PROFILE } from './dataset-profiles';
import { parseMappedTimestamp } from './resumable-import';
import { ensureIBlendStructure, inspectIBlendFiles, verifyIBlendAdmin } from './iblend-workspace';
import { prisma } from '../../config';

test('I-BLEND filename profile recognizes individual, UPS, transformer, aggregate and metadata classes', () => {
  const cases: Array<[string, string[], string]> = [
    ['acad_build_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'], ['boys_hostel_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'],
    ['boys_hostel_ups.csv', ['timestamp', 'power_w'], 'BUILDING_UPS'], ['girls_hostel_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'],
    ['girls_hostel_ups.csv', ['timestamp', 'power_w'], 'BUILDING_UPS'], ['facilities_build_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'],
    ['lecture_build_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'], ['library_build_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'],
    ['mess_build_mains.csv', ['timestamp', 'power_w'], 'BUILDING_MAINS'], ['transformer_1.csv', ['timestamp', 'power_w'], 'TRANSFORMER'],
    ['transformer_2.csv', ['timestamp', 'power_w'], 'TRANSFORMER'], ['transformer_3.csv', ['timestamp', 'power_w'], 'TRANSFORMER'],
    ['all_buildings_power.csv', ['timestamp', 'power_w'], 'BUILDING_AGGREGATE'], ['all_transformer_power.csv', ['timestamp', 'power_w'], 'TRANSFORMER_AGGREGATE'],
    ['data_present_status_buildings.csv', ['building', 'present'], 'COVERAGE_METADATA'], ['data_present_status_transformers.csv', ['transformer', 'present'], 'COVERAGE_METADATA'],
    ['mystery.csv', ['timestamp', 'power_w'], 'UNKNOWN'],
  ];
  for (const [name, headers, kind] of cases) assert.equal(classifyIBlendFile(name, headers).kind, kind, name);
  assert.equal(classifyIBlendFile('boys_hostel_ups.csv', ['timestamp', 'power_w']).meterType, 'UPS_FEEDER');
  assert.equal(classifyIBlendFile('transformer_1.csv', ['timestamp', 'power_w']).sourceMeterId, undefined);
  assert.equal(IBLEND_PROFILE.buildings.length, 7);
});

test('column inspection detects explicit power units, timestamp representations and rejects uncertain units', () => {
  const local = detectIBlendColumns(['timestamp', 'power_w', 'voltage_v'], [{ timestamp: '2016-05-01 09:00:00', power_w: '60000' }]);
  assert.equal(local.timestampFormat, 'LOCAL_DATETIME'); assert.equal(local.unit, 'W'); assert.equal(local.measurementType, 'INSTANTANEOUS_POWER'); assert.equal(local.confidence, 'HIGH');
  assert.equal(detectIBlendColumns(['timestamp', 'power'], [{ timestamp: '1462095000', power: '60000' }]).timestampFormat, 'UNIX_SECONDS');
  assert.equal(detectIBlendColumns(['timestamp', 'power'], [{ timestamp: '1462095000.0', power: '60000' }]).timestampFormat, 'UNIX_SECONDS');
  assert.equal(detectIBlendColumns(['timestamp', 'power_w'], [{ timestamp: '1462095000000', power_w: '60000' }]).timestampFormat, 'UNIX_MILLISECONDS');
  assert.equal(detectIBlendColumns(['timestamp', 'power'], [{ timestamp: '2016-05-01 09:00:00', power: '60000' }]).confidence, 'REVIEW');
  const cumulative = detectIBlendColumns(['timestamp', 'energy_kwh'], [{ timestamp: '2016-05-01 09:00:00', energy_kwh: '4.2' }]);
  assert.equal(cumulative.measurementType, undefined); assert.ok(cumulative.warnings.some((warning) => warning.includes('cumulative')));
});

test('Unix epoch interpretations normalize to UTC and local timestamps are not offset twice', () => {
  assert.equal(parseMappedTimestamp('1462095000', 'Asia/Kolkata', 'UNIX_SECONDS').toISOString(), '2016-05-01T09:30:00.000Z');
  assert.equal(parseMappedTimestamp('1462095000000', 'Asia/Kolkata', 'UNIX_MILLISECONDS').toISOString(), '2016-05-01T09:30:00.000Z');
  assert.equal(parseMappedTimestamp('2016-05-01 09:00:00', 'Asia/Kolkata', 'LOCAL_DATETIME').toISOString(), '2016-05-01T03:30:00.000Z');
  assert.throws(() => parseMappedTimestamp('2040-01-01', 'Asia/Kolkata', 'UNIX_SECONDS'));
});

test('structure creation reuses the authenticated organization and only creates selected source assets idempotently', async () => {
  const orgs = [{ id: 'iiit-org', name: 'IIIT Delhi' }, { id: 'abc-org', name: 'ABC University' }];
  const members = [{ organizationId: 'iiit-org', userId: 'admin-a', role: 'ORG_ADMIN', status: 'ACTIVE' }];
  const buildings: any[] = [], meters: any[] = []; let id = 0; const nextId = () => `mock-${++id}`;
  const tx: any = {
    $queryRaw: async (query: TemplateStringsArray, organizationId: string) => { assert.match(query[0], /SELECT 1 AS locked FROM pg_advisory_xact_lock/); assert.equal(organizationId, 'iiit-org'); return [{ locked: 1 }]; },
    organization: { findUnique: async ({ where }: any) => orgs.find(o => o.id === where.id) || null },
    organizationMember: { findFirst: async ({ where }: any) => members.find(m => m.organizationId === where.organizationId && m.userId === where.userId && m.status === 'ACTIVE') || null },
    building: { findFirst: async ({ where }: any) => buildings.find(b => b.organizationId === where.organizationId && b.externalId === where.externalId) || null, create: async ({ data }: any) => { const row = { id: nextId(), ...data }; buildings.push(row); return row; } },
    meter: { findFirst: async ({ where }: any) => meters.find(m => m.organizationId === where.organizationId && m.buildingId === where.buildingId && m.externalMeterId === where.externalMeterId) || null, create: async ({ data }: any) => { const row = { id: nextId(), ...data }; meters.push(row); return row; } },
  };
  const admin = { id: 'admin-a', organizationId: 'iiit-org', role: 'ORG_ADMIN' };
  assert.equal((await verifyIBlendAdmin(tx, admin)).id, 'iiit-org');
  const selected = [{ buildingCode: 'BH', sourceMeterId: 'IBLEND_BH_MAINS' }, { buildingCode: 'BH', sourceMeterId: 'IBLEND_BH_UPS' }, { buildingCode: 'ACB', sourceMeterId: 'IBLEND_ACB_MAINS' }];
  const first = await ensureIBlendStructure(tx, 'iiit-org', selected);
  assert.equal(first.size, 3); assert.equal(buildings.length, 2); assert.equal(meters.length, 3);
  assert.ok(meters.some(m => m.externalMeterId === 'IBLEND_BH_UPS' && m.meterType === 'UPS_FEEDER'));
  const second = await ensureIBlendStructure(tx, 'iiit-org', selected);
  assert.equal(second.size, 3); assert.equal(buildings.length, 2); assert.equal(meters.length, 3);
  await assert.rejects(() => verifyIBlendAdmin(tx, { ...admin, organizationId: 'abc-org' }), /must be IIIT Delhi/);
  await assert.rejects(() => ensureIBlendStructure(tx, 'iiit-org', [{ buildingCode: 'BH', sourceMeterId: 'IBLEND_TRANSFORMER_1' }]), /Unsupported I-BLEND source mapping/);
});

test('inspection returns an automatic building and meter preview for the nine supported mains and UPS filenames', async () => {
  const names=['acad_build_mains.csv','boys_hostel_mains.csv','boys_hostel_ups.csv','mess_build_mains.csv','girls_hostel_mains.csv','girls_hostel_ups.csv','library_build_mains.csv','lecture_build_mains.csv','facilities_build_mains.csv'];
  const files=names.map(name=>({name,headers:['timestamp','power_w'],samples:[{timestamp:'2016-05-01 09:00:00',power_w:'1000'},{timestamp:'2016-05-01 09:01:00',power_w:'1200'}]}));
  const db:any=prisma,previous=db.organization.findUnique;db.organization.findUnique=async()=>({name:'IIIT Delhi'});
  let status=200,body:any;const res:any={status(code:number){status=code;return this;},json(value:any){body=value;return this;}};
  try {
    await inspectIBlendFiles({user:{id:'user-a',organizationId:'iiit-org',role:'ORG_ADMIN'},body:{files}} as any,res);
    assert.equal(status,200);assert.equal(body.files.length,9);assert.ok(body.files.every((file:any)=>file.importable));
    assert.equal(new Set(body.files.map((file:any)=>file.buildingCode)).size,7);
    assert.equal(body.files.filter((file:any)=>file.kind==='BUILDING_UPS').length,2);
    assert.ok(body.files.every((file:any)=>file.buildingName&&file.meterName&&file.sourceMeterId));
    body=undefined;status=200;
    await inspectIBlendFiles({user:{id:'user-a',organizationId:'iiit-org',role:'ORG_ADMIN'},body:{files:[{name:'broken.csv',headers:[3],samples:[]}]}} as any,res);
    assert.equal(status,200);assert.equal(body.files[0].status,'INSPECTION_ERROR');assert.match(body.files[0].inspectionError,/Headers/);
  } finally {db.organization.findUnique=previous;}
});
