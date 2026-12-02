import React, { useCallback, useEffect, useState } from 'react';
import { Building2, CheckCircle2, RefreshCw, UploadCloud, X } from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { parseCsvPreview } from './operational-csv';
import { matchExistingIBlendBuilding, occupancyStageTargets, occupancyValidationMessage } from './occupancy-import-data';

type Building={id:string;name:string;externalId?:string|null};
type Mapping={buildingId:string;timestampColumn:string;valueColumn:string;timezone:string;timestampFormat:string;sourceBuildingCode:string;sourceLicense:string;sourceUrl:string};
type ValidationFile={valid:boolean;rowCount:number;missingCount:number;invalidCount:number;duplicateCount:number;missingColumns:string[];minTimestamp:string|null;maxTimestamp:string|null;preview:Array<{rowNumber:number;timestamp:string;timestampUtc?:string;value:string;valid:boolean;reason?:string}>;issues:Array<{rowNumber:number;rawTimestamp?:string|null;rawValue?:string|null;reason:string}>;sha256:string};
type Entry={key:string;file:File;headers:string[];samples:Record<string,string>[];mapping:Mapping;detection:any;status:string;error?:string;sessionId?:string;fileId?:string;progress:number;validation?:ValidationFile;result?:any};
const LICENSE='CC-BY-4.0 (IIIT Delhi / ACM BuildSys)';
const SOURCE_URL='https://repository.iiitd.edu.in/xmlui/handle/123456789/759';
const CHUNK_BYTES=8*1024*1024;

