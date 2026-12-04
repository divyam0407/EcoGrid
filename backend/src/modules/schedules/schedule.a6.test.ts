import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import app from '../../app';
import { config, prisma } from '../../config';
import { parseTimestamp } from './schedule.controller';

let server: any; let base = ''; let orgA: any; let orgB: any; let user: any; let viewer: any; let buildingA: any; let roomA: any; let meterA: any; let meterBuilding: any; let token = '';
const csvFile = (text: string, name: string) => { const f = new FormData(); f.append('file', new Blob([text], { type: 'text/csv' }), name); return f; };
const auth = () => ({ authorization: `Bearer ${token}` });
const roleAuth = (role: string, organizationId = orgA?.id) => {
  const actor = role === 'VIEWER' ? viewer : user;
  return { authorization: `Bearer ${jwt.sign({ id: actor.id, email: actor.email, name: actor.name, role, organizationId }, config.jwtSecret)}` };
};

before(async () => {
  const db = new URL(process.env.DATABASE_URL || '');
  if (db.pathname !== '/ecogrid_a6_test') throw new Error('A6 integration tests are restricted to ecogrid_a6_test.');
  orgA = await prisma.organization.create({ data: { name: 'IIIT Delhi A6 test org A', timezone: 'Asia/Kolkata' } });
  orgB = await prisma.organization.create({ data: { name: 'A6 test org B', timezone: 'UTC' } });
  user = await prisma.user.create({ data: { name: 'A6 tester', email: `a6-${Date.now()}@example.invalid`, passwordHash: 'not-used' } });
  viewer = await prisma.user.create({ data: { name: 'A6 viewer', email: `a6-viewer-${Date.now()}@example.invalid`, passwordHash: 'not-used' } });
  await prisma.organizationMember.create({ data: { organizationId: orgA.id, userId: user.id, role: 'ORG_ADMIN', status: 'ACTIVE' } });
  await prisma.organizationMember.create({ data: { organizationId: orgA.id, userId: viewer.id, role: 'VIEWER', status: 'ACTIVE' } });
  buildingA = await prisma.building.create({ data: { organizationId: orgA.id, name: 'Academic Building', externalId: 'IBLEND_ACB' } });
  await prisma.organizationSubscription.create({data:{organizationId:orgA.id,planKey:'ENTERPRISE',status:'LEGACY'}});
  roomA = await prisma.room.create({ data: { organizationId: orgA.id, buildingId: buildingA.id, roomNumber: 'A6-101' } });
  meterA = await prisma.meter.create({ data: { organizationId: orgA.id, buildingId: buildingA.id, roomId: roomA.id, meterName: 'A6 test meter' } });
  meterBuilding = await prisma.meter.create({ data: { organizationId: orgA.id, buildingId: buildingA.id, meterName: 'A6 building feeder', meterType: 'MAIN_FEEDER' } });
  token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: 'ORG_ADMIN', organizationId: orgA.id }, config.jwtSecret);
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});

after(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (orgA || orgB) {
    const ids = [orgA?.id, orgB?.id].filter(Boolean);
    const sourceFiles = await prisma.importFile.findMany({ where: { batch: { organizationId: { in: ids } } }, select: { storagePath: true } });
    await prisma.occupancyRecord.deleteMany({ where: { organizationId: { in: ids } } });
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
    for (const record of sourceFiles) {
      const allowed = orgA?.id ? path.resolve(config.importStorageDir, 'operational', orgA.id) : '';
      if (record.storagePath.startsWith(`${allowed}${path.sep}`)) await fs.unlink(record.storagePath).catch(() => undefined);
      const resumable = path.resolve(config.importStorageDir, 'resumable');
      const candidate = path.resolve(record.storagePath);
      if (candidate.startsWith(`${resumable}${path.sep}`) && /^[0-9a-f-]{36}-[0-9a-f-]{36}\.csv\.part$/i.test(path.basename(candidate))) await fs.unlink(candidate).catch(() => undefined);
    }
    if (orgA?.id) await fs.rm(path.resolve(config.importStorageDir, 'operational', orgA.id), { recursive: true, force: true });
  }
  await prisma.user.deleteMany({ where: { id: { in: [user?.id, viewer?.id].filter(Boolean) } } });
  await prisma.$disconnect();
});

