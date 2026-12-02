export type OperationalKind='timetable'|'calendar';
export type OperationalPreview={file:File;kind:OperationalKind;headers:string[];rows:string[][];mapping:Record<string,string>;status:'REVIEW'|'IMPORTED'|'FAILED';message?:string};
const norm=(s:string)=>s.trim().toLowerCase().replace(/[\s-]+/g,'_');
export function parseCsvPreview(text:string){
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){row.push(cell);cell='';}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(v=>v.trim()))rows.push(row);row=[];cell='';}else cell+=c;}
  row.push(cell);if(row.some(v=>v.trim()))rows.push(row);
  const headers=(rows.shift()||[]).map(h=>h.replace(/^\uFEFF/,'').trim());
  return {headers,rows:rows.map(r=>headers.map((_,i)=>r[i]||''))};
}
export function inspectOperationalCsv(file:File,text:string,kind:OperationalKind):OperationalPreview{
  const parsed=parseCsvPreview(text);const byNorm=new Map(parsed.headers.map(h=>[norm(h),h]));
  const aliases:Record<string,string[]> = kind==='calendar'?{date:['date','start_datetime'],working_day:['working_day'],activity:['activity','title'],event_type:['event_type'],end_datetime:['end_datetime'],timezone:['timezone'],building:['building','building_id']}:{building_id:['building_id'],building:['building'],room_id:['room_id'],room:['room'],department_id:['department_id'],department:['department'],activity_name:['activity_name'],activity_type:['activity_type'],day_of_week:['day_of_week'],date:['date'],start_time:['start_time'],end_time:['end_time'],timezone:['timezone'],recurrence:['recurrence']};
  const mapping=Object.fromEntries(Object.entries(aliases).map(([key,options])=>[key,options.map(norm).map(k=>byNorm.get(k)).find(Boolean)||'']));
  const blend=kind==='calendar'&&Boolean(mapping.date&&mapping.working_day&&mapping.activity);
  return {file,kind,headers:parsed.headers,rows:parsed.rows,mapping,status:'REVIEW',message:!parsed.headers.length?'CSV header row is missing.':kind==='calendar'&&!blend&&(!mapping.title||!mapping.event_type||!mapping.start_datetime||!mapping.end_datetime)?'Map title, event_type, start_datetime, and end_datetime, or map the I-BLEND Date, working_day, and activity fields.':kind==='timetable'&&(!mapping.building_id&&!mapping.building||!mapping.room_id&&!mapping.room||!mapping.activity_name||!mapping.day_of_week||!mapping.start_time||!mapping.end_time)?'Required timetable building, room, activity, weekday, and time columns are missing.':undefined};
}
export function isOperationalReady(entry:OperationalPreview){if(entry.status!=='REVIEW'||!entry.rows.length||entry.message)return false;const m=entry.mapping;return entry.kind==='calendar'?Boolean(m.date&&m.working_day&&m.activity||m.title&&m.event_type&&m.start_datetime&&m.end_datetime):Boolean((m.building_id||m.building)&&(m.room_id||m.room)&&m.activity_name&&m.day_of_week&&m.start_time&&m.end_time);}
export function canonicalOperationalCsv(entry:OperationalPreview){const fields=entry.kind==='calendar'?(entry.mapping.date&&entry.mapping.working_day&&entry.mapping.activity?['date','working_day','activity']:['title','event_type','start_datetime','end_datetime','timezone','all_day','building_id','room_id','department_id']):['building_id','building','room_id','room','department_id','department','activity_name','activity_type','day_of_week','date','start_time','end_time','timezone','recurrence','recurrence_end','expected_occupancy','status'];
 const q=(v:string)=>`"${v.replace(/"/g,'""')}"`;const col=(f:string)=>entry.mapping[f]?entry.headers.indexOf(entry.mapping[f]):-1;
 return [fields.map(q).join(','),...entry.rows.map(row=>fields.map(f=>{const i=col(f);return q(i>=0?(row[i]||''):f==='timezone'?'Asia/Kolkata':'');}).join(','))].join('\n');}

export type CampusDiscoverySummary = { name: string; headers: string[]; samples: Record<string, string>[] };
export type CampusDiscoveryFileEntry = { file: File; summary: CampusDiscoverySummary };
export const CAMPUS_DISCOVERY_SAMPLE_LIMIT = 128 * 1024;
export async function inspectCampusFiles(files: File[]): Promise<{ items: CampusDiscoveryFileEntry[]; errors: string[] }> {
  const items: CampusDiscoveryFileEntry[] = []; const errors: string[] = [];
  for (const file of files) {
    if (!/\.csv$/i.test(file.name)) { errors.push(`${file.name}: unsupported extension; only CSV can be inspected.`); continue; }
    try {
      const preview = parseCsvPreview(await file.slice(0, CAMPUS_DISCOVERY_SAMPLE_LIMIT).text());
      if (!preview.headers.length || preview.headers.length > 200) { errors.push(`${file.name}: empty or oversized header row.`); continue; }
      const summary = { name: file.name, headers: preview.headers, samples: preview.rows.slice(0, 5).map(row => Object.fromEntries(preview.headers.map((header, index) => [header, (row[index] || '').slice(0, 256)]))) };
      items.push({ file, summary });
    } catch { errors.push(`${file.name}: could not parse the bounded CSV sample.`); }
  }
  return { items, errors };
}
export function buildCampusHandoff(category: string, entries: Array<{ file: File; columnMappings: Record<string, string>; buildingId: string; meterId: string; proposal: any }>) {
  const categoryMap: Record<string, string> = { ENERGY_READINGS: 'ENERGY_READINGS', OCCUPANCY: 'OCCUPANCY', ACADEMIC_TIMETABLE: 'ACADEMIC_TIMETABLE', ACADEMIC_CALENDAR: 'ACADEMIC_CALENDAR', WEATHER_CANDIDATE: 'WEATHER' };
  if (!categoryMap[category]) throw new Error('This dataset category does not have an existing importer yet.');
  return { category: categoryMap[category], files: entries.map(entry => entry.file), mappings: Object.fromEntries(entries.map(entry => [entry.file.name, { ...entry.columnMappings }])), buildingMappings: Object.fromEntries(entries.map(entry => [entry.file.name, entry.buildingId || entry.proposal.building.existingId || ''])), meterMappings: Object.fromEntries(entries.map(entry => [entry.file.name, entry.meterId || ''])) };
}
