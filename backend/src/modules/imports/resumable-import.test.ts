import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

process.env.IMPORT_STORAGE_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(),'ecogrid-resumable-test-'));
process.env.JWT_SECRET ||= 'test-only-secret-with-more-than-thirty-two-characters';
process.env.IMPORT_SERVICE_TOKEN ||= 'test-only-import-token-with-more-than-thirty-two-characters';
process.env.DATABASE_URL ||= 'postgresql://nobody:nobody@127.0.0.1:9/unused_test_only';
const { prisma } = require('../../config') as typeof import('../../config');
const { createUploadSession, getUploadSession, uploadChunk, validateUploadSession, parseTimestamp, parseMappedTimestamp, normalizedValue, localHourBucket, integratePowerTrapezoid } = require('./resumable-import') as typeof import('./resumable-import');
after(async()=>{await fs.promises.rm(process.env.IMPORT_STORAGE_DIR!,{recursive:true,force:true});});

function response(){let status=200,body:any;return {status(code:number){status=code;return this;},json(value:any){body=value;return this;},result(){return {status,body};}};}
function request(user:any,body:any={},params:any={},headers:any={}){const r:any=Readable.from([]);r.user=user;r.body=body;r.params=params;r.headers=headers;return r;}
function map(buildingId:string,meterId:string,unit:string,valueColumn:string):any{return {buildingId,meterId,timestampColumn:'timestamp',valueColumn,unit,measurementType:'INTERVAL_ENERGY',timezone:'Asia/Kolkata',sourceBuildingId:`src-${buildingId}`,sourceMeterId:`meter-${meterId}`,sourceLicense:'Synthetic test fixture',sourceUrl:'https://example.test/dataset'};}

test('timezone parsing rejects DST ambiguity and unit conversions remain explicit',()=>{
  assert.equal(parseTimestamp('2024-01-01 12:00:00','Asia/Kolkata').toISOString(),'2024-01-01T06:30:00.000Z');
  assert.throws(()=>parseTimestamp('2024-11-03 01:30:00','America/New_York'),/Ambiguous/);
  assert.throws(()=>parseTimestamp('2024-03-10 02:30:00','America/New_York'),/Nonexistent/);
  assert.equal(normalizedValue(1000,'Wh','INTERVAL_ENERGY').kwh,1);
  assert.equal(normalizedValue(2,'kW','AVERAGE_POWER',30).kwh,1);
  assert.equal(normalizedValue(1000,'W','INSTANTANEOUS_POWER').kw,1);
  assert.throws(()=>normalizedValue(1,'W','INTERVAL_ENERGY'),/Unsupported/);
  assert.equal(integratePowerTrapezoid(1,3,2),1/15);
  assert.equal(integratePowerTrapezoid(1,3,16),null);
  assert.equal(localHourBucket(new Date('2024-01-01T03:45:00Z'),'Asia/Kolkata').bucketStart.toISOString(),'2024-01-01T03:30:00.000Z');
});

test('Unix timestamps accept integer decimal strings only and retain UTC epoch semantics',()=>{
  for (const value of ['1377000000','1377000000.0','1380000000.000','1383000000.0']) {
    assert.equal(parseMappedTimestamp(value,'Asia/Kolkata','UNIX_SECONDS').getTime(),Number(value.split('.')[0])*1000);
  }
  assert.equal(parseMappedTimestamp('1377000000000.0','Asia/Kolkata','UNIX_MILLISECONDS').toISOString(),'2013-08-20T12:00:00.000Z');
  assert.equal(parseMappedTimestamp('1392495600.0','Asia/Kolkata','UNIX_SECONDS').toISOString(),new Date(1392495600*1000).toISOString());
  assert.throws(()=>parseMappedTimestamp('1377000000.5','Asia/Kolkata','UNIX_SECONDS'),/whole-number Unix timestamp/);
  assert.throws(()=>parseMappedTimestamp('not-a-time','Asia/Kolkata','UNIX_SECONDS'),/whole-number Unix timestamp/);
  assert.throws(()=>parseMappedTimestamp('','Asia/Kolkata','UNIX_SECONDS'),/whole-number Unix timestamp/);
  assert.throws(()=>parseMappedTimestamp('1377000000000.0','Asia/Kolkata','UNIX_SECONDS'),/supported I-BLEND date range/);
  assert.throws(()=>parseMappedTimestamp('1377000000.0','Asia/Kolkata','UNIX_MILLISECONDS'),/supported I-BLEND date range/);
});