export const OccupancyDatasetImport:React.FC=()=>{
  const {user}=useAuth();
  const isIIIT=/\bIIIT\s+Delhi\b/i.test(user?.organization?.name||'');
  const [buildings,setBuildings]=useState<Building[]>([]);const [summary,setSummary]=useState<any>({totalRecords:0,buildings:[],batches:[]});
  const [entries,setEntries]=useState<Entry[]>([]);const [busy,setBusy]=useState(false);const [inspecting,setInspecting]=useState(false);const [message,setMessage]=useState('');
  const load=useCallback(async()=>{
    try{const [buildingResponse,summaryResponse]=await Promise.all([api.get('/buildings'),api.get('/imports/occupancy/summary')]);setBuildings(buildingResponse.data.buildings||[]);setSummary(summaryResponse.data);}
    catch(error:any){setMessage(error?.response?.data?.error||'Could not load IIIT Delhi occupancy records and import history.');}
  },[user?.organization?.id]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{
    if(!busy)return;
    const timer=window.setInterval(()=>{
      for(const entry of entries.filter(item=>item.sessionId&&item.fileId&&['STAGING','IMPORTING'].includes(item.status))){
        void api.get(`/imports/sessions/${entry.sessionId}`).then(({data})=>{
          const file=data.files?.find((candidate:any)=>candidate.fileId===entry.fileId);if(!file)return;
          const nextStatus=file.processingStatus==='PROCESSING'?`Importing ${Number(file.processedRows||0).toLocaleString()} rows`:file.processingStatus==='QUEUED'?'Queued for import':file.processingStatus==='FAILED'?'FAILED':entry.status;
          setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:nextStatus,progress:file.uploadedBytes>=file.sizeBytes?100:item.progress}:item));
        }).catch(()=>undefined);
      }
    },1500);
    return()=>window.clearInterval(timer);
  },[busy,entries]);

  const selectFiles=async(list:FileList|File[]|null,corrections?:{mappings?:Record<string,Record<string,string>>;buildingMappings?:Record<string,string>} )=>{
    if(!list)return;
    if(!isIIIT){setMessage('Switch to the existing IIIT Delhi organization before selecting I-BLEND occupancy files.');return;}
    const selected=Array.from(list);if(!selected.length)return;
    setInspecting(true);setMessage('Sampling file headers and proposing building/count mappings…');
    const pending:Entry[]=[];
    const summaries=[] as Array<{clientId:string;name:string;headers:string[];samples:Record<string,string>[]}>
    try{
      for(const file of selected){
        const key=crypto.randomUUID();
        if(!/\.csv$/i.test(file.name)){pending.push({key,file,headers:[],samples:[],mapping:{buildingId:'',timestampColumn:'',valueColumn:'',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceBuildingCode:'',sourceLicense:LICENSE,sourceUrl:SOURCE_URL},detection:{confidence:'REVIEW',warnings:[]},status:'NEEDS_REVIEW',error:'Only CSV occupancy files are supported.',progress:0});continue;}
        try{
          const parsed=parseCsvPreview(await file.slice(0,128*1024).text());
          const samples=parsed.rows.slice(0,5).map(row=>Object.fromEntries(parsed.headers.map((header,index)=>[header,row[index]||''])));
          const mapping={buildingId:'',timestampColumn:'',valueColumn:'',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceBuildingCode:'',sourceLicense:LICENSE,sourceUrl:SOURCE_URL};
          pending.push({key,file,headers:parsed.headers,samples,mapping,detection:{confidence:'REVIEW',warnings:[]},status:'INSPECTING',progress:0});
          summaries.push({clientId:key,name:file.name,headers:parsed.headers,samples});
        }catch(error:any){pending.push({key,file,headers:[],samples:[],mapping:{buildingId:'',timestampColumn:'',valueColumn:'',timezone:'Asia/Kolkata',timestampFormat:'LOCAL_DATETIME',sourceBuildingCode:'',sourceLicense:LICENSE,sourceUrl:SOURCE_URL},detection:{confidence:'REVIEW',warnings:[]},status:'NEEDS_REVIEW',error:error.message||'CSV preview could not be parsed.',progress:0});}
      }
      if(summaries.length){
        const response=await api.post('/imports/profiles/iblend/occupancy/inspect',{files:summaries});
        const results=response.data?.files;if(!Array.isArray(results))throw new Error('Occupancy inspection returned an invalid response.');
        for(const entry of pending){const result=results.find((item:any)=>item.clientId===entry.key);if(!result)continue;
          const building=matchExistingIBlendBuilding(buildings,result.buildingCode,result.buildingName);const detection=result.detection||{};const columnMap=corrections?.mappings?.[entry.file.name]||{};
          entry.detection=result;entry.mapping={...entry.mapping,buildingId:corrections?.buildingMappings?.[entry.file.name]||building?.id||'',timestampColumn:columnMap.timestamp||columnMap.timestampColumn||detection.timestampColumn||'',valueColumn:columnMap.occupancy||columnMap.valueColumn||detection.valueColumn||'',timestampFormat:detection.timestampFormat||'LOCAL_DATETIME',timezone:detection.timezone||'Asia/Kolkata',sourceBuildingCode:result.buildingCode||''};
          entry.status=entry.error?'NEEDS_REVIEW':entry.mapping.buildingId&&result.importable?'MAPPED':'NEEDS_REVIEW';entry.error=result.inspectionError;
        }
      }
      setEntries(current=>[...current,...pending.filter(item=>!current.some(existing=>existing.file.name===item.file.name&&existing.file.size===item.file.size&&existing.file.lastModified===item.file.lastModified))]);
      setMessage(pending.map(item=>item.error?`${item.file.name}: ${item.error}`:item.status==='MAPPED'?`${item.file.name}: proposed ${item.detection.buildingCode} mapping.`:`${item.file.name}: review its building and columns manually.`).join(' '));
    }catch(error:any){
      const detail=error?.response?.data?.error||error.message||'Occupancy inspection failed.';
      setEntries(current=>[...current,...pending.map(item=>({...item,status:'NEEDS_REVIEW',error:detail}))]);setMessage(detail);
    }finally{setInspecting(false);}
  };

  useEffect(()=>{const receive=(event:Event)=>{const detail=(event as CustomEvent).detail;if(detail?.category==='OCCUPANCY'&&Array.isArray(detail.files))void selectFiles(detail.files as File[],detail);};window.addEventListener('ecogrid:dataset-discovery-handoff',receive);return()=>window.removeEventListener('ecogrid:dataset-discovery-handoff',receive);},[isIIIT,buildings]);

  const changeMapping=(key:string,field:keyof Mapping,value:string)=>setEntries(current=>current.map(entry=>entry.key===key?{...entry,mapping:{...entry.mapping,[field]:value},validation:undefined,status:entry.sessionId?'READY_TO_REVALIDATE':'NEEDS_REVIEW',error:undefined}:entry));
  const hash=async(blob:Blob)=>{const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());return Array.from(new Uint8Array(digest)).map(value=>value.toString(16).padStart(2,'0')).join('');};
  const ready=(entry:Entry)=>Boolean(entry.mapping.buildingId&&entry.mapping.timestampColumn&&entry.mapping.valueColumn&&entry.mapping.timezone);

  const stage=async()=>{
    const targets=occupancyStageTargets(entries,ready);
    if(!targets.length){setMessage('Map at least one file to an existing building and select timestamp/count columns.');return;}
    setBusy(true);const errors:string[]=[];
    for(const entry of targets){
      setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:'STAGING',error:undefined}:item));
      try{
        let sessionId=entry.sessionId;let fileId=entry.fileId;
        if(!sessionId){
          const created=await api.post('/imports/sessions',{datasetType:'IBLEND_OCCUPANCY',files:[{name:entry.file.name,sizeBytes:entry.file.size,mapping:entry.mapping}]});
          sessionId=created.data.sessionId;fileId=created.data.files?.[0]?.fileId;
        }else{
          await api.patch(`/imports/sessions/${sessionId}/files/${fileId}/mapping`,entry.mapping);
        }
        if(!sessionId||!fileId)throw new Error('The server did not create a resumable occupancy upload.');
        setEntries(current=>current.map(item=>item.key===entry.key?{...item,sessionId,fileId}:item));
        const state=await api.get(`/imports/sessions/${sessionId}`);const uploaded=Number(state.data.files?.find((file:any)=>file.fileId===fileId)?.uploadedBytes||0);
        let offset=uploaded;
        while(offset<entry.file.size){
          const end=Math.min(offset+CHUNK_BYTES,entry.file.size);const chunk=entry.file.slice(offset,end);const chunkHash=await hash(chunk);
          await api.put(`/imports/sessions/${sessionId}/files/${fileId}/chunks`,chunk,{headers:{'Content-Type':'application/octet-stream','Content-Range':`bytes ${offset}-${end-1}/${entry.file.size}`,'X-Chunk-Sha256':chunkHash},timeout:120000});
          offset=end;const percent=Math.floor(offset/entry.file.size*100);setEntries(current=>current.map(item=>item.key===entry.key?{...item,sessionId,fileId,progress:percent,status:`Uploading ${percent}%`}:item));
        }
        const validated=await api.post(`/imports/sessions/${sessionId}/validate`);const result=validated.data.files?.find((file:any)=>file.fileId===fileId);
        if(!result)throw new Error('The server did not return validation for this file.');
        setEntries(current=>current.map(item=>item.key===entry.key?{...item,sessionId,fileId,progress:100,validation:result,status:result.valid?'VALIDATED':'VALIDATION_FAILED',error:result.valid?undefined:occupancyValidationMessage(result)}:item));
        if(!result.valid)errors.push(`${entry.file.name}: validation needs correction.`);
      }catch(error:any){const detail=error?.response?.data?.error||error.message||'Staging or validation failed.';errors.push(`${entry.file.name}: ${detail}`);setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:'FAILED',error:detail}:item));}
    }
    setBusy(false);setMessage(errors.length?errors.join(' · '):'Validation complete. Review each file and explicitly confirm the files to import.');
  };

  const confirm=async()=>{
    const targets=entries.filter(entry=>entry.status==='VALIDATED'&&entry.sessionId);
    if(!targets.length){setMessage('No validated files are waiting for confirmation.');return;}
    setBusy(true);const outcomes:string[]=[];
    for(const entry of targets){
      setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:'IMPORTING',error:undefined}:item));
      try{
        const response=await api.post(`/imports/sessions/${entry.sessionId}/confirm`,{}, {timeout:3_660_000});const imported=response.data;
        setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:imported.duplicate?'DUPLICATE':'IMPORTED',result:imported,sessionId:undefined,fileId:undefined,error:undefined}:item));
        outcomes.push(`${entry.file.name}: ${imported.duplicate?'already imported':`${imported.summary?.inserted??imported.batch?.validRecordsCount??0} records imported, ${imported.summary?.rejected??imported.batch?.rejectedCount??0} rejected`}`);
        await load();
      }catch(error:any){const detail=error?.response?.data?.error||error.message||'Import failed.';outcomes.push(`${entry.file.name}: ${detail}`);setEntries(current=>current.map(item=>item.key===entry.key?{...item,status:'FAILED',error:detail}:item));}
    }
    setBusy(false);setMessage(outcomes.join(' · '));
  };

  const remove=(key:string)=>setEntries(current=>current.filter(entry=>entry.key!==key));
  const changeTimestampFormat=(key:string,format:string)=>setEntries(current=>current.map(entry=>entry.key===key?{...entry,mapping:{...entry.mapping,timestampFormat:format,timezone:format==='UNIX_SECONDS'||format==='UNIX_MILLISECONDS'?'UTC':'Asia/Kolkata'},validation:undefined,status:entry.sessionId?'READY_TO_REVALIDATE':'NEEDS_REVIEW',error:undefined}:entry));
  const downloadRejections=async(batch:any)=>{try{const response=await api.get(`/imports/${batch.id}/rejections.csv`,{responseType:'blob'});const url=URL.createObjectURL(response.data);const anchor=document.createElement('a');anchor.href=url;anchor.download=`ecogrid-${batch.id}-occupancy-rejections.csv`;anchor.click();URL.revokeObjectURL(url);}catch(error:any){setMessage(error?.response?.data?.error||'Could not download the rejected occupancy-row report.');}};
  const retryable=entries.some(entry=>!['IMPORTED','DUPLICATE','VALIDATED'].includes(entry.status)&&ready(entry));
  const confirmable=entries.some(entry=>entry.status==='VALIDATED');
  return <section id="dataset-import-occupancy" className="space-y-4 rounded-2xl border border-emerald-900/70 bg-slate-900/90 p-4 sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3"><div className="rounded-lg bg-emerald-400/10 p-2 text-emerald-300"><Building2 className="h-4 w-4"/></div><div><h2 className="text-base font-semibold text-white">Building occupancy</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">Import I-BLEND building-level occupancy independently. No energy file is required. Files are streamed in resumable chunks and each file has its own validation, import batch and retry status.</p></div></div>
      <button type="button" onClick={()=>void load()} className="inline-flex items-center gap-2 rounded border border-slate-700 px-3 py-2 text-xs text-slate-200"><RefreshCw className="h-3.5 w-3.5"/>Refresh history</button>
    </header>
    <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Existing I-BLEND building observations</p><p className="mt-1 text-sm text-slate-200">{Number(summary.totalRecords||0).toLocaleString()} building-level records</p>{(summary.buildings||[]).map((item:any)=><p key={item.buildingId||'unmapped'} className="mt-1 text-[11px] text-slate-400">{item.buildingName}: {Number(item.recordCount).toLocaleString()}</p>)}</div><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Current organization</p><p className="mt-1 text-sm text-slate-200">{user?.organization?.name||'No organization selected'}</p><p className="mt-1 text-[11px] text-slate-500">Building-level only · local timestamps use Asia/Kolkata; Unix timestamps are UTC · no interpolation</p></div></div>
    {!isIIIT&&<p role="alert" className="rounded border border-amber-900 bg-amber-950/30 p-3 text-xs text-amber-200">Switch to the existing IIIT Delhi organization to manage I-BLEND occupancy data.</p>}
    <label className="block text-xs text-slate-300">Select multiple occupancy CSV files<input type="file" multiple accept=".csv,text/csv" disabled={!isIIIT||busy||inspecting} onChange={event=>{void selectFiles(event.target.files);event.target.value='';}} className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs"/><span className="mt-1 block text-[10px] text-slate-500">The browser samples headers and up to five rows. Existing campus buildings are reused; unknown or conflicting source labels require your manual selection.</span></label>
    {entries.map(entry=><article key={entry.key} className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="break-all text-xs font-semibold text-white">{entry.file.name}</p><p className="mt-1 text-[10px] text-slate-500">{(entry.file.size/1024**2).toFixed(2)} MiB · {entry.status}{entry.validation?` · ${entry.validation.rowCount} rows inspected`:''}</p></div><button type="button" disabled={busy||entry.status==='IMPORTED'||entry.status==='DUPLICATE'} onClick={()=>remove(entry.key)} aria-label={`Remove ${entry.file.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-800"><X className="h-4 w-4"/></button></div>
      {entry.error&&<p role="alert" className="text-xs text-rose-300">{entry.error}</p>}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-[10px] text-slate-400">Existing IIIT Delhi building<select disabled={busy||['IMPORTED','DUPLICATE'].includes(entry.status)} value={entry.mapping.buildingId} onChange={event=>changeMapping(entry.key,'buildingId',event.target.value)} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs"><option value="">Choose building (manual review)</option>{buildings.map(building=><option key={building.id} value={building.id}>{building.name}{building.externalId?` · ${building.externalId}`:''}</option>)}</select></label>
        <label className="text-[10px] text-slate-400">Timestamp column<select disabled={busy||['IMPORTED','DUPLICATE'].includes(entry.status)} value={entry.mapping.timestampColumn} onChange={event=>changeMapping(entry.key,'timestampColumn',event.target.value)} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs"><option value="">Choose timestamp column</option>{entry.headers.map(header=><option key={header} value={header}>{header}</option>)}</select></label>
        <label className="text-[10px] text-slate-400">Occupancy count column<select disabled={busy||['IMPORTED','DUPLICATE'].includes(entry.status)} value={entry.mapping.valueColumn} onChange={event=>changeMapping(entry.key,'valueColumn',event.target.value)} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs"><option value="">Choose count column</option>{entry.headers.map(header=><option key={header} value={header}>{header}</option>)}</select></label>
        <label className="text-[10px] text-slate-400">Timestamp format<select disabled={busy||['IMPORTED','DUPLICATE'].includes(entry.status)} value={entry.mapping.timestampFormat} onChange={event=>changeTimestampFormat(entry.key,event.target.value)} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs"><option value="LOCAL_DATETIME">Local date/time</option><option value="OFFSET_DATETIME">ISO / UTC offset</option><option value="UNIX_SECONDS">Unix seconds</option><option value="UNIX_MILLISECONDS">Unix milliseconds</option></select></label>
        <label className="text-[10px] text-slate-400">Source timezone<input disabled={busy||['IMPORTED','DUPLICATE'].includes(entry.status)} value={entry.mapping.timezone} onChange={event=>changeMapping(entry.key,'timezone',event.target.value)} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs"/></label>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500"><span>Detected building: {entry.detection.buildingCode||'unresolved'} · {entry.detection.confidence||'REVIEW'}</span><span>Time format: {entry.mapping.timestampFormat}</span><span>License: {entry.mapping.sourceLicense}</span>{entry.detection.warning&&<span className="text-amber-300">{entry.detection.warning}</span>}{(entry.detection.detection?.warnings||[]).map((warning:string,index:number)=><span key={index} className="text-amber-300">{warning}</span>)}</div>
      <details className="text-[10px] text-slate-400"><summary className="cursor-pointer">Preview source rows and server validation</summary><div className="mt-2 overflow-x-auto"><table className="min-w-full text-left"><thead><tr><th className="p-1">Row</th><th className="p-1">Source timestamp</th><th className="p-1">UTC timestamp</th><th className="p-1">Count</th><th className="p-1">Validation</th></tr></thead><tbody>{entry.validation?.preview?.map((row,index)=><tr key={`validated-${index}`}><td className="p-1">{row.rowNumber}</td><td className="p-1">{row.timestamp}</td><td className="p-1">{row.timestampUtc||'—'}</td><td className="p-1">{row.value}</td><td className={`p-1 ${row.valid?'text-emerald-300':'text-rose-300'}`}>{row.valid?'Valid':row.reason||'Rejected'}</td></tr>)||entry.samples.map((row,index)=><tr key={`sample-${index}`}><td className="p-1">{index+2}</td><td className="p-1">{row[entry.mapping.timestampColumn]||'—'}</td><td className="p-1">Awaiting server validation</td><td className="p-1">{row[entry.mapping.valueColumn]||'—'}</td><td className="p-1">Sample only</td></tr>)}</tbody></table></div>{entry.validation&&<><p className="mt-2">{entry.validation.invalidCount} invalid · {entry.validation.missingCount} missing · {entry.validation.duplicateCount} duplicate timestamps · SHA-256 {entry.validation.sha256?.slice(0,20)}…</p>{entry.validation.issues?.length>0&&<ul className="mt-2 list-disc pl-4 text-rose-300">{entry.validation.issues.slice(0,5).map((issue,index)=><li key={index}>Row {issue.rowNumber}: {issue.reason}</li>)}</ul>}</>}</details>
      {entry.result&&<p role="status" className="text-xs text-emerald-300"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5"/>{entry.result.duplicate?'Duplicate retry recognized':`${entry.result.summary?.inserted??entry.result.batch?.validRecordsCount??0} occupancy records imported; ${entry.result.summary?.rejected??entry.result.batch?.rejectedCount??0} rejected.`}</p>}
    </article>)}
    <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={busy||inspecting||!retryable||!isIIIT} onClick={()=>void stage()} className="inline-flex items-center gap-2 rounded-lg border border-sky-800 bg-sky-950/40 px-4 py-2.5 text-xs font-semibold text-sky-100 disabled:opacity-50"><UploadCloud className="h-4 w-4"/>{busy?'Working…':'Upload and validate selected files'}</button><button type="button" disabled={busy||!confirmable||!isIIIT} onClick={()=>void confirm()} className="inline-flex items-center gap-2 rounded-lg bg-emerald-400 px-4 py-2.5 text-xs font-semibold text-slate-950 disabled:opacity-50">Explicitly confirm validated imports</button>{message&&<p role="status" aria-live="polite" className="text-xs text-slate-300">{message}</p>}</div>
    <div className="rounded-xl border border-slate-800"><h3 className="border-b border-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">Occupancy import history · {summary.batches?.length||0} batches</h3>{summary.batches?.length?<div className="divide-y divide-slate-800">{summary.batches.map((batch:any)=><div key={batch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"><span className="break-all text-slate-200">{batch.originalFilename}{batch._count?.occupancyRecords!=null?` · ${batch._count.occupancyRecords} records`:''}</span><span className="text-slate-400">{batch.status} · {batch.validRecordsCount} imported · {batch.rejectedCount} rejected · {new Date(batch.importedAt).toLocaleString()}</span>{batch.rejectedCount>0&&<button type="button" onClick={()=>void downloadRejections(batch)} className="text-emerald-300 underline">Rejected-row report</button>}</div>)}</div>:<p className="px-3 py-4 text-xs text-slate-500">No I-BLEND building-level occupancy imports yet. Historical occupancy can still appear from previous combined energy imports.</p>}</div>
    <p className="text-[10px] leading-4 text-slate-500">Each selected file is imported as an independent batch. Successful files are not retried when another file fails. Original local timestamps and source counts are retained; timestamps are stored as UTC instants. Room-level occupancy is never created, and missing observations are not interpolated.</p>
  </section>;
};
