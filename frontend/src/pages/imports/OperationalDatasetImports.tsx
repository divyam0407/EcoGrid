import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, RefreshCw, UploadCloud } from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { operationalFields, OperationalKind, parseOperationalCsv, suggestOperationalFields } from './operational-import-data';

type FileEntry = { file: File; kind: OperationalKind; headers: string[]; rows: Record<string, string>[]; mapping: Record<string, string>; error?: string };

export const OperationalDatasetImports: React.FC = () => {
  const { user } = useAuth();
  const organization = user?.organization;
  const isIIIT = /\bIIIT\s+Delhi\b/i.test(organization?.name || '');
  const [kind, setKind] = useState<OperationalKind>('ACADEMIC_TIMETABLE');
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [activeSchedules, setActiveSchedules] = useState(0);
  const [activeEvents, setActiveEvents] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [scheduleResponse, calendarResponse, historyResponse] = await Promise.all([
        api.get('/schedules'), api.get('/schedules/calendar'), api.get('/schedules/history'),
      ]);
      setActiveSchedules(scheduleResponse.data.schedules?.length || 0);
      setActiveEvents(calendarResponse.data.events?.length || 0);
      setBatches(historyResponse.data.batches || []);
    } catch (error: any) {
      setMessage(error?.response?.data?.error || 'Existing timetable/calendar status could not be loaded.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh, organization?.id]);

  const addFiles = async (selected: FileList | File[] | null, forcedKind?: OperationalKind, corrections?: Record<string, Record<string, string>>, buildingMappings?: Record<string, string>) => {
    if (!selected) return;
    const targetKind = forcedKind || kind;
    const next: FileEntry[] = [];
    for (const file of Array.from(selected)) {
      if (!/\.csv$/i.test(file.name)) {
        next.push({ file, kind: targetKind, headers: [], rows: [], mapping: {}, error: 'Only CSV is supported by the existing Operational Intelligence import API.' });
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        next.push({ file, kind: targetKind, headers: [], rows: [], mapping: {}, error: 'This Operational Intelligence endpoint accepts files up to 10 MiB.' });
        continue;
      }
      try {
        const parsed = parseOperationalCsv(await file.text());
        next.push({ file, kind: targetKind, ...parsed, mapping: { ...suggestOperationalFields(targetKind, parsed.headers), ...(corrections?.[file.name] || {}), ...(buildingMappings?.[file.name] ? { building_id_override: buildingMappings[file.name] } : {}) } });
      } catch (error: any) {
        next.push({ file, kind: targetKind, headers: [], rows: [], mapping: {}, error: error.message || 'Could not inspect this CSV.' });
      }
    }
    setFiles(current => [...current, ...next]);
    setMessage('Review each proposed mapping. No records are imported until you choose Import reviewed files.');
  };

  useEffect(()=>{const receive=(event:Event)=>{const detail=(event as CustomEvent).detail;const target:OperationalKind|undefined=detail?.category==='ACADEMIC_TIMETABLE'?'ACADEMIC_TIMETABLE':detail?.category==='ACADEMIC_CALENDAR'?'ACADEMIC_CALENDAR':undefined;if(target&&Array.isArray(detail.files)){setKind(target);void addFiles(detail.files as File[],target,detail.mappings,detail.buildingMappings);}};window.addEventListener('ecogrid:dataset-discovery-handoff',receive);return()=>window.removeEventListener('ecogrid:dataset-discovery-handoff',receive);},[kind]);

  const updateMapping = (index: number, field: string, value: string) => {
    setFiles(current => current.map((entry, i) => i === index ? { ...entry, mapping: { ...entry.mapping, [field]: value } } : entry));
  };

  const importReviewed = async () => {
    if (!isIIIT) { setMessage('Select your existing IIIT Delhi organization before importing these campus operations files.'); return; }
    const candidates = files.filter(file => file.kind === kind && !file.error);
    if (!candidates.length) { setMessage('Select and inspect at least one CSV file in this category.'); return; }
    for (const entry of candidates) {
      const required = operationalFields[kind].filter(field => field.required);
      const hasDailyCalendarFields = kind === 'ACADEMIC_CALENDAR' && ['date', 'activity', 'working_day'].every(field => entry.mapping[field]);
      const missing = required.filter(field => !entry.mapping[field.key] && !(hasDailyCalendarFields && ['title', 'event_type', 'start_datetime', 'end_datetime', 'timezone'].includes(field.key)));
      if (kind === 'ACADEMIC_TIMETABLE' && ((!entry.mapping.building_id && !entry.mapping.building && !entry.mapping.building_id_override) || !entry.mapping.room_id && !entry.mapping.room)) {
        setMessage(`${entry.file.name}: map the source building and room. The existing schedule model requires a room location.`); return;
      }
      if (missing.length) { setMessage(`${entry.file.name}: map the required fields before importing.`); return; }
    }
    setBusy(true); setMessage(`Importing ${candidates.length} ${kind === 'ACADEMIC_TIMETABLE' ? 'timetable' : 'calendar'} file(s) independently…`);
    const outcomes: string[] = [];
    const completedFiles = new Set<File>();
    try {
      for (const entry of candidates) {
        const form = new FormData();
        form.set('fieldMapping', JSON.stringify(entry.mapping));
        form.set('file', entry.file, entry.file.name);
        const route = kind === 'ACADEMIC_TIMETABLE' ? '/schedules/timetable/import' : '/schedules/calendar/import';
        const response = await api.post(route, form);
        outcomes.push(`${entry.file.name}: ${response.data.duplicate ? 'already imported (safe duplicate)' : `imported ${response.data.importedCount || 0}, rejected ${response.data.rejectedCount || 0}`}`);
        completedFiles.add(entry.file);
      }
      setFiles(current => current.filter(entry => entry.kind !== kind));
      setMessage(outcomes.join(' · '));
      await refresh();
    } catch (error: any) {
      outcomes.push(error?.response?.data?.error || error.message || 'Import failed.');
      setFiles(current => current.filter(entry => !completedFiles.has(entry.file)));
      setMessage(outcomes.join(' · '));
      await refresh();
    } finally { setBusy(false); }
  };

  const categoryBatches = useMemo(() => batches.filter(batch => batch.dataSource === kind), [batches, kind]);
  const fields = operationalFields[kind];

  return <section id={kind === 'ACADEMIC_TIMETABLE' ? 'dataset-import-timetable' : 'dataset-import-calendar'} className="space-y-4 rounded-2xl border border-indigo-900/70 bg-slate-900/90 p-4 sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3"><div className="rounded-lg bg-indigo-400/10 p-2 text-indigo-300"><CalendarDays className="h-4 w-4" /></div><div><h2 className="text-base font-semibold text-white">Campus operations dataset</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">Timetables and dated academic calendar events are managed independently from energy imports and reuse Operational Intelligence validation, storage, analysis and provenance.</p></div></div>
      <button type="button" onClick={() => void refresh()} disabled={loading || busy} className="inline-flex items-center gap-2 rounded border border-slate-700 px-3 py-2 text-xs text-slate-200 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh status</button>
    </header>
    <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Existing operational records</p><p className="mt-1 text-sm text-slate-200">{loading ? 'Loading…' : `${activeSchedules} active recurring/dated schedules · ${activeEvents} active calendar events`}</p></div><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Campus organization</p><p className="mt-1 text-sm text-slate-200">{organization?.name || 'No organization selected'}</p></div></div>
    {!isIIIT && <p role="alert" className="rounded border border-amber-900 bg-amber-950/30 p-3 text-xs text-amber-200">Switch to the existing IIIT Delhi organization to manage its campus timetable and calendar.</p>}
    <div className="grid gap-3 sm:grid-cols-[minmax(180px,0.6fr)_1fr]">
      <label className="text-xs text-slate-300">Import category<select value={kind} onChange={event => setKind(event.target.value as OperationalKind)} disabled={busy} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2.5"><option value="ACADEMIC_TIMETABLE">Operational timetable</option><option value="ACADEMIC_CALENDAR">Academic calendar</option></select></label>
      <label className="text-xs text-slate-300">Select one or more CSV files<input type="file" accept=".csv,text/csv" multiple onChange={event => { void addFiles(event.target.files); event.target.value = ''; }} disabled={busy || !isIIIT} className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs" /><span className="mt-1 block text-[10px] text-slate-500">Files import independently. Re-uploading identical content in this organization returns its existing batch. Excel workbooks are not accepted by the current API.</span></label>
    </div>
    {files.filter(entry => entry.kind === kind).map((entry, index) => {
      const globalIndex = files.indexOf(entry);
      return <article key={`${entry.file.name}:${entry.file.size}:${globalIndex}`} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
        <div className="flex items-start justify-between gap-3"><div><p className="break-all text-xs font-semibold text-white">{entry.file.name}</p><p className="mt-1 text-[10px] text-slate-500">{entry.file.size.toLocaleString()} bytes · {entry.rows.length.toLocaleString()} rows · headers and sample preview inspected in browser</p></div><button type="button" onClick={() => setFiles(current => current.filter((_, i) => i !== globalIndex))} className="text-xs text-slate-400 hover:text-white">Remove</button></div>
        {entry.error ? <p role="alert" className="mt-2 text-xs text-rose-300">{entry.error}</p> : <>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{fields.map(field => <label key={field.key} className="text-[10px] text-slate-400">{field.label}{field.required ? ' *' : ''}<select value={entry.mapping[field.key] || ''} onChange={event => updateMapping(globalIndex, field.key, event.target.value)} disabled={busy} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"><option value="">{field.required ? 'Choose source column' : 'Not present / unmapped'}</option>{entry.headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}</div>
          <details className="mt-3 text-[10px] text-slate-400"><summary className="cursor-pointer">Preview first five source rows</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-2">{JSON.stringify(entry.rows.slice(0, 5), null, 2)}</pre></details>
        </>}
      </article>;
    })}
    <div className="flex flex-wrap items-center gap-3"><button type="button" onClick={() => void importReviewed()} disabled={busy || loading || !files.some(file => file.kind === kind && !file.error) || !isIIIT} className="inline-flex items-center gap-2 rounded-lg bg-indigo-400 px-4 py-2.5 text-xs font-semibold text-slate-950 disabled:opacity-50"><UploadCloud className="h-4 w-4" />{busy ? 'Importing…' : `Import reviewed ${kind === 'ACADEMIC_TIMETABLE' ? 'timetable' : 'calendar'} files`}</button>{message && <p role="status" className="text-xs text-slate-300">{message}</p>}</div>
    <div className="rounded-xl border border-slate-800"><h3 className="border-b border-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">{kind === 'ACADEMIC_TIMETABLE' ? 'Timetable' : 'Academic calendar'} import history · {categoryBatches.length}</h3>{categoryBatches.length ? <div className="divide-y divide-slate-800">{categoryBatches.map(batch => <div key={batch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"><span className="break-all text-slate-200">{batch.originalFilename}</span><span className="text-slate-400">{batch.status} · {batch.validRecordsCount}/{batch.totalRowsProcessed} accepted · {new Date(batch.importedAt).toLocaleString()}</span></div>)}</div> : <p className="px-3 py-4 text-xs text-slate-500">{loading ? 'Loading import history…' : 'No imports in this category. Existing records, if any, remain available through Operational Intelligence.'}</p>}</div>
    <p className="text-[10px] leading-4 text-slate-500">Expected timetable occupancy remains schedule context, never an occupancy observation. Calendar event classifications are explicit; low activity is not automatically treated as a holiday. I-BLEND daily calendar working-day/activity source rows are retained in import provenance and are not converted into recurring schedules.</p>
  </section>;
};