test('occupancy file validation accepts I-BLEND decimals, reports duplicate timestamps and retries a failed file mapping independently',async()=>{
  const owner={id:'occupancy-user',organizationId:'occupancy-org',role:'ORG_ADMIN'};
  (prisma.importFile as any).aggregate=async()=>({_sum:{sizeBytes:0}});
  (prisma.organizationSubscription as any).findUnique=async()=>({planKey:'ENTERPRISE'});
  (prisma.organization as any).findUnique=async()=>({id:'occupancy-org',name:'IIIT Delhi'});
  (prisma.organizationMember as any).findFirst=async()=>({role:'ORG_ADMIN'});
  (prisma.building as any).findMany=async({where}:any)=>where.id.in.map((id:string)=>({id}));
  (prisma.building as any).findFirst=async({where}:any)=>({id:where.id});
  const baseMapping:any={buildingId:'building-lcb',timestampColumn:'timestamp',valueColumn:'occupancy_count',timezone:'Asia/Kolkata',timestampFormat:'UNIX_SECONDS',sourceBuildingCode:'LCB'};
  const createFile=async(name:string,csvText:string,mapping=baseMapping)=>{
    const content=Buffer.from(csvText);const created=response();
    await createUploadSession(request(owner,{datasetType:'IBLEND_OCCUPANCY',files:[{name,sizeBytes:content.length,mapping}]}),created as any);
    assert.equal(created.result().status,201);const session=created.result().body;
    const input:any=Readable.from([content]);input.user=owner;input.params={sessionId:session.sessionId,fileId:session.files[0].fileId};input.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':crypto.createHash('sha256').update(content).digest('hex')};
    const uploaded=response();await uploadChunk(input,uploaded as any);assert.equal(uploaded.result().status,200);
    return {sessionId:session.sessionId,fileId:session.files[0].fileId,size:content.length};
  };
  const good=await createFile('LCB.csv','timestamp,occupancy_count\n1392495600.0,1.0\n1392496200,2.0');
  const goodValidation=response();await validateUploadSession(request(owner,{}, {sessionId:good.sessionId}),goodValidation as any);
  const goodFile=goodValidation.result().body.files[0];assert.equal(goodValidation.result().body.ready,true);assert.equal(goodFile.invalidCount,0);assert.equal(goodFile.preview[0].timestampUtc,new Date(1392495600*1000).toISOString());

  const duplicate=await createFile('LCB-duplicate.csv','timestamp,occupancy_count\n1392495600.0,1.0\n1392495600.0,2.0');
  const duplicateValidation=response();await validateUploadSession(request(owner,{}, {sessionId:duplicate.sessionId}),duplicateValidation as any);
  assert.equal(duplicateValidation.result().body.files[0].duplicateCount,1);assert.match(duplicateValidation.result().body.files[0].issues[0].reason,/Duplicate occupancy timestamp/);

  const failed=await createFile('LCB-review.csv','timestamp,occupancy_count,corrected_count\n1392495600.0,1.5,3.0\n1392496200.0,-2,4.0');
  const failedValidation=response();await validateUploadSession(request(owner,{}, {sessionId:failed.sessionId}),failedValidation as any);
  assert.equal(failedValidation.result().body.ready,false);assert.equal(failedValidation.result().body.files[0].invalidCount,2);
  const remapped=response();await require('./resumable-import').updateUploadMapping(request(owner,{valueColumn:'corrected_count'}, {sessionId:failed.sessionId,fileId:failed.fileId}),remapped as any);assert.equal(remapped.result().status,200);
  const retried=response();await validateUploadSession(request(owner,{}, {sessionId:failed.sessionId}),retried as any);
  assert.equal(retried.result().body.ready,true);assert.equal(retried.result().body.files[0].invalidCount,0);
  const restored=response();await getUploadSession(request(owner,{}, {sessionId:failed.sessionId}),restored as any);assert.equal(restored.result().body.files[0].uploadedBytes,failed.size);
  const goodAgain=response();await getUploadSession(request(owner,{}, {sessionId:good.sessionId}),goodAgain as any);assert.equal(goodAgain.result().body.files[0].validation.invalidCount,0);
});