test('timezone parsing accepts explicit offsets and rejects DST folds and gaps', () => {
  assert.equal(parseTimestamp('2027-01-01T09:00:00Z', 'America/New_York').toISOString(), '2027-01-01T09:00:00.000Z');
  assert.throws(() => parseTimestamp('2026-11-01 01:30', 'America/New_York'), /Ambiguous/);
  assert.throws(() => parseTimestamp('2026-03-08 02:30', 'America/New_York'), /Nonexistent/);
});

test('schedule endpoints require auth and enforce tenant scope', async () => {
  assert.equal((await fetch(`${base}/schedules`)).status, 401);
  const foreignBuilding = await prisma.building.create({ data: { organizationId: orgB.id, name: 'Private building B' } });
  const denied = await fetch(`${base}/schedules`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ buildingId: foreignBuilding.id, roomId: 'missing', activityName: 'Wrong tenant', startTime: '09:00', endTime: '10:00' }) });
  assert.equal(denied.status, 400);
  const analysis = await fetch(`${base}/schedules/analysis?buildingId=${foreignBuilding.id}`, { headers: auth() });
  assert.equal(analysis.status, 404);
  const viewer = await fetch(`${base}/schedules`, { method: 'POST', headers: { ...roleAuth('VIEWER'), 'content-type': 'application/json' }, body: JSON.stringify({ buildingId: buildingA.id, roomId: roomA.id, activityName: 'Denied', dayOfWeek: 0, startTime: '09:00', endTime: '10:00' }) });
  assert.equal(viewer.status, 403);
});

test('manual schedules validate duplicates and preserve scheduled-not-observed semantics', async () => {
  const body = { buildingId: buildingA.id, roomId: roomA.id, activityName: 'Seminar', dayOfWeek: 4, startTime: '11:00', endTime: '12:00', timezone: 'UTC' };
  const missingDay = await fetch(`${base}/schedules`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ ...body, dayOfWeek: undefined }) });
  assert.equal(missingDay.status, 400);
  const created = await fetch(`${base}/schedules`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(created.status, 201);
  const duplicate = await fetch(`${base}/schedules`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(duplicate.status, 409);
  const schedule = await prisma.operationalSchedule.findFirst({ where: { organizationId: orgA.id, activityName: 'Seminar' } });
  assert.equal(schedule?.recurrenceRule, 'WEEKLY');
  assert.equal(schedule?.status, 'ACTIVE');
  const update = await fetch(`${base}/schedules/${schedule!.id}`, { method: 'PUT', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ activityName: 'Updated seminar' }) });
  assert.equal(update.status, 200);
});

test('timetable CSV records provenance, row rejections, and idempotent retry', async () => {
  const text = [
    'building_id,room_id,activity_name,activity_type,day_of_week,start_time,end_time,timezone,recurrence,expected_occupancy',
    `${buildingA.id},${roomA.id},Imported class,LECTURE,Friday,09:00,10:00,UTC,WEEKLY,24`,
    `${buildingA.id},missing-room,Bad room,LECTURE,Friday,09:00,10:00,UTC,WEEKLY,20`,
    `${buildingA.id},${roomA.id},Overlapping class,LECTURE,Friday,11:30,12:30,UTC,WEEKLY,20`,
  ].join('\n');
  const first = await fetch(`${base}/schedules/timetable/import`, { method: 'POST', headers: auth(), body: csvFile(text, 'a6-timetable.csv') });
  assert.equal(first.status, 201);
  const result: any = await first.json();
  assert.equal(result.importedCount, 1); assert.equal(result.rejectedCount, 2);
  assert.equal(result.batch.dataSource, 'ACADEMIC_TIMETABLE'); assert.match(result.batch.fileSha256, /^[a-f0-9]{64}$/);
  const retry = await fetch(`${base}/schedules/timetable/import`, { method: 'POST', headers: auth(), body: csvFile(text, 'a6-timetable.csv') });
  assert.equal(retry.status, 200); assert.equal(((await retry.json()) as any).duplicate, true);
  const rejected = await fetch(`${base}/schedules/imports/${result.batch.id}/rejected.csv`, { headers: auth() });
  assert.equal(rejected.status, 200); assert.match(await rejected.text(), /Room mapping not found/);
});

