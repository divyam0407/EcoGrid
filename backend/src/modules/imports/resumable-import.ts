import { Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import csv from 'csv-parser';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { prisma, config } from '../../config';
import { plans } from '../organizations/subscription.service';
import type { AuthUser } from '../../middleware/auth';
import { resolveIBlendSource } from './dataset-profiles';
import { ensureIBlendStructure, verifyIBlendAdmin } from './iblend-workspace';
import { OCCUPANCY_DATASET_TYPE, OCCUPANCY_SOURCE_LICENSE, OCCUPANCY_SOURCE_URL, parseOccupancyCount } from './occupancy-import';
import { normalizeWeatherMeasurement, WEATHER_DATASET_TYPE, WEATHER_VARIABLES } from './weather-import';

const CHUNK_BYTES = Number(process.env.IMPORT_CHUNK_BYTES || 8 * 1024 * 1024);
const MAX_FILE_BYTES = Number(process.env.IMPORT_MAX_FILE_BYTES || 2_000_000_000);
const MAX_BATCH_BYTES = Number(process.env.IMPORT_MAX_BATCH_BYTES || 8_000_000_000);
const MAX_FILES = Number(process.env.IMPORT_MAX_FILES || 32);
const ROW_BATCH_SIZE = Number(process.env.IMPORT_DB_BATCH_ROWS || 500);
const MAX_CSV_LINE_BYTES = Number(process.env.IMPORT_MAX_CSV_LINE_BYTES || 1024 * 1024);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const directory = path.join(config.importStorageDir, 'resumable');
if(!Number.isSafeInteger(CHUNK_BYTES)||CHUNK_BYTES<64*1024||CHUNK_BYTES>64*1024*1024)throw new Error('IMPORT_CHUNK_BYTES must be between 65536 and 67108864.');
if(!Number.isSafeInteger(MAX_FILE_BYTES)||MAX_FILE_BYTES<1||MAX_FILE_BYTES>2_147_483_647)throw new Error('IMPORT_MAX_FILE_BYTES must fit the Prisma signed 32-bit file-size column.');
if(!Number.isSafeInteger(MAX_BATCH_BYTES)||MAX_BATCH_BYTES<MAX_FILE_BYTES)throw new Error('IMPORT_MAX_BATCH_BYTES must be an integer at least as large as IMPORT_MAX_FILE_BYTES.');
if(!Number.isSafeInteger(MAX_FILES)||MAX_FILES<1||MAX_FILES>64)throw new Error('IMPORT_MAX_FILES must be between 1 and 64.');
if(!Number.isSafeInteger(ROW_BATCH_SIZE)||ROW_BATCH_SIZE<1||ROW_BATCH_SIZE>5000)throw new Error('IMPORT_DB_BATCH_ROWS must be between 1 and 5000.');
if(!Number.isSafeInteger(MAX_CSV_LINE_BYTES)||MAX_CSV_LINE_BYTES<1024||MAX_CSV_LINE_BYTES>16*1024*1024)throw new Error('IMPORT_MAX_CSV_LINE_BYTES must be between 1024 and 16777216.');
type Mapping = {
  buildingId: string; meterId?: string; timestampColumn: string; valueColumn: string;
  unit?: string; measurementType?: 'INTERVAL_ENERGY' | 'AVERAGE_POWER' | 'INSTANTANEOUS_POWER'; timezone: string;
  timestampFormat?: 'UNIX_SECONDS' | 'UNIX_MILLISECONDS' | 'LOCAL_DATETIME' | 'OFFSET_DATETIME';
  intervalMinutes?: number; sourceBuildingId?: string; sourceMeterId?: string; sourceBuildingCode?: string; dataSource?: string; sourceLicense?: string; sourceUrl?: string; autoCreate?: boolean;
  weatherMeasurements?: Array<{ variable: string; column: string; rawUnit: string; normalizedUnit: string; stationId?: string; stationLabel?: string }>;
  stationId?: string; sourceMetadataJson?: string;
};
type FileManifest = {
  id: string; originalFilename: string; sizeBytes: number; mapping: Mapping;
  uploadedBytes: number; sha256?: string; validation?: any; processingStatus?: string; processedRows?: number;
};
type Session = { id: string; userId: string; organizationId: string; createdAt: string; files: FileManifest[]; overlapWarnings?:any[]; profileWarnings?:string[]; status: 'UPLOADING'|'VALIDATED'|'PROCESSING'|'COMPLETED'|'FAILED'; datasetType: string };

function sessionFile(id: string) { return path.join(directory, `${id}.json`); }
function dataFile(sessionId: string, fileId: string) { return path.join(directory, `${sessionId}-${fileId}.csv.part`); }
function safeId(id: string) { return /^[0-9a-f-]{36}$/i.test(id); }
async function cleanupStagedFiles(session:Session){
  const entries=await fs.promises.readdir(directory);
  for(const file of session.files){
    await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);
    const prefix=`${session.id}-${file.id}.csv.part.`;
    for(const name of entries)if(name.startsWith(prefix)&&name.endsWith('.chunk'))await fs.promises.unlink(path.join(directory,name)).catch(()=>undefined);
  }
}
async function acquireSessionLock(id:string){
  if(!safeId(id))throw new Error('invalid session');
  const lockPath=path.join(directory,`${id}.lock`);
  try{return {handle:await fs.promises.open(lockPath,'wx',0o600),lockPath};}
  catch(error:any){
    if(error.code==='EEXIST'){
      try{const stat=await fs.promises.stat(lockPath);if(Date.now()-stat.mtimeMs>75*60*1000){await fs.promises.unlink(lockPath);return {handle:await fs.promises.open(lockPath,'wx',0o600),lockPath};}}catch{/* another request may have released it */}
    }
    throw error;
  }
}
async function releaseSessionLock(lock:any){if(lock){await lock.handle.close().catch(()=>undefined);await fs.promises.unlink(lock.lockPath).catch(()=>undefined);}}
async function withSessionLock(req:Request,res:Response,handler:(req:Request,res:Response)=>Promise<any>){
  let lock:any;
  try{lock=await acquireSessionLock(req.params.sessionId);}catch(e:any){return e.code==='EEXIST'?res.status(409).json({error:'Another operation is active for this upload session; retry shortly.'}):error(res,404,'Upload session not found.');}
  try{return await handler(req,res);}finally{await releaseSessionLock(lock);}
}
async function readSession(id: string, req: Request): Promise<Session | null> {
  if (!safeId(id)) return null;
  try {
    const value = JSON.parse(await fs.promises.readFile(sessionFile(id), 'utf8')) as Session;
    if (value.userId !== req.user!.id || value.organizationId !== req.user!.organizationId) return null;
    if (Date.now() - new Date(value.createdAt).getTime() > SESSION_TTL_MS && ['UPLOADING','VALIDATED'].includes(value.status)) return null;
    return value;
  } catch { return null; }
}
async function saveSession(session: Session) {
  const target=sessionFile(session.id),temporary=`${target}.${crypto.randomUUID()}.tmp`;
  try{await fs.promises.writeFile(temporary,JSON.stringify(session),{mode:0o600,flag:'wx'});await fs.promises.rename(temporary,target);}
  finally{await fs.promises.unlink(temporary).catch(()=>undefined);}
}
function error(res: Response, status: number, message: string) { return res.status(status).json({ error: message }); }
function basename(name: string) { return path.basename(String(name).replace(/\\/g, '/')).slice(0, 255) || 'upload.csv'; }
function safeBatch(batch:any){if(!batch)return batch;const {files,rejectedRows,...rest}=batch;return {...rest,files:files?.map((file:any)=>({id:file.id,fieldName:file.fieldName,originalFilename:file.originalFilename,sha256:file.sha256,sizeBytes:file.sizeBytes,mediaType:file.mediaType,createdAt:file.createdAt})),rejectedRows};}
function digestFile(filepath: string) { return new Promise<string>((resolve, reject) => { const h = crypto.createHash('sha256'); const stream = fs.createReadStream(filepath); stream.on('data', b => h.update(b)); stream.on('error', reject); stream.on('end', () => resolve(h.digest('hex'))); }); }
function csvRows(filepath: string) {
  let lineBytes=0;
  const guard=new Transform({transform(chunk:Buffer,_encoding,callback){let start=0;while(start<chunk.length){const newline=chunk.indexOf(10,start);const end=newline<0?chunk.length:newline;lineBytes+=end-start;if(lineBytes>MAX_CSV_LINE_BYTES){callback(new Error(`CSV physical line exceeds ${MAX_CSV_LINE_BYTES} bytes`));return;}if(newline<0)break;lineBytes=0;start=newline+1;}callback(null,chunk);}});
  return fs.createReadStream(filepath).pipe(guard).pipe(csv({ strict: true, mapHeaders: ({header}:any)=>header.trim() }));
}
export function parseTimestamp(raw: string, timezone: string): Date {
  // Offset/Z timestamps are unambiguous. Local timestamps are converted using Intl
  // with a round-trip check; ambiguous/nonexistent DST wall times are rejected.
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(raw)) { const date = new Date(raw); if (Number.isNaN(date.getTime())) throw new Error('Invalid timestamp'); return date; }
  const match=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if(!match) throw new Error('Timestamp must be ISO/offset or YYYY-MM-DD HH:mm[:ss]');
  const [,ys,mos,ds,hs,mis,ss='0']=match;
  const target=Date.UTC(Number(ys),Number(mos)-1,Number(ds),Number(hs),Number(mis),Number(ss));
  const normalized=new Date(target);
  if(normalized.getUTCFullYear()!==Number(ys)||normalized.getUTCMonth()!==Number(mos)-1||normalized.getUTCDate()!==Number(ds)||normalized.getUTCHours()!==Number(hs)||normalized.getUTCMinutes()!==Number(mis)||normalized.getUTCSeconds()!==Number(ss))throw new Error('Invalid local timestamp components');
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const partsToEpoch=(date:Date)=>{const p=formatter.formatToParts(date);return Date.UTC(Number(p.find(x=>x.type==='year')!.value),Number(p.find(x=>x.type==='month')!.value)-1,Number(p.find(x=>x.type==='day')!.value),Number(p.find(x=>x.type==='hour')!.value),Number(p.find(x=>x.type==='minute')!.value),Number(p.find(x=>x.type==='second')!.value));};
  const offsets=new Set<number>();
  for(let hours=-36;hours<=36;hours+=6){const probe=target+hours*3600000;offsets.add(partsToEpoch(new Date(probe))-probe);}
  const matches=[...offsets].map(offset=>new Date(target-offset)).filter(candidate=>partsToEpoch(candidate)===target);
  if(matches.length===0) throw new Error('Nonexistent local timestamp in the selected timezone');
  if(matches.length>1) throw new Error('Ambiguous local timestamp; include an explicit UTC offset');
  return matches[0];
}
export function parseMappedTimestamp(raw: string, timezone: string, format?: Mapping['timestampFormat']): Date {
  if (format === 'UNIX_SECONDS' || format === 'UNIX_MILLISECONDS') {
    // Some source exports serialize whole epoch values as decimal numbers (for
    // example, 1377000000.0). Accept only zero-only fractional digits so actual
    // fractional epochs and scientific notation remain invalid.
    const match = /^(\d+)(?:\.0+)?$/.exec(raw.trim());
    if (!match) throw new Error('Expected a whole-number Unix timestamp in the detected format.');
    const numeric = Number(match[1]);
    if (!Number.isSafeInteger(numeric)) throw new Error('Unix timestamp is outside the supported I-BLEND date range.');
    const epoch = format === 'UNIX_SECONDS' ? numeric * 1000 : numeric;
    if (!Number.isSafeInteger(epoch) || epoch < Date.UTC(2000, 0, 1) || epoch >= Date.UTC(2030, 0, 1)) throw new Error('Unix timestamp is outside the supported I-BLEND date range.');
    return new Date(epoch);
  }
  return parseTimestamp(raw, timezone);
}
function parseWeatherTimestamp(raw:string,timezone:string,format?:Mapping['timestampFormat']):Date{
  if(format==='LOCAL_DATETIME'&&/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(raw.trim()))return parseTimestamp(`${raw.trim()} 00:00:00`,timezone);
  return parseMappedTimestamp(raw,timezone,format);
}
export function normalizedValue(value: number, unit: string, measurementType: Mapping['measurementType'], intervalMinutes = 60): { kwh?: number; kw?: number } {
  const u = unit.trim().toLowerCase();
  if (!Number.isFinite(value) || value < 0) throw new Error('Reading must be a finite non-negative number');
  if (measurementType === 'INTERVAL_ENERGY') {
    const factor: Record<string, number> = { kwh: 1, wh: 0.001, mwh: 1000 };
    if (!(u in factor)) throw new Error('Unsupported interval energy unit');
    return { kwh: value * factor[u] };
  }
  const factor: Record<string, number> = { w: 0.001, kw: 1 };
  if (!(u in factor)) throw new Error('Power readings must be declared in W or kW');
  const kw=value*factor[u];
  return measurementType==='AVERAGE_POWER'?{kw,kwh:kw*intervalMinutes/60}:{kw};
}
export function localHourBucket(date:Date,timezone:string){
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const p=fmt.formatToParts(date);const get=(k:string)=>Number(p.find(v=>v.type===k)!.value);
  const minute=get('minute'),second=get('second');
  const bucketStart=new Date(date.getTime()-minute*60000-second*1000-date.getUTCMilliseconds());
  return {key:`${get('year')}-${String(get('month')).padStart(2,'0')}-${String(get('day')).padStart(2,'0')} ${String(get('hour')).padStart(2,'0')}:${bucketStart.getTime()}`,bucketStart};
}
export function integratePowerTrapezoid(previousKw:number,nextKw:number,minutes:number,maxGapMinutes=15){
  if(!Number.isFinite(previousKw)||!Number.isFinite(nextKw)||previousKw<0||nextKw<0||!Number.isFinite(minutes)||minutes<=0)throw new Error('Invalid power interval');
  if(minutes>maxGapMinutes)return null;
  return ((previousKw+nextKw)/2)*(minutes/60);
}