test('weather resumable import persists normalized observations and provenance, rejects duplicates, and recognizes an identical retry',async()=>{
  const owner={id:'weather-user',organizationId:'weather-org',role:'ORG_ADMIN'};(prisma.importFile as any).aggregate=async()=>({_sum:{sizeBytes:0}});(prisma.organizationSubscription as any).findUnique=async()=>({planKey:'ENTERPRISE'});
  const measurements=[{variable:'temperature',column:'temp_f',rawUnit:'°F',normalizedUnit:'°C',stationId:'IIITD',stationLabel:'IIIT Delhi'},{variable:'relative_humidity',column:'humidity_pct',rawUnit:'%',normalizedUnit:'%',stationId:'Airport',stationLabel:'Airport'}];
  const mapping:any={timestampColumn:'timestamp',timestampFormat:'OFFSET_DATETIME',timezone:'UTC',sourceLicense:'Synthetic fixture license',sourceUrl:'https://example.test/weather',weatherMeasurements:measurements};
  const csvText='timestamp,temp_f,humidity_pct\n2024-01-01T00:00:00Z,68,50\n2024-01-01T01:00:00Z,69,101\n2024-01-01T01:00:00Z,70,55';
  const createFile=async()=>{const content=Buffer.from(csvText);const created=response();await createUploadSession(request(owner,{datasetType:'WEATHER_OBSERVATIONS',files:[{name:'station-alpha.csv',sizeBytes:content.length,mapping}]}),created as any);assert.equal(created.result().status,201);const session=created.result().body;const input:any=Readable.from([content]);input.user=owner;input.params={sessionId:session.sessionId,fileId:session.files[0].fileId};input.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':crypto.createHash('sha256').update(content).digest('hex')};const uploaded=response();await uploadChunk(input,uploaded as any);assert.equal(uploaded.result().status,200);const validated=response();await validateUploadSession(request(owner,{}, {sessionId:session.sessionId}),validated as any);assert.equal(validated.result().body.ready,true);return session.sessionId;};
  let storedBatch:any=null;let storedFingerprint='';const observations:any[]=[];const rejects:any[]=[];let txCalls=0;
  (prisma.dataImportBatch as any).findUnique=async({where}:any)=>where.organizationId_requestFingerprint.requestFingerprint===storedFingerprint?storedBatch:null;
  (prisma.dataImportBatch as any).create=async({data}:any)=>{storedFingerprint=data.requestFingerprint;storedBatch={id:'weather-batch-test',status:'UPLOADED',files:data.files.create.map((file:any)=>({id:'weather-file-test',...file}))};return storedBatch;};
  (prisma.dataImportBatch as any).update=async({data}:any)=>{storedBatch={...storedBatch,...data};return storedBatch;};(prisma.dataImportBatch as any).findFirst=async()=>storedBatch;
  const tx:any={weatherObservation:{findMany:async({where}:any)=>observations.filter(item=>item.organizationId===where.organizationId&&item.sourceKey===where.sourceKey&&item.variable===where.variable&&where.timestamp.in.some((date:Date)=>date.getTime()===item.timestamp.getTime())),createMany:async({data}:any)=>{observations.push(...data);return {count:data.length};}},importRejectedRow:{createMany:async({data}:any)=>{rejects.push(...data);return {count:data.length};}},dataImportBatch:{update:async({data}:any)=>{storedBatch={...storedBatch,...data};return storedBatch;}}};
  (prisma as any).$transaction=async(callback:any)=>{txCalls++;return callback(tx);};
  const sessionId=await createFile();const first=response();await require('./resumable-import').confirmUploadSession(request(owner,{}, {sessionId}),first as any);
  assert.equal(first.result().status,201);assert.deepEqual(first.result().body.summary,{rows:3,inserted:4,rejected:2,duplicates:1});assert.equal(observations.length,4);assert.equal(rejects.length,2);
  const temp=observations.find(item=>item.variable==='temperature'&&item.sourceRow===2);assert.ok(temp);assert.equal(temp.organizationId,'weather-org');assert.equal(temp.batchId,'weather-batch-test');assert.equal(temp.importFileId,'weather-file-test');assert.equal(temp.stationId,'IIITD');assert.equal(temp.timestamp.toISOString(),'2024-01-01T00:00:00.000Z');assert.equal(temp.sourceLocalTimestamp,'2024-01-01T00:00:00Z');assert.equal(temp.rawValue,'68');assert.equal(temp.rawUnit,'°F');assert.equal(temp.normalizedValue,20);assert.equal(temp.normalizedUnit,'°C');assert.match(temp.provenanceJson,/station-alpha\.csv/);
  const humidity=observations.find(item=>item.variable==='relative_humidity'&&item.sourceRow===2);assert.equal(humidity.stationId,'Airport');assert.equal(humidity.rawValue,'50');
  assert.equal(rejects.filter(item=>/Duplicate weather observation/.test(item.reason)).length,1);assert.ok(rejects.every(item=>item.batchId==='weather-batch-test'&&item.fileField==='station-alpha.csv'));
  const retryId=await createFile();const retry=response();await require('./resumable-import').confirmUploadSession(request(owner,{}, {sessionId:retryId}),retry as any);assert.equal(retry.result().body.duplicate,true);assert.equal(observations.length,4);assert.equal(txCalls,1);
});

test('multi-file sessions validate streamed CSV hashes and enforce owner scope without DB writes',async()=>{
  const storage=process.env.IMPORT_STORAGE_DIR!;
  await fs.promises.mkdir(storage,{recursive:true});
  (prisma.importFile as any).aggregate=async()=>({_sum:{sizeBytes:0}});
  (prisma.organizationSubscription as any).findUnique=async()=>({planKey:'ENTERPRISE'});
  (prisma.organization as any).findUnique=async()=>({id:'org-a',name:'IIIT Delhi'});
  (prisma.organizationMember as any).findFirst=async()=>({role:'ORG_ADMIN'});
  (prisma.building as any).findMany=async({where}:any)=>where.id.in.map((id:string)=>({id}));
  (prisma.meter as any).findMany=async({where}:any)=>where.id.in.map((id:string)=>({id,buildingId:id.replace('meter-','building-')}));
  const owner={id:'user-a',organizationId:'org-a',role:'ORG_ADMIN'};
  const rows1=['timestamp,power_w','2024-01-01 09:00:00,1000','2024-01-01 09:01:00,1000','2024-01-01 09:02:00,3000','2024-01-01 10:00:00,1500'].join('\n');
  const rows2=['timestamp,wh','2024-01-01 09:00:00,1250','2024-01-01 10:00:00,1500'].join('\n');
  // Generated bounded-stream fixture, deliberately not loaded by an application importer.
  const generated=['timestamp,energy_kwh',...Array.from({length:12000},(_,i)=>{const d=new Date(Date.UTC(2024,0,1,0,i));return `${d.toISOString().slice(0,19).replace('T',' ')},1`;})].join('\n');
  const generatedRejects=['timestamp,energy_kwh','2024-02-01 00:00:00,1',',2',...Array.from({length:1200},(_,i)=>{const d=new Date(Date.UTC(2024,1,1,0,i+1));return `${d.toISOString().slice(0,19).replace('T',' ')},-1`;})].join('\n');
  const sources=[rows1,rows2,generated,rows1,generatedRejects];
  const createRes=response();
  await createUploadSession(request(owner,{datasetType:'IBLEND_REAL_WORLD',files:sources.map((text,i)=>({name:`synthetic-${i}.csv`,sizeBytes:Buffer.byteLength(text),mapping:i===0||i===3?{...map(`building-${i}`,`meter-${i}`,'W','power_w'),measurementType:'INSTANTANEOUS_POWER'}:map(`building-${i}`,`meter-${i}`,i===1?'Wh':'kWh',i===1?'wh':'energy_kwh')}))}),createRes as any);
  const created=createRes.result();assert.equal(created.status,201);
  const sessionId=created.body.sessionId;
  for(let i=0;i<sources.length;i++){
    const content=Buffer.from(sources[i]);const sha=crypto.createHash('sha256').update(content).digest('hex');
    const interrupted:any=Readable.from((async function*(){yield content.subarray(0,Math.min(20,content.length));throw new Error('synthetic network interruption');})());interrupted.user=owner;interrupted.params={sessionId,fileId:created.body.files[i].fileId};interrupted.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':sha};
    const interruptedRes=response();await uploadChunk(interrupted,interruptedRes as any);assert.equal(interruptedRes.result().status,400);
    const offsetCheck=response();await getUploadSession(request(owner,{}, {sessionId}),offsetCheck as any);assert.equal(offsetCheck.result().body.files[i].uploadedBytes,0);
    const badInput:any=Readable.from([content]);badInput.user=owner;badInput.params={sessionId,fileId:created.body.files[i].fileId};badInput.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':'0'.repeat(64)};
    const bad=response();await uploadChunk(badInput,bad as any);
    // A checksum failure must not advance the recorded offset; retry with the true chunk digest.
    assert.equal(bad.result().status,400);
    const input:any=Readable.from([content]);input.user=owner;input.params={sessionId,fileId:created.body.files[i].fileId};input.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':sha};
    const chunkRes=response();await uploadChunk(input,chunkRes as any);assert.equal(chunkRes.result().status,200);
  }
  const validation=response();await validateUploadSession(request(owner,{}, {sessionId}),validation as any);
  assert.equal(validation.result().status,200);assert.equal(validation.result().body.ready,true);assert.equal(validation.result().body.files.length,5);
  assert.ok(validation.result().body.overlapWarnings.some((warning:any)=>warning.identicalFile));
  assert.equal(validation.result().body.files[2].rowCount,12000);
  for(let i=0;i<sources.length;i++)assert.equal(validation.result().body.files[i].sha256,crypto.createHash('sha256').update(sources[i]).digest('hex'));
  const stranger=response();await getUploadSession(request({id:'user-b',organizationId:'org-b'}, {},{sessionId}),stranger as any);assert.equal(stranger.result().status,404);
  const inserted:any[]=[];const rejected:any[]=[];const rejectedBatchSizes:number[]=[];let storedBatch:any={id:'batch-synthetic',status:'UPLOADED'};
  (prisma.dataImportBatch as any).findUnique=async()=>null;
  (prisma.dataImportBatch as any).create=async({data}:any)=>{storedBatch={id:'batch-synthetic',status:data.status,files:data.files.create};return storedBatch;};
  (prisma.dataImportBatch as any).update=async({data}:any)=>{storedBatch={...storedBatch,...data};return storedBatch;};
  (prisma.dataImportBatch as any).findFirst=async()=>storedBatch;
  (prisma.dataImportBatch as any).updateMany=async()=>({count:1});
  const tx:any={organization:{findUnique:async()=>({id:'org-a',name:'IIIT Delhi'})},organizationMember:{findFirst:async()=>({role:'ORG_ADMIN'})},meter:{findFirst:async()=>({id:'meter'})},energyReading:{createMany:async({data}:any)=>{inserted.push(...data);return {count:data.length};}},importRejectedRow:{createMany:async({data}:any)=>{rejectedBatchSizes.push(data.length);rejected.push(...data);return {count:data.length};},count:async({where}:any)=>{assert.equal(where.batchId,'batch-synthetic');return rejected.length;}},dataImportBatch:{update:async({data}:any)=>{storedBatch={...storedBatch,...data};return storedBatch;}}};
  let transactionCalls=0;(prisma as any).$transaction=async(callback:any)=>{transactionCalls++;return callback(tx);};
  const confirmHandler=require('./resumable-import').confirmUploadSession;
  const unacknowledged=response();await confirmHandler(request(owner,{}, {sessionId}),unacknowledged as any);assert.equal(unacknowledged.result().status,409);
  const confirmed=response();await confirmHandler(request(owner,{acknowledgeOverlaps:true}, {sessionId}),confirmed as any);
  assert.equal(confirmed.result().status,201);assert.equal(inserted.length,12005);assert.equal(rejected.length,1203);assert.equal(storedBatch.rejectedCount,rejected.length);
  assert.ok(rejectedBatchSizes.every(size=>size<=500));assert.ok(rejectedBatchSizes.includes(500));
  assert.ok(rejected.every(row=>row.batchId==='batch-synthetic'&&row.qualityStatus==='INVALID_REJECTED'));
  const missingTimestampRecord=rejected.find(row=>row.fileField==='synthetic-4.csv'&&row.rawTimestamp==='');
  assert.ok(missingTimestampRecord);assert.equal(missingTimestampRecord.rawValue,'2');assert.match(missingTimestampRecord.reason,/Missing timestamp/);assert.equal(missingTimestampRecord.rowNumber,3);
  const invalidRecord=rejected.find(row=>row.fileField==='synthetic-4.csv'&&row.rawTimestamp==='2024-02-01 00:01:00');
  assert.ok(invalidRecord);assert.equal(invalidRecord.externalBuildingId,'src-building-4');assert.equal(invalidRecord.externalMeterId,'meter-meter-4');assert.equal(invalidRecord.rawValue,'-1');assert.match(invalidRecord.reason,/non-negative/);assert.equal(invalidRecord.rowNumber,4);
  const { getImportRejectionsCsv }=require('./import.controller');
  (prisma.dataImportBatch as any).findFirst=async({where}:any)=>{assert.deepEqual(where,{id:'batch-synthetic',organizationId:'org-a'});return {id:'batch-synthetic'};};
  (prisma.importRejectedRow as any).findMany=async({where}:any)=>{assert.deepEqual(where,{batchId:'batch-synthetic'});return rejected;};
  let csvBody='';const reportResponse:any={setHeader(){return this;},send(value:string){csvBody=value;return this;},status(){return this;},json(){return this;}};
  await getImportRejectionsCsv({user:owner,params:{id:'batch-synthetic'}} as any,reportResponse);
  assert.equal(csvBody.split('\r\n').length-1,rejected.length);
  assert.match(csvBody,/^fileField,rowNumber,externalBuildingId,externalMeterId,rawTimestamp,rawValue,reason,qualityStatus/);
  const savedEnergyCount=inserted.length,savedRejectionCount=rejected.length,savedTransactionCount=transactionCalls;
  (prisma.dataImportBatch as any).findUnique=async()=>storedBatch;
  const duplicateCreate=response();
  await createUploadSession(request(owner,{datasetType:'IBLEND_REAL_WORLD',files:sources.map((text,i)=>({name:`synthetic-${i}.csv`,sizeBytes:Buffer.byteLength(text),mapping:i===0||i===3?{...map(`building-${i}`,`meter-${i}`,'W','power_w'),measurementType:'INSTANTANEOUS_POWER'}:map(`building-${i}`,`meter-${i}`,i===1?'Wh':'kWh',i===1?'wh':'energy_kwh')}))}),duplicateCreate as any);
  const duplicateSession=duplicateCreate.result().body;
  for(let i=0;i<sources.length;i++){
    const content=Buffer.from(sources[i]);const sha=crypto.createHash('sha256').update(content).digest('hex');
    const input:any=Readable.from([content]);input.user=owner;input.params={sessionId:duplicateSession.sessionId,fileId:duplicateSession.files[i].fileId};input.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':sha};
    const uploaded=response();await uploadChunk(input,uploaded as any);assert.equal(uploaded.result().status,200);
  }
  const duplicateValidation=response();await validateUploadSession(request(owner,{}, {sessionId:duplicateSession.sessionId}),duplicateValidation as any);assert.equal(duplicateValidation.result().body.ready,true);
  const duplicateConfirmation=response();await require('./resumable-import').confirmUploadSession(request(owner,{acknowledgeOverlaps:true}, {sessionId:duplicateSession.sessionId}),duplicateConfirmation as any);
  assert.equal(duplicateConfirmation.result().status,200);assert.equal(duplicateConfirmation.result().body.duplicate,true);
  assert.equal(inserted.length,savedEnergyCount);assert.equal(rejected.length,savedRejectionCount);assert.equal(transactionCalls,savedTransactionCount);
  const firstHour=inserted.find(row=>row.meterId==='meter-0'&&row.timestamp.toISOString()==='2024-01-01T03:30:00.000Z');
  assert.ok(firstHour);assert.ok(Math.abs(firstHour.consumptionKwh-0.05)<0.000001);assert.equal(firstHour.powerKw,1.5);assert.equal(firstHour.intervalMinutes,2);assert.equal(firstHour.qualityStatus,'FLAGGED_OUTLIER');
  assert.ok(inserted.every(row=>row.timestamp instanceof Date));assert.equal(storedBatch.status,'COMPLETED_WITH_WARNINGS');assert.equal(storedBatch.validRecordsCount,inserted.length);assert.equal(JSON.stringify(confirmed.result().body.batch).includes('.csv.part'),false);
});

test('a database-write failure rolls back staged import rows and marks only its batch failed',async()=>{
  const owner={id:'user-rollback',organizationId:'org-rollback',role:'ORG_ADMIN'};
  (prisma.importFile as any).aggregate=async()=>({_sum:{sizeBytes:0}});
  (prisma.organizationSubscription as any).findUnique=async()=>({planKey:'ENTERPRISE'});
  (prisma.building as any).findMany=async({where}:any)=>where.id.in.map((id:string)=>({id}));
  (prisma.meter as any).findMany=async({where}:any)=>where.id.in.map((id:string)=>({id,buildingId:id.replace('meter-','building-')}));
  const content=Buffer.from('timestamp,kwh\n2024-01-01 09:00:00,1\n2024-01-01 10:00:00,-1');
  const createdRes=response();await createUploadSession(request(owner,{datasetType:'BDG2_BENCHMARK',files:[{name:'rollback.csv',sizeBytes:content.length,mapping:map('building-r','meter-r','kWh','kwh')}] }),createdRes as any);
  const created=createdRes.result().body;const sha=crypto.createHash('sha256').update(content).digest('hex');
  const input:any=Readable.from([content]);input.user=owner;input.params={sessionId:created.sessionId,fileId:created.files[0].fileId};input.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':sha};
  const uploaded=response();await uploadChunk(input,uploaded as any);assert.equal(uploaded.result().status,200);
  const validated=response();await validateUploadSession(request(owner,{}, {sessionId:created.sessionId}),validated as any);assert.equal(validated.result().body.ready,true);
  let stagedEnergy:any[]=[];let committedEnergy:any[]=[];let failedBatch:any;
  (prisma.dataImportBatch as any).findUnique=async()=>null;
  (prisma.dataImportBatch as any).create=async({data}:any)=>({id:'batch-rollback',status:data.status,files:data.files.create});
  (prisma.dataImportBatch as any).update=async()=>({id:'batch-rollback'});
  (prisma.dataImportBatch as any).findFirst=async()=>({id:'batch-rollback'});
  (prisma.dataImportBatch as any).updateMany=async({data}:any)=>{failedBatch=data;return {count:1};};
  const tx:any={meter:{findFirst:async()=>({id:'meter-r'})},energyReading:{createMany:async({data}:any)=>{stagedEnergy.push(...data);return {count:data.length};}},importRejectedRow:{createMany:async()=>{throw new Error('synthetic transaction fault');}},dataImportBatch:{update:async()=>({})}};
  (prisma as any).$transaction=async(callback:any)=>{stagedEnergy=[];try{await callback(tx);committedEnergy.push(...stagedEnergy);}catch(error){stagedEnergy=[];throw error;}};
  const result=response();await require('./resumable-import').confirmUploadSession(request(owner,{}, {sessionId:created.sessionId}),result as any);
  assert.equal(result.result().status,500);assert.equal(committedEnergy.length,0);assert.equal(failedBatch.status,'FAILED');
});

test('I-BLEND structure commits independently, survives a reading rollback, and retry reuses it',async()=>{
  const owner={id:'user-iblend',organizationId:'org-iblend',role:'ORG_ADMIN'};
  (prisma.importFile as any).aggregate=async()=>({_sum:{sizeBytes:0}});
  (prisma.organizationSubscription as any).findUnique=async()=>({planKey:'ENTERPRISE'});
  (prisma.organization as any).findUnique=async()=>({id:'org-iblend',name:'IIIT Delhi'});
  (prisma.organizationMember as any).findFirst=async()=>({role:'ORG_ADMIN'});
  const content=Buffer.from('timestamp,power_w\n2016-05-01 09:58:00,1000\n2016-05-01 09:59:00,2000\n2016-05-01 10:00:00,3000\n2016-05-01 10:01:00,4000');
  const mapping:any={buildingId:'',meterId:'',autoCreate:true,sourceBuildingId:'BH',sourceMeterId:'IBLEND_BH_MAINS',timestampColumn:'timestamp',valueColumn:'power_w',unit:'W',measurementType:'INSTANTANEOUS_POWER',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceLicense:'Test fixture',sourceUrl:'https://example.test/iblend'};
  const created=response();await createUploadSession(request(owner,{datasetType:'IBLEND_REAL_WORLD',files:[{name:'boys_hostel_mains.csv',sizeBytes:content.length,mapping}]}),created as any);
  assert.equal(created.result().status,201);const session=created.result().body;
  const upload:any=Readable.from([content]);upload.user=owner;upload.params={sessionId:session.sessionId,fileId:session.files[0].fileId};upload.headers={'content-range':`bytes 0-${content.length-1}/${content.length}`,'x-chunk-sha256':crypto.createHash('sha256').update(content).digest('hex')};
  const uploaded=response();await uploadChunk(upload,uploaded as any);assert.equal(uploaded.result().status,200);
  const validated=response();await validateUploadSession(request(owner,{}, {sessionId:session.sessionId}),validated as any);assert.equal(validated.result().body.ready,true);
  let inTransaction=false,transactionCount=0,failFirstReading=true;const buildings:any[]=[],meters:any[]=[],readings:any[]=[];let batch:any={id:'batch-iblend',status:'UPLOADED',files:[]};
  (prisma.dataImportBatch as any).findUnique=async()=>batch.status==='FAILED'?batch:null;
  (prisma.dataImportBatch as any).create=async()=>batch;
  (prisma.dataImportBatch as any).update=async({data}:any)=>{batch={...batch,...data};return batch;};
  (prisma.dataImportBatch as any).findFirst=async()=>batch;
  (prisma.dataImportBatch as any).updateMany=async({data}:any)=>{batch={...batch,...data};return {count:1};};
  const tx:any={
    organization:{findUnique:async()=>({id:'org-iblend',name:'IIIT Delhi'})},organizationMember:{findFirst:async()=>({role:'ORG_ADMIN'})},
    $queryRaw:async(query:TemplateStringsArray)=>{assert.match(query[0],/SELECT 1 AS locked FROM pg_advisory_xact_lock/);return [{locked:1}];},
    building:{findFirst:async({where}:any)=>buildings.find(b=>b.organizationId===where.organizationId&&b.externalId===where.externalId)||null,create:async({data}:any)=>{assert.equal(inTransaction,true);const row={id:'building-bh',...data};buildings.push(row);return row;}},
    meter:{findFirst:async({where}:any)=>meters.find(m=>m.organizationId===where.organizationId&&m.buildingId===where.buildingId&&(where.id?m.id===where.id:m.externalMeterId===where.externalMeterId))||null,create:async({data}:any)=>{assert.equal(inTransaction,true);const row={id:'meter-bh',...data};meters.push(row);return row;}},
    energyReading:{createMany:async({data}:any)=>{assert.equal(inTransaction,true);if(failFirstReading){failFirstReading=false;throw new Error('synthetic reading insert failure');}readings.push(...data);return {count:data.length};}},
    importRejectedRow:{createMany:async()=>({count:0}),count:async()=>0},dataImportBatch:{update:async({data}:any)=>{batch={...batch,...data};return batch;}},
  };
  (prisma as any).$transaction=async(callback:any)=>{transactionCount++;inTransaction=true;try{return await callback(tx);}finally{inTransaction=false;}};
  const confirmHandler=require('./resumable-import').confirmUploadSession;
  const failed=response();await confirmHandler(request(owner,{}, {sessionId:session.sessionId}),failed as any);
  assert.equal(failed.result().status,500);assert.equal(failed.result().body.structureCommitted,true);assert.match(failed.result().body.error,/synthetic reading insert failure/);assert.equal(buildings.length,1);assert.equal(meters.length,1);assert.equal(readings.length,0);assert.equal(transactionCount,2);
  const confirmed=response();await confirmHandler(request(owner,{}, {sessionId:session.sessionId}),confirmed as any);
  assert.equal(confirmed.result().status,201,JSON.stringify(confirmed.result().body));assert.equal(buildings.length,1);assert.equal(meters.length,1);assert.equal(readings.length,2);assert.equal(transactionCount,4);
  assert.equal(buildings[0].externalId,'IBLEND_BH');assert.equal(meters[0].externalMeterId,'IBLEND_BH_MAINS');
  assert.equal(readings[0].consumptionKwh,0.066667);assert.equal(readings[0].intervalMinutes,2);assert.equal(readings[0].powerKw,2);
  assert.equal(readings[0].timestamp.toISOString(),'2016-05-01T03:30:00.000Z');assert.equal(readings[1].consumptionKwh,0.058333);assert.equal(readings[1].intervalMinutes,1);assert.equal(readings[1].powerKw,3.5);
  assert.equal(confirmed.result().body.createdStructure[0].code,'BH');
});