test('independent multi-file occupancy import preserves building granularity, provenance, retries and energy records', async () => {
  const boysBuilding=await prisma.building.create({data:{organizationId:orgA.id,name:"Boys' Dormitory Building",externalId:'IBLEND_BH'}});
  const foreignBuilding=await prisma.building.create({data:{organizationId:orgB.id,name:'Foreign private building'}});
  const [inspection,energyBefore]=await Promise.all([
    fetch(`${base}/imports/profiles/iblend/occupancy/inspect`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:JSON.stringify({files:[
      {clientId:'filename-acb',name:'academic_building_occupancy.csv',headers:['timestamp','occupancy_count'],samples:[{timestamp:'2016-05-01 09:00:00',occupancy_count:'245'}]},
      {clientId:'content-bh',name:'campus-occupancy.csv',headers:['time','building_code','count'],samples:[{time:'2016-05-01 09:00:00',building_code:'BH',count:'12'}]},
      {clientId:'unknown',name:'occupancy.csv',headers:['timestamp','occupancy_count'],samples:[{timestamp:'2016-05-01 09:00:00',occupancy_count:'1'}]},
    ]})}),
    prisma.energyReading.create({data:{organizationId:orgA.id,meterId:meterA.id,buildingId:buildingA.id,timestamp:new Date('2016-05-01T00:00:00Z'),consumptionKwh:2.5,intervalMinutes:60,dataSource:'A6_PRESERVE_FIXTURE',qualityStatus:'VALIDATED'}}),
  ]);
  assert.equal(inspection.status,200);const inspected:any=await inspection.json();
  assert.equal(inspected.files.find((file:any)=>file.clientId==='filename-acb').buildingCode,'ACB');
  assert.equal(inspected.files.find((file:any)=>file.clientId==='filename-acb').detection.valueColumn,'occupancy_count');
  assert.equal(inspected.files.find((file:any)=>file.clientId==='content-bh').buildingCode,'BH');
  assert.equal(inspected.files.find((file:any)=>file.clientId==='unknown').buildingCode,undefined);

  const fixture=`${(await fs.readFile(path.resolve(__dirname,'../../../../datasets/importers/tests/fixtures/iblend_occupancy_sample.csv'),'utf8')).trim()}\nnot-a-timestamp,42\n,7\n2016-05-01 12:10:00,1.5`;
  const second='time,count\n2016-05-01 09:00:00,99\n2016-05-01 09:10:00,101';
  const files=[
    {name:'academic_building_occupancy.csv',content:fixture,mapping:{buildingId:buildingA.id,sourceBuildingCode:'ACB',timestampColumn:'timestamp',valueColumn:'occupancy_count',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceLicense:'Fixture attribution',sourceUrl:'https://example.test/occupancy'}},
    {name:'campus-occupancy.csv',content:second,mapping:{buildingId:boysBuilding.id,sourceBuildingCode:'BH',timestampColumn:'time',valueColumn:'count',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceLicense:'Fixture attribution',sourceUrl:'https://example.test/occupancy'}},
  ];
  const stageFiles=async(items:any[])=>{
    const create=await fetch(`${base}/imports/sessions`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:JSON.stringify({datasetType:'IBLEND_OCCUPANCY',files:items.map(file=>({name:file.name,sizeBytes:Buffer.byteLength(file.content),mapping:file.mapping}))})});
    assert.equal(create.status,201,await create.clone().text());const session:any=await create.json();
    for(let i=0;i<items.length;i++){
      const bytes=Buffer.from(items[i].content);const file=session.files[i];const digest=crypto.createHash('sha256').update(bytes).digest('hex');
      const uploaded=await fetch(`${base}/imports/sessions/${session.sessionId}/files/${file.fileId}/chunks`,{method:'PUT',headers:{...auth(),'content-type':'application/octet-stream','content-range':`bytes 0-${bytes.length-1}/${bytes.length}`,'x-chunk-sha256':digest},body:bytes});
      assert.equal(uploaded.status,200,await uploaded.clone().text());
    }
    const validation=await fetch(`${base}/imports/sessions/${session.sessionId}/validate`,{method:'POST',headers:auth()});assert.equal(validation.status,200,await validation.clone().text());
    const validationBody:any=await validation.json();return {sessionId:session.sessionId,files:session.files,validation:validationBody};
  };

  const staged=await stageFiles(files);assert.equal(staged.validation.ready,true);assert.equal(staged.validation.files[0].invalidCount,3);assert.equal(staged.validation.files[0].missingCount,2);
  assert.equal(staged.validation.files[0].preview[0].timestampUtc,'2016-05-01T03:30:00.000Z');
  const foreignCreate=await fetch(`${base}/imports/sessions`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:JSON.stringify({datasetType:'IBLEND_OCCUPANCY',files:[{name:'foreign.csv',sizeBytes:20,mapping:{...files[0].mapping,buildingId:foreignBuilding.id}}]})});
  assert.equal(foreignCreate.status,400);
  const confirmed=await fetch(`${base}/imports/sessions/${staged.sessionId}/confirm`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:'{}'});
  assert.equal(confirmed.status,201,await confirmed.clone().text());const imported:any=await confirmed.json();
  assert.equal(imported.summary.inserted,4);assert.equal(imported.summary.rejected,5);
  const records=await prisma.occupancyRecord.findMany({where:{batchId:imported.batch.id},orderBy:[{buildingId:'asc'},{timestamp:'asc'}]});
  assert.equal(records.length,4);assert.ok(records.every(record=>record.granularity==='BUILDING_LEVEL'&&record.roomId===null&&record.sourceType==='WIFI_ASSOCIATION'&&record.dataSource==='IBLEND_REAL_WORLD'));
  const academic=records.filter(record=>record.buildingId===buildingA.id);assert.equal(academic.length,2);assert.equal(academic[0].occupancyCount,245);assert.equal(academic[0].sourceLocalTime,'2016-05-01 09:00:00');assert.equal(academic[0].timestamp.toISOString(),'2016-05-01T03:30:00.000Z');
  assert.equal(records.filter(record=>record.buildingId===boysBuilding.id).length,2);
  assert.equal(await prisma.energyReading.count({where:{id:energyBefore.id}}),1);
  const batch=await prisma.dataImportBatch.findUnique({where:{id:imported.batch.id},include:{files:true,rejectedRows:true}});
  assert.equal(batch?.files.length,2);assert.ok(batch?.files.every(file=>file.sha256.length===64&&file.sizeBytes>0&&file.fieldName==='occupancy'));
  assert.equal(batch?.rejectedRows.length,5);assert.ok(batch?.rejectedRows.some(row=>row.rowNumber===4&&/Missing occupancy/.test(row.reason)));
  assert.ok(batch?.rejectedRows.some(row=>row.rowNumber===7&&/Missing occupancy/.test(row.reason)));
  assert.ok(batch?.rejectedRows.filter(row=>/whole number/.test(row.reason)).length===2);

  const retry=await stageFiles(files);const duplicate=await fetch(`${base}/imports/sessions/${retry.sessionId}/confirm`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:'{}'});
  assert.equal(duplicate.status,200);assert.equal(((await duplicate.json()) as any).duplicate,true);assert.equal(await prisma.occupancyRecord.count({where:{organizationId:orgA.id,dataSource:'IBLEND_REAL_WORLD'}}),4);

  const overlap=await stageFiles([{...files[0],name:'academic_building_occupancy-retry.csv',content:'timestamp,occupancy_count\n2016-05-01 09:00:00,999'}]);
  const overlapResult=await fetch(`${base}/imports/sessions/${overlap.sessionId}/confirm`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:'{}'});assert.equal(overlapResult.status,201);const overlapBatch:any=await overlapResult.json();
  assert.equal(overlapBatch.summary.inserted,0);assert.equal(overlapBatch.summary.duplicates,1);assert.equal(await prisma.occupancyRecord.count({where:{organizationId:orgA.id,dataSource:'IBLEND_REAL_WORLD'}}),4);
  assert.equal(await prisma.energyReading.count({where:{id:energyBefore.id}}),1);
  const summary=await fetch(`${base}/imports/occupancy/summary`,{headers:auth()});assert.equal(summary.status,200);const summaryBody:any=await summary.json();assert.equal(summaryBody.totalRecords,4);assert.ok(summaryBody.batches.length>=2);

  const failed=await stageFiles([{name:'needs-manual-columns.csv',content:'recorded_at,people_count\n2016-05-02 09:00:00,15',mapping:{...files[0].mapping,timestampColumn:'timestamp',valueColumn:'occupancy_count'}}]);
  assert.equal(failed.validation.ready,false);assert.deepEqual(failed.validation.files[0].missingColumns,['timestamp','occupancy_count']);
  const independent=await stageFiles([{name:'independent-good.csv',content:'time,count\n2016-05-02 09:10:00,25',mapping:{...files[1].mapping}}]);assert.equal(independent.validation.ready,true);
  const independentImport=await fetch(`${base}/imports/sessions/${independent.sessionId}/confirm`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:'{}'});assert.equal(independentImport.status,201);assert.equal(((await independentImport.json()) as any).summary.inserted,1);
  const corrected=await fetch(`${base}/imports/sessions/${failed.sessionId}/files/${failed.files[0].fileId}/mapping`,{method:'PATCH',headers:{...auth(),'content-type':'application/json'},body:JSON.stringify({...files[0].mapping,timestampColumn:'recorded_at',valueColumn:'people_count'})});assert.equal(corrected.status,200);
  const revalidated=await fetch(`${base}/imports/sessions/${failed.sessionId}/validate`,{method:'POST',headers:auth()});assert.equal(revalidated.status,200);assert.equal(((await revalidated.json()) as any).ready,true);
  const retried=await fetch(`${base}/imports/sessions/${failed.sessionId}/confirm`,{method:'POST',headers:{...auth(),'content-type':'application/json'},body:'{}'});assert.equal(retried.status,201);assert.equal(((await retried.json()) as any).summary.inserted,1);
  assert.equal(await prisma.occupancyRecord.count({where:{organizationId:orgA.id,dataSource:'IBLEND_REAL_WORLD'}}),6);
  assert.equal(await prisma.energyReading.count({where:{id:energyBefore.id}}),1);
});