export async function createUploadSession(req: Request, res: Response) {
  try {
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
    // Expire only old session files in this dedicated private directory.
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
      const full = path.join(directory, entry.name);
      try {
        const stale = JSON.parse(await fs.promises.readFile(full, 'utf8')) as Session;
        if (Date.now() - new Date(stale.createdAt).getTime() <= SESSION_TTL_MS || !['UPLOADING','VALIDATED'].includes(stale.status)) continue;
        await fs.promises.unlink(full);
        await cleanupStagedFiles(stale);
      } catch { /* Unknown/corrupt files are left untouched for operator inspection. */ }
    }
    const files = req.body?.files;
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) return error(res, 400, `Provide 1–${MAX_FILES} CSV files.`);
    const datasetType=String(req.body.datasetType||'IBLEND_REAL_WORLD');
    if(!['IBLEND_REAL_WORLD','BDG2_BENCHMARK','ASHRAE_GEPIII',OCCUPANCY_DATASET_TYPE,WEATHER_DATASET_TYPE].includes(datasetType))return error(res,400,'Select a supported dataset source.');
    const profileWarnings=Array.isArray(req.body.profileWarnings)?req.body.profileWarnings:[];
    if(profileWarnings.length>10||profileWarnings.some((warning:any)=>typeof warning!=='string'||warning.length>500))return error(res,400,'Invalid source overlap review warnings.');
    if(datasetType==='IBLEND_REAL_WORLD'){
      const organization=await prisma.organization.findUnique({where:{id:req.user!.organizationId},select:{name:true}});
      if(!organization||!/\bIIIT\s+Delhi\b/i.test(organization.name))return error(res,403,'I-BLEND uploads must use the authenticated IIIT Delhi organization.');
      if(files.some((file:any)=>file.mapping?.autoCreate===true)){
        try{await verifyIBlendAdmin(prisma,req.user!);}catch(e:any){return error(res,e.status||403,e.message||'An active IIIT Delhi organization administrator is required.');}
      }
    }
    if(datasetType===OCCUPANCY_DATASET_TYPE){
      const organization=await prisma.organization.findUnique({where:{id:req.user!.organizationId},select:{name:true}});
      if(!organization||!/\bIIIT\s+Delhi\b/i.test(organization.name))return error(res,403,'I-BLEND occupancy uploads must use the authenticated IIIT Delhi organization.');
    }
    const total = files.reduce((sum: number, f: any) => sum + Number(f?.sizeBytes || 0), 0);
    if (!Number.isSafeInteger(total) || total > MAX_BATCH_BYTES) return error(res, 413, 'Import batch exceeds configured total storage limit.');
    for (const file of files) {
      if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > MAX_FILE_BYTES) return error(res, 413, `Each file must be between 1 byte and ${MAX_FILE_BYTES} bytes.`);
      if (path.extname(String(file.name || '')).toLowerCase() !== '.csv') return error(res, 415, 'Only CSV files are accepted.');
      if(datasetType===OCCUPANCY_DATASET_TYPE){
        const mapping=file.mapping||{};
        if(!mapping.buildingId||!mapping.timestampColumn||!mapping.valueColumn||String(mapping.timestampColumn).length>128||String(mapping.valueColumn).length>128||!mapping.timezone)return error(res,400,'Every occupancy file needs an existing organization building, timestamp/count columns and an IANA timezone.');
        if(mapping.timestampFormat&&!['UNIX_SECONDS','UNIX_MILLISECONDS','LOCAL_DATETIME','OFFSET_DATETIME'].includes(mapping.timestampFormat))return error(res,400,'Occupancy timestamp format is unsupported.');
        try{new Intl.DateTimeFormat('en',{timeZone:mapping.timezone});}catch{return error(res,400,'Every occupancy file must use a valid IANA timezone.');}
        if(String(mapping.sourceLicense||'').length>500)return error(res,400,'Source license attribution is limited to 500 characters.');
        if(mapping.sourceUrl){try{if(new URL(mapping.sourceUrl).protocol!=='https:')throw new Error();}catch{return error(res,400,'Source URL attribution must be a valid HTTPS URL.');}}
        continue;
      }
      if(datasetType===WEATHER_DATASET_TYPE){
        const mapping=file.mapping||{};const measurements=mapping.weatherMeasurements;
        if(!mapping.timestampColumn||!mapping.timestampFormat||!mapping.timezone||!Array.isArray(measurements)||!measurements.length)return error(res,400,'Every weather file needs a timestamp format, timezone, timestamp column, and at least one mapped variable.');
        try{new Intl.DateTimeFormat('en',{timeZone:mapping.timezone});}catch{return error(res,400,'Every weather file must use a valid IANA timezone.');}
        if(measurements.length>32||measurements.some((item:any)=>!WEATHER_VARIABLES.includes(item.variable)||!item.column||String(item.column).length>128||!item.rawUnit||!item.normalizedUnit||String(item.stationId||'').length>255))return error(res,400,'Map each weather measurement to a supported variable, source column, station, and recognized unit.');
        if(String(mapping.stationId||'').length>255||String(mapping.sourceLicense||'').length>500)return error(res,400,'Weather station or source license text exceeds its supported length.');
        if(mapping.sourceUrl){try{if(new URL(mapping.sourceUrl).protocol!=='https:')throw new Error();}catch{return error(res,400,'Source URL attribution must be a valid HTTPS URL.');}}
        continue;
      }
      const autoCreate=datasetType==='IBLEND_REAL_WORLD'&&file.mapping?.autoCreate===true;
      if ((!autoCreate&&(!file.mapping?.buildingId||!file.mapping?.meterId)) || !file.mapping?.timestampColumn || !file.mapping?.valueColumn || String(file.mapping.timestampColumn).length>128 || String(file.mapping.valueColumn).length>128 || !file.mapping?.timezone || !['INTERVAL_ENERGY','AVERAGE_POWER','INSTANTANEOUS_POWER'].includes(file.mapping?.measurementType) || !file.mapping?.unit) return error(res, 400, 'Every energy file requires valid columns, time format, measurement, unit and either a tenant meter mapping or a supported I-BLEND source mapping.');
      if(autoCreate&&!resolveIBlendSource(String(file.mapping.sourceBuildingId||''),String(file.mapping.sourceMeterId||'')))return error(res,400,'The proposed I-BLEND building and meter source is unsupported.');
      if(datasetType!=='IBLEND_REAL_WORLD'&&file.mapping?.autoCreate)return error(res,400,'Automatic campus structure creation is only supported for I-BLEND.');
      if(file.mapping.measurementType==='INSTANTANEOUS_POWER'&&datasetType!=='IBLEND_REAL_WORLD')return error(res,400,'Instantaneous power integration is only enabled for the I-BLEND source.');
      if(String(file.mapping.sourceLicense||'').length>500)return error(res,400,'Source license attribution is limited to 500 characters.');
      if(file.mapping.sourceUrl){try{if(new URL(file.mapping.sourceUrl).protocol!=='https:')throw new Error();}catch{return error(res,400,'Source URL attribution must be a valid HTTPS URL.');}}
      if (file.mapping.measurementType === 'AVERAGE_POWER' && (!Number.isInteger(file.mapping.intervalMinutes) || file.mapping.intervalMinutes < 1 || file.mapping.intervalMinutes > 1440)) return error(res, 400, 'Average power needs an explicit interval from 1 to 1440 minutes.');
      try { new Intl.DateTimeFormat('en', { timeZone: file.mapping.timezone || 'UTC' }); } catch { return error(res, 400, 'Every file must use a valid IANA timezone.'); }
    }
    const orgId = req.user!.organizationId;
    const orgFiles=await prisma.importFile.aggregate({where:{batch:{organizationId:orgId}},_sum:{sizeBytes:true}});
    let stagedBytes=0;
    for(const entry of await fs.promises.readdir(directory,{withFileTypes:true})){
      if(!entry.isFile()||!/^[0-9a-f-]{36}\.json$/i.test(entry.name))continue;
      try{const other=JSON.parse(await fs.promises.readFile(path.join(directory,entry.name),'utf8')) as Session;if(other.organizationId===orgId&&other.status!=='COMPLETED'&&Date.now()-new Date(other.createdAt).getTime()<=SESSION_TTL_MS)stagedBytes+=other.files.reduce((n,f)=>n+f.sizeBytes,0);}catch{/* retain unknown session metadata */}
    }
    const subscription=await prisma.organizationSubscription.findUnique({where:{organizationId:orgId},select:{planKey:true}});
    const plan=plans[subscription?.planKey as keyof typeof plans];
    const storageLimit=plan?.storageBytes;
    const storedBytes=Number(orgFiles._sum.sizeBytes||0)+stagedBytes;
    if(storageLimit!==undefined&&storageLimit!==null&&storedBytes+total>storageLimit)return error(res,413,'This batch exceeds the organization storage allowance. Remove expired uploads or contact your administrator.');
    const disk=await fs.promises.statfs(directory);
    const available=Number(disk.bavail)*Number(disk.bsize);
    if(!Number.isFinite(available)||available<total+256*1024*1024)return error(res,507,'Insufficient private staging storage for this upload. Free disk space and retry.');
    const explicitFiles=files.filter((f:any)=>!(datasetType==='IBLEND_REAL_WORLD'&&f.mapping?.autoCreate===true));
    if(datasetType===OCCUPANCY_DATASET_TYPE){
      const buildingIds=[...new Set(explicitFiles.map((f:any)=>String(f.mapping.buildingId)))];
      const buildings=await prisma.building.findMany({where:{organizationId:orgId,id:{in:buildingIds}},select:{id:true}});
      if(buildings.length!==buildingIds.length)return error(res,400,'Every occupancy building must exist in the authenticated organization.');
    }
    const ids = datasetType===OCCUPANCY_DATASET_TYPE||datasetType===WEATHER_DATASET_TYPE?[]:explicitFiles.map((f: any) => ({ buildingId: String(f.mapping.buildingId), meterId: String(f.mapping.meterId) }));
    if(ids.length){
      const [buildings, meters] = await Promise.all([
        prisma.building.findMany({ where: { organizationId: orgId, id: { in: [...new Set(ids.map((x: any)=>x.buildingId))] } }, select: { id: true } }),
        prisma.meter.findMany({ where: { organizationId: orgId, id: { in: [...new Set(ids.map((x: any)=>x.meterId))] } }, select: { id: true, buildingId: true } }),
      ]);
      if (buildings.length !== new Set(ids.map((x: any)=>x.buildingId)).size || meters.length !== new Set(ids.map((x: any)=>x.meterId)).size || ids.some((x: any)=>!meters.some(m=>m.id===x.meterId && m.buildingId===x.buildingId))) return error(res, 400, 'Every selected building and meter must belong to this organization and match.');
    }
    const session: Session = { id: crypto.randomUUID(), userId: req.user!.id, organizationId: orgId, createdAt: new Date().toISOString(), status:'UPLOADING', datasetType, profileWarnings, files: files.map((f: any)=>({ id: crypto.randomUUID(), originalFilename: basename(f.name), sizeBytes:f.sizeBytes, mapping:f.mapping, uploadedBytes:0 })) };
    for (const file of session.files) await fs.promises.writeFile(dataFile(session.id,file.id), Buffer.alloc(0), { mode:0o600, flag:'wx' });
    await saveSession(session);
    return res.status(201).json({ sessionId:session.id, chunkBytes:CHUNK_BYTES, maxFileBytes:MAX_FILE_BYTES, files:session.files.map(f=>({ fileId:f.id, name:f.originalFilename, uploadedBytes:0, sizeBytes:f.sizeBytes })) });
  } catch { return error(res, 500, 'Could not create the upload session.'); }
}