test('I-BLEND daily calendar mapping preserves source metadata without creating timetable rows', async () => {
  const text = 'Date,working_day,activity\n2016-05-01,0,L\n2016-05-02,1,H';
  const form = csvFile(text, 'iblend-calendar-fixture.csv');
  form.set('fieldMapping', JSON.stringify({ date: 'Date', working_day: 'working_day', activity: 'activity' }));
  const response = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: form });
  assert.equal(response.status, 201);
  const imported: any = await response.json();
  assert.equal(imported.importedCount, 2);
  assert.equal(imported.rejectedCount, 0);

  const events = await prisma.academicCalendarEvent.findMany({ where: { importBatchId: imported.batch.id } });
  assert.equal(events.length, 0);
  const daily = await prisma.dailyAcademicCalendarRecord.findMany({ where: { importBatchId: imported.batch.id }, orderBy: { calendarDate: 'asc' } });
  assert.equal(daily.length, 2);
  assert.equal(daily[0].calendarDate.toISOString().slice(0, 10), '2016-05-01');
  assert.equal(daily[0].workingDay, 0);
  assert.equal(daily[0].activityCode, 'L');
  assert.equal(daily[0].sourceTimezone, 'Asia/Kolkata');
  assert.equal(daily[0].sourceRow, 2);
  assert.equal(daily[1].workingDay, 1);
  assert.equal(daily[1].activityCode, 'H');
  assert.equal(await prisma.operationalSchedule.count({ where: { importBatchId: imported.batch.id } }), 0);

  const batch = await prisma.dataImportBatch.findUnique({ where: { id: imported.batch.id }, include: { files: true } });
  assert.equal(batch?.originalFilename, 'iblend-calendar-fixture.csv');
  assert.match(batch?.fileSha256 || '', /^[a-f0-9]{64}$/);
  assert.equal(batch?.files[0].sha256, batch?.fileSha256);
  const mapping = JSON.parse(batch?.mappingJson || '{}');
  assert.deepEqual(mapping.calendarSourceRows, [
    { sourceRow: 2, date: '2016-05-01', working_day: '0', activity: 'L' },
    { sourceRow: 3, date: '2016-05-02', working_day: '1', activity: 'H' },
  ]);

  const retryForm = csvFile(text, 'iblend-calendar-fixture.csv');
  retryForm.set('fieldMapping', JSON.stringify({ date: 'Date', working_day: 'working_day', activity: 'activity' }));
  const retry = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: retryForm });
  assert.equal(retry.status, 200);
  assert.equal(((await retry.json()) as any).duplicate, true);
  assert.equal(await prisma.dailyAcademicCalendarRecord.count({ where: { importBatchId: imported.batch.id } }), 2);

  const duplicateText = 'Date,working_day,activity\n2016-05-01,0,L\n2016-05-02,0,L';
  const duplicateForm = csvFile(duplicateText, 'iblend-calendar-duplicates.csv');
  duplicateForm.set('fieldMapping', JSON.stringify({ date: 'Date', working_day: 'working_day', activity: 'activity' }));
  const duplicateResponse = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: duplicateForm });
  assert.equal(duplicateResponse.status, 201);
  const duplicateBody: any = await duplicateResponse.json();
  assert.equal(duplicateBody.importedCount, 0);
  assert.equal(duplicateBody.rejectedCount, 2);
  const duplicateBatch = await prisma.dataImportBatch.findUnique({ where: { id: duplicateBody.batch.id }, include: { rejectedRows: true } });
  assert.equal(duplicateBatch?.rejectedRows.length, 2);
  assert.match(duplicateBatch?.rejectedRows[0].reason || '', /Exact duplicate/);
  assert.match(duplicateBatch?.rejectedRows[1].reason || '', /Conflicting calendar values/);
  assert.equal(await prisma.dailyAcademicCalendarRecord.count({ where: { organizationId: orgA.id, calendarDate: { gte: new Date('2016-05-01T00:00:00.000Z'), lte: new Date('2016-05-02T00:00:00.000Z') } } }), 2);
});

test('daily calendar files use one multipart file each and a failed second upload retries independently', async () => {
  const mapping = JSON.stringify({ date: 'Date', working_day: 'working_day', activity: 'activity' });
  const firstText = 'Date,working_day,activity\n2016-06-01,1,L';
  const firstForm = csvFile(firstText, 'iblend-first.csv');
  firstForm.set('fieldMapping', mapping);
  assert.equal(firstForm.getAll('file').length, 1);
  const firstResponse = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: firstForm });
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json() as any;
  assert.equal(first.importedCount, 1);
  const firstBatchCount = await prisma.dataImportBatch.count({ where: { organizationId: orgA.id, originalFilename: 'iblend-first.csv' } });
  assert.equal(firstBatchCount, 1);

  const failedForm = csvFile('Date,working_day,activity\n', 'iblend-second.csv');
  failedForm.set('fieldMapping', mapping);
  const failedResponse = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: failedForm });
  assert.equal(failedResponse.status, 400);
  assert.equal(await prisma.dailyAcademicCalendarRecord.count({ where: { importBatchId: first.batch.id } }), 1);

  const retryForm = csvFile('Date,working_day,activity\n2016-06-02,0,H', 'iblend-second.csv');
  retryForm.set('fieldMapping', mapping);
  assert.equal(retryForm.getAll('file').length, 1);
  const retryResponse = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: retryForm });
  assert.equal(retryResponse.status, 201);
  const retried = await retryResponse.json() as any;
  assert.equal(retried.importedCount, 1);
  assert.equal(await prisma.dailyAcademicCalendarRecord.count({ where: { importBatchId: first.batch.id } }), 1);
  assert.equal(await prisma.dataImportBatch.count({ where: { organizationId: orgA.id, originalFilename: 'iblend-first.csv' } }), firstBatchCount);

  const firstDuplicate = csvFile(firstText, 'iblend-first.csv');
  firstDuplicate.set('fieldMapping', mapping);
  const duplicateResponse = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: firstDuplicate });
  assert.equal(duplicateResponse.status, 200);
  assert.equal(((await duplicateResponse.json()) as any).duplicate, true);
});