export async function uploadChunk(req: Request, res: Response) {
  let lock:any;
  try {
    lock=await acquireSessionLock(req.params.sessionId);
    const session = await readSession(req.params.sessionId, req);
    if (!session || session.status !== 'UPLOADING') return error(res, 404, 'Upload session not found.');
    const file = session.files.find(f=>f.id===req.params.fileId);
    if (!file) return error(res, 404, 'Upload file not found.');
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range'] || ''));
    if (!match) return error(res, 400, 'Content-Range is required.');
    const start=Number(match[1]), end=Number(match[2]), total=Number(match[3]);
    if (total !== file.sizeBytes || start !== file.uploadedBytes || end < start || end-start+1 > CHUNK_BYTES) return error(res, 409, `Chunk offset mismatch; resume at byte ${file.uploadedBytes}.`);
    const existingStat=await fs.promises.stat(dataFile(session.id,file.id));
    if(existingStat.size<file.uploadedBytes)return error(res,409,'Staged file is shorter than its accepted offset; discard this session and restart.');
    if(existingStat.size>file.uploadedBytes)await fs.promises.truncate(dataFile(session.id,file.id),file.uploadedBytes);
    const chunkPrefix=`${session.id}-${file.id}.csv.part.`;
    for(const name of await fs.promises.readdir(directory))if(name.startsWith(chunkPrefix)&&name.endsWith('.chunk'))await fs.promises.unlink(path.join(directory,name)).catch(()=>undefined);
    const temp = `${dataFile(session.id,file.id)}.${crypto.randomUUID()}.chunk`;
    let received=0;
    try {
    const output=fs.createWriteStream(temp,{flags:'wx',mode:0o600});
    req.on('data',(chunk: Buffer)=>{ received+=chunk.length; if(received > end-start+1) req.destroy(new Error('Chunk too large')); });
    await pipeline(req,output);
    if(received !== end-start+1) throw new Error('Chunk byte count mismatch');
    const tempHash=await digestFile(temp);
    const expectedHash=String(req.headers['x-chunk-sha256'] || '').toLowerCase();
    if(!/^[a-f0-9]{64}$/.test(expectedHash)||tempHash!==expectedHash) throw new Error('Chunk checksum mismatch');
    // The chunk is bounded to CHUNK_BYTES and is copied only after its checksum passes.
    await fs.promises.appendFile(dataFile(session.id,file.id),await fs.promises.readFile(temp));
    file.uploadedBytes += received;
    await saveSession(session);
    return res.status(200).json({ fileId:file.id, uploadedBytes:file.uploadedBytes, sizeBytes:file.sizeBytes, complete:file.uploadedBytes===file.sizeBytes });
  } catch { return error(res, 400, 'Chunk was interrupted and was not accepted; retry from the reported offset.'); }
  finally { await fs.promises.unlink(temp).catch(()=>undefined); }
  } catch(lockError:any) { return lockError.code==='EEXIST'?res.status(409).json({error:'Another chunk is being accepted for this session; retry shortly.'}):error(res,404,'Upload session not found.'); }
  finally { if(lock){await lock.handle.close().catch(()=>undefined);await fs.promises.unlink(lock.lockPath).catch(()=>undefined);} }
}

export async function getUploadSession(req: Request, res: Response) {
  const session=await readSession(req.params.sessionId,req);
  if(!session) return error(res,404,'Upload session not found.');
  return res.json({ sessionId:session.id,status:session.status,files:session.files.map(f=>({fileId:f.id,name:f.originalFilename,sizeBytes:f.sizeBytes,uploadedBytes:f.uploadedBytes,mapping:f.mapping,sha256:f.sha256,validation:f.validation,processingStatus:f.processingStatus,processedRows:f.processedRows})) });
}

async function discardUploadSessionUnlocked(req:Request,res:Response){
  const session=await readSession(req.params.sessionId,req);
  if(!session)return error(res,404,'Upload session not found.');
  if(!['UPLOADING','VALIDATED'].includes(session.status))return error(res,409,'Only unconfirmed staged uploads can be discarded.');
  await cleanupStagedFiles(session);
  await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);
  return res.status(204).end();
}

async function updateUploadMappingUnlocked(req: Request, res: Response) {
  const session=await readSession(req.params.sessionId,req);
  if(!session || !['UPLOADING','VALIDATED','FAILED'].includes(session.status)) return error(res,404,'Editable upload session not found.');
  const file=session.files.find(f=>f.id===req.params.fileId);
  if(!file) return error(res,404,'Upload file not found.');
  const mapping={...file.mapping,...req.body};
  if(session.datasetType===OCCUPANCY_DATASET_TYPE){
    if(!mapping.buildingId||!mapping.timestampColumn||!mapping.valueColumn||String(mapping.timestampColumn).length>128||String(mapping.valueColumn).length>128||!mapping.timezone)return error(res,400,'Choose an existing organization building, timestamp/count columns and timezone.');
    if(mapping.timestampFormat&&!['UNIX_SECONDS','UNIX_MILLISECONDS','LOCAL_DATETIME','OFFSET_DATETIME'].includes(mapping.timestampFormat))return error(res,400,'Occupancy timestamp format is unsupported.');
    try{new Intl.DateTimeFormat('en',{timeZone:mapping.timezone});}catch{return error(res,400,'Timezone must be a valid IANA name.');}
    if(String(mapping.sourceLicense||'').length>500)return error(res,400,'Source license attribution is limited to 500 characters.');
    if(mapping.sourceUrl){try{if(new URL(mapping.sourceUrl).protocol!=='https:')throw new Error();}catch{return error(res,400,'Source URL attribution must be a valid HTTPS URL.');}}
    const building=await prisma.building.findFirst({where:{id:mapping.buildingId,organizationId:session.organizationId},select:{id:true}});
    if(!building)return error(res,400,'Selected building must belong to this organization.');
    file.mapping=mapping;file.validation=undefined;file.sha256=undefined;session.overlapWarnings=undefined;session.status='UPLOADING';await saveSession(session);
    return res.json({fileId:file.id,mapping:file.mapping});
  }
  const autoCreate=session.datasetType==='IBLEND_REAL_WORLD'&&mapping.autoCreate===true;
  if((!autoCreate&&(!mapping.buildingId||!mapping.meterId))||!mapping.timestampColumn||!mapping.valueColumn||String(mapping.timestampColumn).length>128||String(mapping.valueColumn).length>128||!mapping.timezone||!mapping.unit||!['INTERVAL_ENERGY','AVERAGE_POWER','INSTANTANEOUS_POWER'].includes(mapping.measurementType)) return error(res,400,'Complete the file-specific building/source, column, unit, measurement and timezone mappings.');
  if(autoCreate&&!resolveIBlendSource(String(mapping.sourceBuildingId||''),String(mapping.sourceMeterId||'')))return error(res,400,'The proposed I-BLEND building and meter source is unsupported.');
  if(mapping.measurementType==='INSTANTANEOUS_POWER'&&session.datasetType!=='IBLEND_REAL_WORLD')return error(res,400,'Instantaneous power integration is only enabled for the I-BLEND source.');
  if(mapping.measurementType==='AVERAGE_POWER'&&(!Number.isInteger(mapping.intervalMinutes)||mapping.intervalMinutes<1||mapping.intervalMinutes>1440)) return error(res,400,'Average power needs an explicit interval from 1 to 1440 minutes.');
  try{new Intl.DateTimeFormat('en',{timeZone:mapping.timezone||'UTC'});}catch{return error(res,400,'Timezone must be a valid IANA name.');}
  if(String(mapping.sourceLicense||'').length>500)return error(res,400,'Source license attribution is limited to 500 characters.');
  if(mapping.sourceUrl){try{if(new URL(mapping.sourceUrl).protocol!=='https:')throw new Error();}catch{return error(res,400,'Source URL attribution must be a valid HTTPS URL.');}}
  if(!autoCreate){
    const [building,meter]=await Promise.all([prisma.building.findFirst({where:{id:mapping.buildingId,organizationId:session.organizationId},select:{id:true}}),prisma.meter.findFirst({where:{id:mapping.meterId,organizationId:session.organizationId},select:{id:true,buildingId:true}})]);
    if(!building||!meter||meter.buildingId!==building.id)return error(res,400,'Selected meter and building must match within your organization.');
  }
  file.mapping=mapping; file.validation=undefined; file.sha256=undefined; session.overlapWarnings=undefined; session.status='UPLOADING'; await saveSession(session);
  return res.json({fileId:file.id,mapping:file.mapping});
}

async function validateUploadSessionUnlocked(req: Request, res: Response) {
  const session=await readSession(req.params.sessionId,req);
  if(!session) return error(res,404,'Upload session not found.');
  const results=[];
  try {
    for(const file of session.files){
      if(file.uploadedBytes!==file.sizeBytes) return error(res,409,`${file.originalFilename} is incomplete.`);
      const isOccupancy=session.datasetType===OCCUPANCY_DATASET_TYPE;const isWeather=session.datasetType===WEATHER_DATASET_TYPE;
      const headers=new Set<string>(); let count=0,missing=0,invalid=0,duplicates=0,validMeasurements=0; let lastTimestamp=-Infinity; let firstTimestamp:string|null=null,lastValidTimestamp:string|null=null; const sample:any[]=[];const issues:any[]=[];const seenWeather=new Set<string>();
      await new Promise<void>((resolve,reject)=>{
        const stream=csvRows(dataFile(session.id,file.id));
        stream.on('headers',(h:string[])=>h.forEach(v=>headers.add(v.trim())));
        stream.on('data',(row:any)=>{
          count++;const ts=String(row[file.mapping.timestampColumn]??'').trim();const rowNumber=count+1;
          if(isWeather){
            const rowPreview:any={rowNumber,timestamp:ts,measurements:[],valid:true};let parsedDate:Date|undefined;
            try{if(!ts)throw new Error('Missing weather timestamp.');parsedDate=parseWeatherTimestamp(ts,file.mapping.timezone||'UTC',file.mapping.timestampFormat);}
            catch(e:any){invalid++;rowPreview.valid=false;rowPreview.reason=String(e.message||'Invalid weather timestamp.');if(issues.length<100)issues.push({rowNumber,rawTimestamp:ts||null,rawValue:null,reason:rowPreview.reason});if(sample.length<5)sample.push(rowPreview);return;}
            firstTimestamp??=parsedDate.toISOString();lastValidTimestamp=parsedDate.toISOString();
            for(const measurement of file.mapping.weatherMeasurements||[]){const raw=String(row[measurement.column]??'').trim();if(!raw){missing++;rowPreview.valid=false;if(issues.length<100)issues.push({rowNumber,rawTimestamp:ts,rawValue:null,reason:`Missing ${measurement.variable} measurement.`});continue;}
              try{const converted=normalizeWeatherMeasurement(measurement.variable,raw,measurement.rawUnit,measurement.normalizedUnit);const station=measurement.stationId||file.mapping.stationId||'campus';const key=`${station}:${parsedDate.getTime()}:${measurement.variable}`;if(seenWeather.has(key)){duplicates++;throw new Error(`Duplicate ${measurement.variable} observation for this source and timestamp.`);}seenWeather.add(key);validMeasurements++;rowPreview.measurements.push({stationId:station,stationLabel:measurement.stationLabel||station,variable:measurement.variable,value:raw,normalizedValue:converted.normalizedValue,unit:converted.normalizedUnit});}
              catch(e:any){invalid++;rowPreview.valid=false;const reason=String(e.message||'Invalid weather measurement.');if(issues.length<100)issues.push({rowNumber,rawTimestamp:ts,rawValue:raw,reason});}
            }
            if(!rowPreview.measurements.length)rowPreview.valid=false;if(sample.length<5)sample.push(rowPreview);return;
          }
          const raw=String(row[file.mapping.valueColumn]??'').trim();if(!ts||!raw){missing++;if(issues.length<100)issues.push({rowNumber,rawTimestamp:ts||null,rawValue:raw||null,reason:isOccupancy?'Missing occupancy timestamp or count.':'Missing timestamp or value.'});if(sample.length<5)sample.push({rowNumber,timestamp:ts,value:raw,valid:false,reason:isOccupancy?'Missing occupancy timestamp or count.':'Missing timestamp or value.'});return;}
          try{const parsedDate=parseMappedTimestamp(ts,file.mapping.timezone||'UTC',file.mapping.timestampFormat);const parsed=parsedDate.getTime();if(parsed<=lastTimestamp){if(parsed===lastTimestamp)duplicates++;throw new Error(parsed===lastTimestamp?'Duplicate occupancy timestamp.':'Timestamps must be strictly increasing.');}if(isOccupancy)parseOccupancyCount(raw);else normalizedValue(Number(raw),file.mapping.unit,file.mapping.measurementType,file.mapping.intervalMinutes||60);lastTimestamp=parsed;firstTimestamp??=parsedDate.toISOString();lastValidTimestamp=parsedDate.toISOString();if(sample.length<5)sample.push({rowNumber,timestamp:ts,value:raw,...(isOccupancy?{timestampUtc:parsedDate.toISOString()}:{}),valid:true});}
          catch(e:any){invalid++;const reason=String(e.message||'Invalid row.');if(issues.length<100)issues.push({rowNumber,rawTimestamp:ts,rawValue:raw,reason});if(sample.length<5)sample.push({rowNumber,timestamp:ts,value:raw,valid:false,reason});}
        });
        stream.on('error',reject); stream.on('end',resolve);
      });
      const requiredHeaders=[file.mapping.timestampColumn,...(isWeather?(file.mapping.weatherMeasurements||[]).map(item=>item.column):[file.mapping.valueColumn])];const absent=requiredHeaders.filter(h=>!headers.has(h));
      file.sha256=await digestFile(dataFile(session.id,file.id));
      file.validation={ rowCount:count,missingCount:missing,invalidCount:invalid,duplicateCount:duplicates,validMeasurementCount:validMeasurements,missingColumns:absent,valid:absent.length===0&&count>0&&(isWeather?validMeasurements>0:missing+invalid<count),minTimestamp:firstTimestamp,maxTimestamp:lastValidTimestamp,preview:sample,issues };
      results.push({fileId:file.id,filename:file.originalFilename,sha256:file.sha256,...file.validation});
    }
    const overlapWarnings:any[]=(session.profileWarnings||[]).map((message)=>({profileOverlap:true,message}));
    for(let i=0;i<session.files.length;i++)for(let j=i+1;j<session.files.length;j++){
      const a=session.files[i],b=session.files[j],av=a.validation,bv=b.validation;
      const aSource=a.mapping.autoCreate?a.mapping.sourceMeterId:a.mapping.meterId;
      const bSource=b.mapping.autoCreate?b.mapping.sourceMeterId:b.mapping.meterId;
      if(aSource&&aSource===bSource&&av?.minTimestamp&&bv?.minTimestamp&&new Date(av.minTimestamp)<=new Date(bv.maxTimestamp)&&new Date(bv.minTimestamp)<=new Date(av.maxTimestamp))overlapWarnings.push({files:[a.originalFilename,b.originalFilename],sourceMeterId:aSource,rangeOverlap:true,message:'Timestamp ranges overlap on the same source meter. Review possible duplicate readings before confirming.'});
      if(a.sha256===b.sha256)overlapWarnings.push({files:[a.originalFilename,b.originalFilename],identicalFile:true,message:'The selected files have identical SHA-256 content.'});
    }
    session.overlapWarnings=overlapWarnings;
    session.status='VALIDATED'; await saveSession(session);
    return res.json({sessionId:session.id,ready:results.every(f=>f.valid),files:results,overlapWarnings,summary:{fileCount:results.length,totalBytes:session.files.reduce((n,f)=>n+f.sizeBytes,0),rowsInspected:results.reduce((n,f)=>n+f.rowCount,0),validRows:results.reduce((n,f)=>n+f.rowCount-f.missingCount-f.invalidCount,0),rejectedRows:results.reduce((n,f)=>n+f.missingCount+f.invalidCount,0)}});
  } catch { return error(res,422,'A file is malformed or could not be parsed as a CSV.'); }
}