test('calendar import, analysis scope, holiday energy, and observed occupancy are explicit', async () => {
  const csv = [
    'building_id,title,event_type,start_datetime,end_datetime,timezone,all_day',
    `${buildingA.id},New Year closure,HOLIDAY,2027-01-01 00:00,2027-01-02 00:00,UTC,true`,
    `${buildingA.id},Invalid type,UNKNOWN,2027-01-01 00:00,2027-01-02 00:00,UTC,true`,
  ].join('\n');
  const response = await fetch(`${base}/schedules/calendar/import`, { method: 'POST', headers: auth(), body: csvFile(csv, 'a6-calendar.csv') });
  assert.equal(response.status, 201); const imported: any = await response.json();
  assert.equal(imported.importedCount, 1); assert.equal(imported.rejectedCount, 1);
  await prisma.energyReading.createMany({ data: [
    { organizationId: orgA.id, meterId: meterA.id, buildingId: buildingA.id, roomId: roomA.id, timestamp: new Date('2027-01-01T09:30:00Z'), consumptionKwh: 2.5, intervalMinutes: 60, dataSource: 'A6_FIXTURE', qualityStatus: 'VALIDATED' },
    { organizationId: orgA.id, meterId: meterA.id, buildingId: buildingA.id, roomId: roomA.id, timestamp: new Date('2027-01-01T20:00:00Z'), consumptionKwh: 1.5, intervalMinutes: 60, dataSource: 'A6_FIXTURE', qualityStatus: 'VALIDATED' },
    { organizationId: orgA.id, meterId: meterBuilding.id, buildingId: buildingA.id, roomId: null, timestamp: new Date('2027-01-01T12:00:00Z'), consumptionKwh: 3, intervalMinutes: 60, dataSource: 'A6_FIXTURE', qualityStatus: 'VALIDATED' },
  ] });
  const analysisUrl = `${base}/schedules/analysis?from=2027-01-01T00:00:00Z&to=2027-01-02T00:00:00Z`;
  const noOccupancy = await fetch(analysisUrl, { headers: auth() }); const noOccupancyReport: any = await noOccupancy.json();
  assert.equal(noOccupancyReport.groups.find((g: any) => g.roomId === roomA.id).occupancy.classification, 'UNKNOWN');
  await prisma.occupancyRecord.create({ data: { organizationId: orgA.id, buildingId: buildingA.id, roomId: roomA.id, timestamp: new Date('2027-01-01T09:30:00Z'), occupancyCount: 8, sourceType: 'PIR_SENSOR', granularity: 'ROOM_LEVEL', dataSource: 'A6_FIXTURE', confidence: 1 } });
  await prisma.occupancyRecord.create({ data: { organizationId: orgA.id, buildingId: buildingA.id, timestamp: new Date('2027-01-01T12:00:00Z'), occupancyCount: 40, sourceType: 'WIFI_ASSOCIATION', granularity: 'BUILDING_LEVEL', dataSource: 'A6_FIXTURE', confidence: 0.8 } });
  const analysis = await fetch(analysisUrl, { headers: auth() });
  assert.equal(analysis.status, 200); const report: any = await analysis.json();
  assert.equal(report.summary.readingsAnalyzed, 3); assert.equal(report.summary.scheduledEnergyKwh, 2.5); assert.equal(report.summary.outsideScheduledEnergyKwh, 4.5); assert.equal(report.summary.holidayEnergyKwh, 7);
  const roomGroup = report.groups.find((g: any) => g.roomId === roomA.id); const buildingGroup = report.groups.find((g: any) => g.roomId === null);
  assert.equal(roomGroup.granularity, 'ROOM_LEVEL'); assert.equal(roomGroup.occupancy.classification, 'OBSERVED'); assert.equal(roomGroup.afterHoursKwh, 1.5);
  assert.equal(roomGroup.expectedVsObservedOccupancy.expectedAverage, 24); assert.equal(roomGroup.expectedVsObservedOccupancy.observedAverage, 8);
  assert.equal(buildingGroup.granularity, 'BUILDING_LEVEL'); assert.equal(buildingGroup.occupancy.scope, 'BUILDING_LEVEL'); assert.equal(buildingGroup.room, null);
  assert.match(roomGroup.insight.reason, /does not establish/);
});