async function confirmOccupancyUploadSession(session:Session,req:Request,res:Response){
  const organization=await prisma.organization.findUnique({where:{id:session.organizationId},select:{name:true}});
  if(!organization||!/\bIIIT\s+Delhi\b/i.test(organization.name))return error(res,403,'I-BLEND occupancy imports are restricted to the existing IIIT Delhi organization.');
  const files=session.files;
  const stableFiles=files.map(file=>({sha256:file.sha256,mapping:Object.fromEntries(Object.entries(file.mapping).sort(([a],[b])=>a.localeCompare(b)))})).sort((a,b)=>`${a.sha256}:${a.mapping.buildingId}:${a.mapping.sourceBuildingCode||''}`.localeCompare(`${b.sha256}:${b.mapping.buildingId}:${b.mapping.sourceBuildingCode||''}`));
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify({datasetType:OCCUPANCY_DATASET_TYPE,organizationId:session.organizationId,files:stableFiles})).digest('hex');
  let batch:any=null;let transactionCommitted=false;let totals={rows:0,inserted:0,rejected:0,duplicates:0};let minTimestamp:Date|null=null;let maxTimestamp:Date|null=null;
  const fileSummaries:any[]=[];
  try{
    for(const file of files){const stat=await fs.promises.stat(dataFile(session.id,file.id));if(stat.size!==file.sizeBytes||await digestFile(dataFile(session.id,file.id))!==file.sha256)return error(res,409,`Staged file integrity check failed for ${file.originalFilename}. Upload and validate it again.`);}
    batch=await prisma.dataImportBatch.findUnique({where:{organizationId_requestFingerprint:{organizationId:session.organizationId,requestFingerprint:fingerprint}},include:{files:true}});
    if(batch&&batch.status!=='FAILED'){
      for(const file of files)await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);
      await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);
      return res.json({batch:safeBatch(batch),duplicate:true});
    }
    const baseData={
      organizationId:session.organizationId,dataSource:'IBLEND_REAL_WORLD',datasetName:'I-BLEND building-level occupancy',license:[...new Set(files.map(file=>file.mapping.sourceLicense).filter(Boolean))].join(' | ')||OCCUPANCY_SOURCE_LICENSE,
      sourceUrl:files.find(file=>file.mapping.sourceUrl)?.mapping.sourceUrl||OCCUPANCY_SOURCE_URL,originalFilename:files[0].originalFilename,fileSha256:files[0].sha256!,sourceTimezone:'PER_FILE',rawUnit:'people',preprocessingVer:'iblend-occupancy-v1',
      totalRowsProcessed:0,validRecordsCount:0,rejectedCount:0,status:'UPLOADED',progressPercent:0,requestFingerprint:fingerprint,
      mappingJson:JSON.stringify({category:'OCCUPANCY',granularity:'BUILDING_LEVEL',sourceType:'WIFI_ASSOCIATION',files:files.map(file=>({fileId:file.id,originalFilename:file.originalFilename,...file.mapping,sha256:file.sha256}))}),
    };
    if(!batch){
      batch=await prisma.dataImportBatch.create({
        data:{...baseData,files:{create:files.map(file=>({fieldName:'occupancy',originalFilename:file.originalFilename,sha256:file.sha256!,sizeBytes:file.sizeBytes,mediaType:'text/csv',storagePath:dataFile(session.id,file.id)}))}},
        include:{files:true},
      });
    }else{
      await prisma.$transaction(async tx=>{
        await tx.dataImportBatch.update({where:{id:batch.id},data:{...baseData,status:'VALIDATING',progressPercent:5,currentStage:'Refreshing retry file provenance',errorMessage:null,errorLogJson:null,completedAt:null}});
        await tx.importFile.deleteMany({where:{batchId:batch.id}});
        await tx.importFile.createMany({data:files.map(file=>({batchId:batch.id,fieldName:'occupancy',originalFilename:file.originalFilename,sha256:file.sha256!,sizeBytes:file.sizeBytes,mediaType:'text/csv',storagePath:dataFile(session.id,file.id)}))});
      });
    }
    session.status='PROCESSING';files.forEach(file=>{file.processingStatus='QUEUED';file.processedRows=0;});await saveSession(session);
    await prisma.dataImportBatch.update({where:{id:batch.id},data:{status:'PROCESSING',currentStage:'Importing building-level occupancy',progressPercent:10}});
    await prisma.$transaction(async tx=>{
      const buildings=await tx.building.findMany({where:{organizationId:session.organizationId,id:{in:[...new Set(files.map(file=>file.mapping.buildingId))]}},select:{id:true,externalId:true,name:true}});
      if(buildings.length!==new Set(files.map(file=>file.mapping.buildingId)).size)throw new Error('A selected building no longer belongs to the IIIT Delhi organization.');
      const buildingById=new Map(buildings.map(building=>[building.id,building]));
      for(const buildingId of [...new Set(files.map(file=>file.mapping.buildingId))].sort()){
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`${session.organizationId}:occupancy:${buildingId}`}, 0))`;
      }
      const seenByBuilding=new Map<string,Set<number>>();const persistedByBuilding=new Map<string,Set<number>>();
      for(const file of files){
        const beforeRows=totals.rows,beforeInserted=totals.inserted,beforeRejected=totals.rejected,beforeDuplicates=totals.duplicates;
        const mapping=file.mapping;const building=buildingById.get(mapping.buildingId)!;let rowNumber=1;const buffer:any[]=[];const rejects:any[]=[];
        const seen=seenByBuilding.get(building.id)||new Set<number>();seenByBuilding.set(building.id,seen);
        const persisted=persistedByBuilding.get(building.id)||new Set<number>();persistedByBuilding.set(building.id,persisted);
        file.processingStatus='PROCESSING';await saveSession(session);
        const flush=async()=>{
          if(buffer.length){
            const staged=buffer.splice(0);
            const timestamps=staged.map(record=>record.timestamp);
            const existing=await tx.occupancyRecord.findMany({where:{organizationId:session.organizationId,buildingId:building.id,granularity:'BUILDING_LEVEL',dataSource:'IBLEND_REAL_WORLD',timestamp:{in:timestamps}},select:{timestamp:true}});
            const existingTimes=new Set(existing.map(record=>record.timestamp.getTime()));
            const fresh:any[]=[];
            for(const record of staged){const epoch=record.timestamp.getTime();if(existingTimes.has(epoch)||persisted.has(epoch)){totals.rejected++;totals.duplicates++;rejects.push({batchId:batch.id,fileField:file.originalFilename,rowNumber:record.sourceRow,externalBuildingId:mapping.sourceBuildingCode||building.externalId||null,rawTimestamp:record.sourceLocalTime,rawValue:String(record.occupancyCount),reason:'An I-BLEND building-level occupancy record already exists for this building and timestamp.'});}else{persisted.add(epoch);const {sourceRow:_sourceRow,...persistable}=record;fresh.push(persistable);}}
            if(fresh.length){const result=await tx.occupancyRecord.createMany({data:fresh,skipDuplicates:true});totals.inserted+=result.count;if(result.count<fresh.length){totals.duplicates+=fresh.length-result.count;totals.rejected+=fresh.length-result.count;}}
          }
          if(rejects.length)await tx.importRejectedRow.createMany({data:rejects.splice(0)});
        };
        await new Promise<void>((resolve,reject)=>{
          const stream=csvRows(dataFile(session.id,file.id));
          stream.on('data',(row:any)=>{stream.pause();void(async()=>{
            rowNumber++;totals.rows++;
            const rawTimestamp=String(row[mapping.timestampColumn]??'').trim();const rawCount=String(row[mapping.valueColumn]??'').trim();
            try{
              if(!rawTimestamp||!rawCount)throw new Error('Missing occupancy timestamp or count.');
              const timestamp=parseMappedTimestamp(rawTimestamp,mapping.timezone||'Asia/Kolkata',mapping.timestampFormat);
              const occupancyCount=parseOccupancyCount(rawCount);
              const epoch=timestamp.getTime();if(seen.has(epoch))throw new Error('Duplicate occupancy timestamp in this file or another selected file for the same building.');
              seen.add(epoch);buffer.push({organizationId:session.organizationId,buildingId:building.id,roomId:null,batchId:batch.id,timestamp,sourceLocalTime:rawTimestamp,sourceExternalBuildingId:mapping.sourceBuildingCode||building.externalId||null,occupancyCount,sourceType:'WIFI_ASSOCIATION',granularity:'BUILDING_LEVEL',dataSource:'IBLEND_REAL_WORLD',confidence:0.85,sourceRow:rowNumber});
              if(minTimestamp===null||timestamp<minTimestamp)minTimestamp=timestamp;if(maxTimestamp===null||timestamp>maxTimestamp)maxTimestamp=timestamp;
            }catch(error:any){totals.rejected++;rejects.push({batchId:batch.id,fileField:file.originalFilename,rowNumber,externalBuildingId:mapping.sourceBuildingCode||building.externalId||null,rawTimestamp:rawTimestamp||null,rawValue:rawCount||null,reason:String(error.message||'Invalid occupancy row.').slice(0,500)});}
            try{if(buffer.length>=ROW_BATCH_SIZE||rejects.length>=ROW_BATCH_SIZE){await flush();file.processedRows=totals.rows;await saveSession(session);}stream.resume();}catch(error){stream.destroy(error as Error);}
          })();});
          stream.on('error',reject);stream.on('end',async()=>{try{await flush();resolve();}catch(error){reject(error);}});
        });
        file.processedRows=totals.rows-beforeRows;file.processingStatus='COMPLETED';await saveSession(session);
        fileSummaries.push({filename:file.originalFilename,sizeBytes:file.sizeBytes,status:'COMPLETED',totalRowsProcessed:totals.rows-beforeRows,importedRecords:totals.inserted-beforeInserted,rejectedRecords:totals.rejected-beforeRejected,duplicateRecords:totals.duplicates-beforeDuplicates,sha256:file.sha256,buildingId:building.id,buildingName:building.name,sourceBuildingCode:mapping.sourceBuildingCode||null});
      }
      await tx.dataImportBatch.update({where:{id:batch.id},data:{totalRowsProcessed:totals.rows,validRecordsCount:totals.inserted,rejectedCount:totals.rejected,minTimestamp,maxTimestamp,status:totals.rejected?'COMPLETED_WITH_WARNINGS':'COMPLETED',progressPercent:100,currentStage:null,completedAt:new Date(),errorMessage:null,errorLogJson:JSON.stringify({category:'OCCUPANCY',files:fileSummaries,duplicateCount:totals.duplicates,importedRecords:totals.inserted,rejectedRecords:totals.rejected})}});
    },{maxWait:30000,timeout:3_600_000});
    transactionCommitted=true;
    batch=await prisma.dataImportBatch.findFirst({where:{id:batch.id,organizationId:session.organizationId},include:{files:true,_count:{select:{occupancyRecords:true,rejectedRows:true}}}});
    const storedPaths=new Set<string>((batch?.files||[]).map((file:any)=>file.storagePath));
    for(const file of files)if(!storedPaths.has(dataFile(session.id,file.id)))await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);
    session.status='COMPLETED';await saveSession(session);await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);
    return res.status(201).json({batch:safeBatch(batch),duplicate:false,files:fileSummaries,summary:totals});
  }catch(errorValue:any){
    if(transactionCommitted){session.status='COMPLETED';await saveSession(session).catch(()=>undefined);return res.status(201).json({batch:safeBatch(batch),duplicate:false,cleanupWarning:'Import committed; staging cleanup can be retried by an operator.'});}
    const detail=String(errorValue?.message||'Unknown occupancy import failure').replace(/[\r\n\t]+/g,' ').slice(0,500);
    if(batch?.id)await prisma.dataImportBatch.updateMany({where:{id:batch.id,organizationId:session.organizationId},data:{status:'FAILED',progressPercent:100,currentStage:null,errorMessage:`Occupancy import failed: ${detail}`,errorLogJson:JSON.stringify({category:'OCCUPANCY',message:detail}),completedAt:new Date()}}).catch(()=>undefined);
    session.status='FAILED';files.forEach(file=>{if(file.processingStatus==='PROCESSING'||file.processingStatus==='QUEUED')file.processingStatus='FAILED';});await saveSession(session);
    return error(res,500,`Occupancy import failed transactionally: ${detail}`);
  }
}

async function confirmWeatherUploadSession(session:Session,req:Request,res:Response){
  const orgId=session.organizationId;const files=session.files;const fingerprint=crypto.createHash('sha256').update(JSON.stringify({datasetType:WEATHER_DATASET_TYPE,organizationId:orgId,files:files.map(file=>({sha256:file.sha256,mapping:file.mapping})).sort((a,b)=>`${a.sha256}:${a.mapping.stationId||'campus'}`.localeCompare(`${b.sha256}:${b.mapping.stationId||'campus'}`))})).digest('hex');
  let batch:any;let rows=0,inserted=0,rejected=0,duplicates=0,minTimestamp:Date|null=null,maxTimestamp:Date|null=null;
  try{
    for(const file of files){if(await digestFile(dataFile(session.id,file.id))!==file.sha256)return error(res,409,`Staged file integrity check failed for ${file.originalFilename}.`);}
    batch=await prisma.dataImportBatch.findUnique({where:{organizationId_requestFingerprint:{organizationId:orgId,requestFingerprint:fingerprint}},include:{files:true}});
    if(batch&&batch.status!=='FAILED'){for(const file of files)await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);return res.json({batch:safeBatch(batch),duplicate:true});}
    if(!batch)batch=await prisma.dataImportBatch.create({data:{organizationId:orgId,dataSource:WEATHER_DATASET_TYPE,datasetName:'Historical campus weather observations',license:[...new Set(files.map(file=>file.mapping.sourceLicense).filter(Boolean))].join(' | ')||'Source license not provided',sourceUrl:files.find(file=>file.mapping.sourceUrl)?.mapping.sourceUrl||null,originalFilename:files[0].originalFilename,fileSha256:files[0].sha256!,sourceTimezone:'PER_FILE',rawUnit:'PER_VARIABLE',preprocessingVer:'weather-stream-v1',totalRowsProcessed:0,validRecordsCount:0,rejectedCount:0,status:'UPLOADED',progressPercent:0,requestFingerprint:fingerprint,mappingJson:JSON.stringify({observedWeather:true,files:files.map(file=>({fileId:file.id,...file.mapping,sha256:file.sha256}))}),files:{create:files.map(file=>({fieldName:'weather',originalFilename:file.originalFilename,sha256:file.sha256!,sizeBytes:file.sizeBytes,mediaType:'text/csv',storagePath:dataFile(session.id,file.id)}))}},include:{files:true}});
    session.status='PROCESSING';await saveSession(session);await prisma.dataImportBatch.update({where:{id:batch.id},data:{status:'PROCESSING',currentStage:'Streaming historical weather observations',progressPercent:10}});
    const fileByName=new Map<string,any>((batch.files||[]).map((file:any)=>[file.originalFilename,file]));
    await prisma.$transaction(async(tx:any)=>{
      let observationBuffer:any[]=[];let rejectedBuffer:any[]=[];
      const flush=async()=>{
        if(observationBuffer.length){const groups=new Map<string,any[]>();for(const item of observationBuffer){const key=`${item.sourceKey}:${item.variable}`;groups.set(key,[...(groups.get(key)||[]),item]);}
          for(const candidates of groups.values()){
            const existing=await tx.weatherObservation.findMany({where:{organizationId:orgId,sourceKey:candidates[0].sourceKey,variable:candidates[0].variable,timestamp:{in:candidates.map(item=>item.timestamp)}},select:{timestamp:true,sourceKey:true,variable:true}});const keys=new Set(existing.map((item:any)=>`${item.sourceKey}:${item.variable}:${item.timestamp.getTime()}`));const fresh=[] as any[];
            for(const item of candidates){const key=`${item.sourceKey}:${item.variable}:${item.timestamp.getTime()}`;if(keys.has(key)){duplicates++;rejected++;rejectedBuffer.push({batchId:batch.id,fileField:item.fileField,rowNumber:item.sourceRow,rawTimestamp:item.sourceLocalTimestamp,rawValue:String(item.rawValue),reason:'Duplicate weather observation for this source, timestamp, and variable.',qualityStatus:'INVALID_REJECTED'});}else{keys.add(key);const {fileField:_field, ...persistable}=item;fresh.push(persistable);}}
            if(fresh.length){const result=await tx.weatherObservation.createMany({data:fresh,skipDuplicates:true});inserted+=result.count;}
          }
          observationBuffer=[];
        }
        if(rejectedBuffer.length){await tx.importRejectedRow.createMany({data:rejectedBuffer});rejectedBuffer=[];}
      };
      for(const file of files){const mapping=file.mapping;const manifest=fileByName.get(file.originalFilename);if(!manifest)throw new Error(`Weather source file provenance is missing for ${file.originalFilename}.`);
        const stream=csvRows(dataFile(session.id,file.id));let rowNumber=1;
        for await(const row of stream){rowNumber++;rows++;const rawTimestamp=String(row[mapping.timestampColumn]??'').trim();let timestamp:Date;
          try{timestamp=parseWeatherTimestamp(rawTimestamp,mapping.timezone,mapping.timestampFormat);}catch(error:any){rejected++;rejectedBuffer.push({batchId:batch.id,fileField:file.originalFilename,rowNumber,rawTimestamp:rawTimestamp||null,rawValue:null,reason:String(error.message||'Invalid weather timestamp.'),qualityStatus:'INVALID_REJECTED'});if(observationBuffer.length+rejectedBuffer.length>=ROW_BATCH_SIZE)await flush();continue;}
          minTimestamp=minTimestamp&&minTimestamp<timestamp?minTimestamp:timestamp;maxTimestamp=maxTimestamp&&maxTimestamp>timestamp?maxTimestamp:timestamp;
          for(const measurement of mapping.weatherMeasurements||[]){const rawSource=String(row[measurement.column]??'');const raw=rawSource.trim();try{if(!raw)throw new Error(`Missing ${measurement.variable} measurement.`);const normalized=normalizeWeatherMeasurement(measurement.variable,raw,measurement.rawUnit,measurement.normalizedUnit);const stationId=String(measurement.stationId||mapping.stationId||'').trim()||null;observationBuffer.push({organizationId:orgId,batchId:batch.id,importFileId:manifest.id,stationId,sourceKey:stationId||'CAMPUS',variable:measurement.variable,timestamp,sourceLocalTimestamp:rawTimestamp,timezone:mapping.timezone,rawValue:rawSource,rawUnit:normalized.rawUnit,normalizedValue:normalized.normalizedValue,normalizedUnit:normalized.normalizedUnit,qualityStatus:'VALIDATED',sourceRow:rowNumber,provenanceJson:JSON.stringify({sourceFilename:file.originalFilename,fileSha256:file.sha256,stationLabel:measurement.stationLabel||stationId,sourceMetadata:mapping.sourceMetadataJson?JSON.parse(mapping.sourceMetadataJson):undefined}),fileField:file.originalFilename});}
            catch(error:any){rejected++;rejectedBuffer.push({batchId:batch.id,fileField:file.originalFilename,rowNumber,rawTimestamp,rawValue:raw||null,reason:String(error.message||'Invalid weather measurement.'),qualityStatus:'INVALID_REJECTED'});}
          }
          if(observationBuffer.length+rejectedBuffer.length>=ROW_BATCH_SIZE)await flush();
        }
      }
      await flush();await tx.dataImportBatch.update({where:{id:batch.id},data:{totalRowsProcessed:rows,validRecordsCount:inserted,rejectedCount:rejected,minTimestamp,maxTimestamp,status:rejected?'COMPLETED_WITH_WARNINGS':'COMPLETED',progressPercent:100,currentStage:null,completedAt:new Date(),errorMessage:null,errorLogJson:JSON.stringify({duplicateCount:duplicates,weatherObservationCount:inserted})}});
    },{maxWait:30000,timeout:3600000});
    batch=await prisma.dataImportBatch.findFirst({where:{id:batch.id,organizationId:orgId},include:{files:true,_count:{select:{weatherObservations:true,rejectedRows:true}}}}).catch(()=>batch);
    for(const file of files)await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);session.status='COMPLETED';await saveSession(session);await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);
    return res.status(201).json({batch:safeBatch(batch),duplicate:false,summary:{rows,inserted,rejected,duplicates}});
  }catch(errorValue:any){const detail=String(errorValue?.message||'Unknown weather import failure').replace(/[\r\n\t]+/g,' ').slice(0,500);if(batch?.id)await prisma.dataImportBatch.updateMany({where:{id:batch.id,organizationId:orgId},data:{status:'FAILED',progressPercent:100,currentStage:null,errorMessage:`Weather import failed: ${detail}`,completedAt:new Date()}}).catch(()=>undefined);session.status='FAILED';await saveSession(session);return error(res,500,`Weather import failed transactionally: ${detail}`);}
}

async function confirmUploadSessionUnlocked(req: Request, res: Response) {
  const session=await readSession(req.params.sessionId,req);
  if(!session || !['VALIDATED','FAILED'].includes(session.status)) return error(res,409,'Validate the complete batch before confirming it.');
  if(session.overlapWarnings?.length&&req.body?.acknowledgeOverlaps!==true)return error(res,409,'Review the overlapping/identical source warnings and explicitly acknowledge them before confirming.');
  if(session.files.some(f=>!f.validation?.valid)) return error(res,422,'Every file must pass validation before import.');
  if(session.files.some(f=>!f.sha256)) return error(res,409,'File hashes are missing; validate the batch again.');
  if(session.datasetType===OCCUPANCY_DATASET_TYPE)return confirmOccupancyUploadSession(session,req,res);
  if(session.datasetType===WEATHER_DATASET_TYPE)return confirmWeatherUploadSession(session,req,res);
  if(session.datasetType==='IBLEND_REAL_WORLD'){
    try{await verifyIBlendAdmin(prisma,req.user!);}catch(e:any){return error(res,e.status||403,e.message||'An active IIIT Delhi organization administrator is required.');}
  }
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify({datasetType:session.datasetType,files:session.files.map(f=>({sha256:f.sha256,mapping:f.mapping})).sort((a,b)=>`${a.sha256}:${a.mapping.sourceBuildingId||''}:${a.mapping.sourceMeterId||''}:${a.mapping.buildingId||''}:${a.mapping.meterId||''}`.localeCompare(`${b.sha256}:${b.mapping.sourceBuildingId||''}:${b.mapping.sourceMeterId||''}:${b.mapping.buildingId||''}:${b.mapping.meterId||''}`))})).digest('hex');
  const orgId=session.organizationId;
  let batch:any; let createdStructure:any[]=[]; let processingStage='preparing'; let readingTransactionCommitted=false; let completedBatch:any=null;
  try {
    for(const file of session.files){const stat=await fs.promises.stat(dataFile(session.id,file.id));if(stat.size!==file.sizeBytes||await digestFile(dataFile(session.id,file.id))!==file.sha256)return error(res,409,`Staged file integrity check failed for ${file.originalFilename}. Upload and validate it again.`);}
    batch=await prisma.dataImportBatch.findUnique({where:{organizationId_requestFingerprint:{organizationId:orgId,requestFingerprint:fingerprint}},include:{files:true}});
    if(batch && batch.status!=='FAILED') { for(const f of session.files) await fs.promises.unlink(dataFile(session.id,f.id)).catch(()=>undefined); await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined); return res.json({batch:safeBatch(batch),duplicate:true}); }
    if(!batch) batch=await prisma.dataImportBatch.create({data:{organizationId:orgId,dataSource:session.datasetType,datasetName:session.datasetType,license:[...new Set(session.files.map(f=>f.mapping.sourceLicense).filter(Boolean))].join(' | ')||'Unspecified; operator must verify rights before import',sourceUrl:session.files[0].mapping.sourceUrl||null,originalFilename:session.files[0].originalFilename,fileSha256:session.files[0].sha256!,sourceTimezone:'PER_FILE',rawUnit:'PER_FILE',preprocessingVer:'streaming-v1',totalRowsProcessed:0,validRecordsCount:0,status:'UPLOADED',progressPercent:0,requestFingerprint:fingerprint,mappingJson:JSON.stringify({files:session.files.map(f=>({fileId:f.id,...f.mapping,sha256:f.sha256}))}),files:{create:session.files.map(f=>({fieldName:'readings',originalFilename:f.originalFilename,sha256:f.sha256!,sizeBytes:f.sizeBytes,mediaType:'text/csv',storagePath:dataFile(session.id,f.id)}))}},include:{files:true}});
    session.status='PROCESSING'; session.files.forEach(file=>{file.processingStatus='QUEUED';file.processedRows=0;}); await saveSession(session);
    await prisma.dataImportBatch.update({where:{id:batch.id},data:{status:'VALIDATING',currentStage:'Rechecking staged files and mappings',progressPercent:5,errorMessage:null}});
    await prisma.dataImportBatch.update({where:{id:batch.id},data:{status:'PROCESSING',currentStage:'Streaming validated files',progressPercent:10}});
    // Phase A commits only stable campus assets. A later reading transaction can
    // fail without rolling these valid organization records back.
    const resolvedMappings=new Map<string,Mapping>();
    if(session.datasetType==='IBLEND_REAL_WORLD'){
      processingStage='campus structure';
      const automaticFiles=session.files.filter(file=>file.mapping.autoCreate===true);
      if(automaticFiles.length){
        const structures=await prisma.$transaction(async tx=>{
          await verifyIBlendAdmin(tx,req.user!);
          return ensureIBlendStructure(tx,orgId,automaticFiles.map(file=>({buildingCode:String(file.mapping.sourceBuildingId||''),sourceMeterId:String(file.mapping.sourceMeterId||'')})));
        },{maxWait:30000,timeout:60000});
        for(const file of automaticFiles){
          const destination=structures.get(`${file.mapping.sourceBuildingId}:${file.mapping.sourceMeterId}`);
          if(!destination)throw new Error(`Could not resolve the proposed source mapping for ${file.originalFilename}.`);
          resolvedMappings.set(file.id,{...file.mapping,buildingId:destination.buildingId,meterId:destination.meterId});
        }
        createdStructure=[...new Map([...structures.values()].map(item=>[item.buildingCode,{code:item.buildingCode,id:item.buildingId,name:item.buildingName,meters:[]}])).values()];
        for(const item of structures.values()){
          const building=createdStructure.find((candidate:any)=>candidate.code===item.buildingCode);
          if(!building.meters.some((meter:any)=>meter.id===item.meterId))building.meters.push({id:item.meterId,name:item.meterName,sourceMeterId:item.sourceMeterId});
        }
        await prisma.dataImportBatch.update({where:{id:batch.id},data:{mappingJson:JSON.stringify({files:session.files.map(file=>({fileId:file.id,...(resolvedMappings.get(file.id)||file.mapping),sha256:file.sha256}))}),currentStage:'Campus structure committed; importing readings'}});
      }
    }
    let totalRows=0,validRows=0,importedRows=0,duplicateRows=0,rejectedRows=0,completedFiles=0; let minTs:Date|null=null,maxTs:Date|null=null; const fileSummaries:any[]=[];
    processingStage='energy readings';
    await prisma.$transaction(async tx=>{
      for(const file of session.files){
        const before={rows:totalRows,valid:validRows,imported:importedRows,duplicates:duplicateRows,rejected:rejectedRows};
        file.processingStatus='PROCESSING'; await saveSession(session);
        const mapping=resolvedMappings.get(file.id)||file.mapping;
        const meter=await tx.meter.findFirst({where:{id:mapping.meterId,buildingId:mapping.buildingId,organizationId:orgId},select:{id:true}});
        if(!meter) throw new Error('A selected meter no longer belongs to the import organization/building.');
        let rowNumber=1, previousTs=-Infinity; const buffer:any[]=[]; const rejects:any[]=[]; let pending:any=null;
        const flush=async()=>{ if(buffer.length){const rows=buffer.splice(0);const result=await tx.energyReading.createMany({data:rows,skipDuplicates:true});importedRows+=result.count;duplicateRows+=rows.length-result.count;} if(rejects.length){await tx.importRejectedRow.createMany({data:rejects.splice(0)});} };
        const emitPending=async()=>{
          if(!pending)return;
          if(pending.samples===1){rejectedRows++;rejects.push({batchId:batch.id,fileField:file.originalFilename,rowNumber:pending.rowNumber,externalBuildingId:mapping.sourceBuildingId||null,externalMeterId:mapping.sourceMeterId||null,rawTimestamp:pending.localTime,rawValue:String(pending.firstRaw),reason:'A single instantaneous-power sample has no measured interval; no duration or energy was assumed.',qualityStatus:'INVALID_REJECTED'});pending=null;return;}
          if(pending.integratedMinutes<=0&&pending.samples>1){rejectedRows++;rejects.push({batchId:batch.id,fileField:file.originalFilename,rowNumber:pending.rowNumber,externalBuildingId:mapping.sourceBuildingId||null,externalMeterId:mapping.sourceMeterId||null,rawTimestamp:pending.localTime,rawValue:String(pending.firstRaw),reason:`No adjacent sample interval was within the I-BLEND ${pending.maxGapMinutes}-minute integration limit; no energy was fabricated.`,qualityStatus:'INVALID_REJECTED'});pending=null;return;}
          const integrated=pending.integratedMinutes;
          const energy=pending.energyKwh;
          const quality=(integrated<60||pending.skippedGaps>0)?'FLAGGED_OUTLIER':'CALCULATED_INTERVAL';
          buffer.push({organizationId:orgId,buildingId:mapping.buildingId,meterId:mapping.meterId,batchId:batch.id,timestamp:pending.bucketStart,sourceLocalTime:pending.localTime,sourceExternalBuildingId:mapping.sourceBuildingId||null,sourceExternalMeterId:mapping.sourceMeterId||null,consumptionKwh:Number(energy.toFixed(6)),powerKw:Number((energy/(integrated/60)).toFixed(4)),rawReading:Number((pending.sumRaw/pending.samples).toFixed(4)),rawUnit:mapping.unit,intervalMinutes:Math.max(1,Math.round(integrated)),dataSource:session.datasetType,source:session.datasetType,qualityStatus:quality});validRows++;pending=null;
        };
        await new Promise<void>((resolve,reject)=>{
          const stream=csvRows(dataFile(session.id,file.id));
          stream.on('data',(row:any)=>{ stream.pause(); void (async()=>{ rowNumber++; totalRows++; try {
            const rawTs=String(row[mapping.timestampColumn]??'').trim(); const raw=String(row[mapping.valueColumn]??'').trim();
            if(!rawTs||!raw) throw new Error('Missing timestamp or reading');
            const ts=parseMappedTimestamp(rawTs,mapping.timezone||'UTC',mapping.timestampFormat); if(ts.getTime()<=previousTs) throw new Error('Duplicate or out-of-order timestamp; source rows must be strictly chronological'); previousTs=ts.getTime();
            const val=normalizedValue(Number(raw),mapping.unit,mapping.measurementType,mapping.intervalMinutes||60);
            if(minTs===null||ts<minTs) minTs=ts; if(maxTs===null||ts>maxTs) maxTs=ts;
            if(mapping.measurementType==='INSTANTANEOUS_POWER'){
              const bucket=localHourBucket(ts,mapping.timezone||'Asia/Kolkata');
              if(pending&&pending.bucketKey!==bucket.key){
                // The interval ending at the hour boundary completes the preceding
                // bucket. Integrate its measured endpoints before emitting that hour.
                const boundaryGap=(ts.getTime()-pending.lastTs.getTime())/60000;
                const boundarySegment=integratePowerTrapezoid(pending.lastKw,val.kw!,boundaryGap,15);
                if(boundarySegment!==null){pending.energyKwh+=boundarySegment;pending.integratedMinutes+=boundaryGap;}else pending.skippedGaps++;
                pending.lastTs=ts;pending.lastKw=val.kw!;
                await emitPending();
              }
              if(!pending)pending={bucketKey:bucket.key,bucketStart:bucket.bucketStart,firstTs:ts,lastTs:ts,lastKw:val.kw!,firstRaw:Number(raw),sumRaw:Number(raw),samples:1,energyKwh:0,integratedMinutes:0,skippedGaps:0,rowNumber,localTime:rawTs,maxGapMinutes:15};
              else{const gap=(ts.getTime()-pending.lastTs.getTime())/60000;const segment=integratePowerTrapezoid(pending.lastKw,val.kw!,gap,15);if(segment!==null){pending.energyKwh+=segment;pending.integratedMinutes+=gap;}else pending.skippedGaps++;pending.lastTs=ts;pending.lastKw=val.kw!;pending.sumRaw+=Number(raw);pending.samples++;}
            }else{
              buffer.push({organizationId:orgId,buildingId:mapping.buildingId,meterId:mapping.meterId,batchId:batch.id,timestamp:ts,sourceLocalTime:rawTs,sourceExternalBuildingId:mapping.sourceBuildingId||null,sourceExternalMeterId:mapping.sourceMeterId||null,consumptionKwh:val.kwh!,powerKw:val.kw??null,rawReading:Number(raw),rawUnit:mapping.unit,intervalMinutes:mapping.measurementType==='AVERAGE_POWER'?(mapping.intervalMinutes||60):60,dataSource:session.datasetType,source:session.datasetType,qualityStatus:mapping.measurementType==='AVERAGE_POWER'?'CALCULATED_INTERVAL':'MEASURED'}); validRows++;
            }
          }catch(e:any){ rejectedRows++; rejects.push({batchId:batch.id,fileField:file.originalFilename,rowNumber,externalBuildingId:mapping.sourceBuildingId||null,externalMeterId:mapping.sourceMeterId||null,rawTimestamp:String(row[mapping.timestampColumn]??''),rawValue:String(row[mapping.valueColumn]??''),reason:String(e.message||'Invalid row').slice(0,500),qualityStatus:'INVALID_REJECTED'}); }
          try{if(buffer.length>=ROW_BATCH_SIZE||rejects.length>=ROW_BATCH_SIZE)await flush();stream.resume();}catch(e){stream.destroy(e as Error);}})();
        });
          stream.on('error',reject); stream.on('end',async()=>{try{await flush();resolve();}catch(e){reject(e);}});
        });
        await emitPending(); await flush();
        completedFiles++;
        file.processingStatus='COMPLETED';file.processedRows=totalRows-before.rows;await saveSession(session);
        fileSummaries.push({filename:file.originalFilename,sizeBytes:file.sizeBytes,status:'COMPLETED',totalRowsProcessed:totalRows-before.rows,validRecords:validRows-before.valid,importedRecords:importedRows-before.imported,duplicateRecords:duplicateRows-before.duplicates,rejectedRecords:rejectedRows-before.rejected,sha256:file.sha256,mapping:mapping});
      }
      const storedRejectedRows=await tx.importRejectedRow.count({where:{batchId:batch.id}});
      if(storedRejectedRows!==rejectedRows)throw new Error(`Rejected-row persistence mismatch: expected ${rejectedRows}, found ${storedRejectedRows}.`);
      completedBatch=await tx.dataImportBatch.update({where:{id:batch.id},data:{totalRowsProcessed:totalRows,validRecordsCount:importedRows,rejectedCount:rejectedRows,minTimestamp:minTs,maxTimestamp:maxTs,status:(rejectedRows+duplicateRows)?'COMPLETED_WITH_WARNINGS':'COMPLETED',progressPercent:100,currentStage:null,completedAt:new Date(),errorMessage:null,errorLogJson:JSON.stringify({fileCount:completedFiles,files:fileSummaries,duplicateCount:duplicateRows,validatedMeasurementRecords:validRows,importedRecords:importedRows})}});
    },{maxWait:30000,timeout:3_600_000});
    readingTransactionCommitted=true;
    batch=await prisma.dataImportBatch.findFirst({where:{id:batch.id,organizationId:orgId},include:{files:true}}).catch(()=>completedBatch);
    const referencedPaths=new Set<string>((batch?.files||[]).map((file:any)=>file.storagePath));
    for(const file of session.files)if(!referencedPaths.has(dataFile(session.id,file.id)))await fs.promises.unlink(dataFile(session.id,file.id)).catch(()=>undefined);
    session.status='COMPLETED'; await saveSession(session); await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);
    return res.status(201).json({batch:safeBatch(batch),duplicate:false,createdStructure});
  } catch(e:any){
    if(e?.code==='P2002'){
      const existing=await prisma.dataImportBatch.findUnique({where:{organizationId_requestFingerprint:{organizationId:orgId,requestFingerprint:fingerprint}},include:{files:true}}).catch(()=>null);
      if(existing&&existing.status!=='FAILED'){for(const f of session.files)await fs.promises.unlink(dataFile(session.id,f.id)).catch(()=>undefined);await fs.promises.unlink(sessionFile(session.id)).catch(()=>undefined);return res.json({batch:safeBatch(existing),duplicate:true});}
    }
    if(readingTransactionCommitted){
      session.status='COMPLETED'; await saveSession(session).catch(()=>undefined);
      return res.status(201).json({batch:safeBatch(completedBatch||batch),duplicate:false,createdStructure,cleanupWarning:'Import committed; staging cleanup can be retried by an operator.'});
    }
    const detail=String(e?.message||'Unknown processing error').replace(/[\r\n\t]+/g,' ').slice(0,500);
    if(batch?.id) await prisma.dataImportBatch.updateMany({where:{id:batch.id,organizationId:orgId},data:{status:'FAILED',progressPercent:100,currentStage:null,errorMessage:`${processingStage} failed: ${detail}`,errorLogJson:JSON.stringify({stage:processingStage,errorName:String(e?.name||'Error').slice(0,100),message:detail,structureCommitted:createdStructure.length>0,files:session.files.map(f=>({filename:f.originalFilename,status:f.processingStatus||'NOT_PROCESSED'}))}),completedAt:new Date()}}).catch(()=>undefined);
    session.status='FAILED';session.files.forEach(file=>{if(file.processingStatus==='PROCESSING'||file.processingStatus==='QUEUED')file.processingStatus='FAILED';}); await saveSession(session);
    return res.status(500).json({error:`${processingStage} failed: ${detail}`,stage:processingStage,structureCommitted:createdStructure.length>0,createdStructure,noPartialReadingRecordsCommitted:processingStage==='energy readings'});
  }
}

export function discardUploadSession(req:Request,res:Response){return withSessionLock(req,res,discardUploadSessionUnlocked);}
export function updateUploadMapping(req:Request,res:Response){return withSessionLock(req,res,updateUploadMappingUnlocked);}
export function validateUploadSession(req:Request,res:Response){return withSessionLock(req,res,validateUploadSessionUnlocked);}
export function confirmUploadSession(req:Request,res:Response){return withSessionLock(req,res,confirmUploadSessionUnlocked);}
