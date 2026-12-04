import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, RefreshCw, UploadCloud } from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { appendUniqueOperationalFiles, createOperationalImportForm, isDailyCalendarMapping, operationalFields, operationalUploadMapping, OperationalKind, parseOperationalCsv, pendingOperationalFiles, suggestOperationalFields, validateDailyCalendarGroup } from './operational-import-data';

type FileEntry = { file: File; kind: OperationalKind; headers: string[]; rows: Record<string, string>[]; mapping: Record<string, string>; error?: string; status?: 'READY' | 'IMPORTED' | 'FAILED'; result?: any; importError?: string };

type OperationalDatasetImportsProps = { calendarOnly?: boolean };

export const OperationalDatasetImports: React.FC<OperationalDatasetImportsProps> = ({ calendarOnly = false }) => {
  const { user } = useAuth();
  const organization = user?.organization;
  const isIIIT = /\bIIIT\s+Delhi\b/i.test(organization?.name || '');
  const [kind, setKind] = useState<OperationalKind>(calendarOnly ? 'ACADEMIC_CALENDAR' : 'ACADEMIC_TIMETABLE');
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [activeSchedules, setActiveSchedules] = useState(0);
  const [activeEvents, setActiveEvents] = useState(0);
  const [calendarSummary, setCalendarSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const addMoreInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [scheduleResponse, calendarResponse, historyResponse] = await Promise.all([
        api.get('/schedules'), api.get('/schedules/calendar'), api.get('/schedules/history'),
      ]);
      setActiveSchedules(scheduleResponse.data.schedules?.length || 0);
      setActiveEvents(calendarResponse.data.events?.length || 0);
      setCalendarSummary(calendarResponse.data.dailySummary || null);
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
    setFiles(current => appendUniqueOperationalFiles(current, next));
    setMessage('Files added to this calendar import session. Review combined validation; no records are imported until confirmation.');
  };

  useEffect(()=>{const receive=(event:Event)=>{const detail=(event as CustomEvent).detail;const target:OperationalKind|undefined=detail?.category==='ACADEMIC_TIMETABLE'?'ACADEMIC_TIMETABLE':detail?.category==='ACADEMIC_CALENDAR'?'ACADEMIC_CALENDAR':undefined;if(target&&Array.isArray(detail.files)){setKind(target);void addFiles(detail.files as File[],target,detail.mappings,detail.buildingMappings);}};window.addEventListener('ecogrid:dataset-discovery-handoff',receive);return()=>window.removeEventListener('ecogrid:dataset-discovery-handoff',receive);},[kind]);

  const updateMapping = (index: number, field: string, value: string) => {
    setFiles(current => current.map((entry, i) => i === index ? { ...entry, mapping: { ...entry.mapping, [field]: value } } : entry));
  };

  const importReviewed = async () => {
    if (!isIIIT) { setMessage('Select your existing IIIT Delhi organization before importing these campus operations files.'); return; }
    const candidates = pendingOperationalFiles(files.filter(file => file.kind === kind));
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
    if (kind === 'ACADEMIC_CALENDAR' && dailyCalendarValidation.isDailyCalendar) {
      if (dailyCalendarValidation.invalidRows.length) { setMessage('Fix the missing mappings or invalid daily calendar rows shown in combined validation before importing.'); return; }
      if (dailyCalendarValidation.conflicts.length) { setMessage('Conflicting values for the same calendar date must be reviewed; remove or correct a file before importing.'); return; }
      if (dailyCalendarValidation.rowCountMismatch || dailyCalendarValidation.missingDates.length || dailyCalendarValidation.outOfRangeDates.length) { setMessage('The five-file I-BLEND set must contain exactly 1,614 rows and cover every date from 2013-08-01 through 2017-12-31 with no out-of-range dates.'); return; }
    }
    setBusy(true); setMessage(`Importing ${candidates.length} reviewed ${kind === 'ACADEMIC_TIMETABLE' ? 'timetable' : 'calendar'} file(s) in this session…`);
    const outcomes: string[] = [];
    let imported = 0; let skipped = 0; let rejected = 0;
    for (const entry of candidates) {
      try {
        const form = createOperationalImportForm(entry.file, operationalUploadMapping(kind, entry.mapping));
        const route = kind === 'ACADEMIC_TIMETABLE' ? '/schedules/timetable/import' : '/schedules/calendar/import';
        // The API client removes its JSON default for FormData so the browser adds the multipart boundary.
        const response = await api.post(route, form);
        const rowImported = response.data.duplicate ? 0 : Number(response.data.importedCount || 0);
        const rowSkipped = response.data.duplicate ? Number(response.data.batch?.validRecordsCount || 0) : Number(response.data.skippedDuplicateCount || 0);
        const rowRejected = response.data.duplicate ? 0 : Math.max(0, Number(response.data.rejectedCount || 0) - rowSkipped);
        imported += rowImported; skipped += rowSkipped; rejected += rowRejected;
        setFiles(current => current.map(item => item.file === entry.file ? { ...item, status: 'IMPORTED', result: response.data, importError: undefined } : item));
        outcomes.push(`${entry.file.name}: ${response.data.duplicate ? `already imported (${rowSkipped} prior records)` : `${rowImported} imported, ${rowSkipped} exact duplicates skipped, ${rowRejected} rejected`}`);
      } catch (error: any) {
        const detail = error?.response?.data?.error || error.message || 'Import failed.';
        setFiles(current => current.map(item => item.file === entry.file ? { ...item, status: 'FAILED', importError: detail } : item));
        outcomes.push(`${entry.file.name}: failed — ${detail}`);
      }
    }
    setMessage(`${imported} imported · ${skipped} skipped · ${rejected} rejected. ${outcomes.join(' · ')}`);
    await refresh();
    setBusy(false);
  };

  const categoryBatches = useMemo(() => batches.filter(batch => batch.dataSource === kind), [batches, kind]);
  const dailyCalendarValidation = useMemo(() => validateDailyCalendarGroup(files.filter(file => file.kind === 'ACADEMIC_CALENDAR').map(entry => ({ filename: entry.file.name, rows: entry.rows, mapping: entry.mapping }))), [files]);
  const fields = operationalFields[kind];
  const pendingFiles = pendingOperationalFiles(files.filter(file => file.kind === kind)).length > 0;
  const dailyCalendarBlocked = kind === 'ACADEMIC_CALENDAR' && dailyCalendarValidation.isDailyCalendar && (dailyCalendarValidation.invalidRows.length > 0 || dailyCalendarValidation.conflicts.length > 0 || dailyCalendarValidation.rowCountMismatch || dailyCalendarValidation.missingDates.length > 0 || dailyCalendarValidation.outOfRangeDates.length > 0);

  return <section id={kind === 'ACADEMIC_TIMETABLE' ? 'dataset-import-timetable' : 'dataset-import-calendar'} className="space-y-4 rounded-2xl border border-indigo-900/70 bg-slate-900/90 p-4 sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3"><div className="rounded-lg bg-indigo-400/10 p-2 text-indigo-300"><CalendarDays className="h-4 w-4" /></div><div><h2 className="text-base font-semibold text-white">{calendarOnly ? 'Daily academic calendar dataset' : 'Campus operations dataset'}</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">{calendarOnly ? 'Import date-only I-BLEND calendar records with Date, working_day and activity. Add all five annual files to one review session for combined validation; these remain distinct from individual calendar events.' : 'Timetables and dated academic calendar events are managed independently from energy imports and reuse Operational Intelligence validation, storage, analysis and provenance.'}</p></div></div>
      <button type="button" onClick={() => void refresh()} disabled={loading || busy} className="inline-flex items-center gap-2 rounded border border-slate-700 px-3 py-2 text-xs text-slate-200 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Refresh status</button>
    </header>
    <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Existing operational records</p><p className="mt-1 text-sm text-slate-200">{loading ? 'Loading…' : `${activeSchedules} active recurring/dated schedules · ${activeEvents} active calendar events${calendarSummary?.count ? ` · ${calendarSummary.count} date-only calendar days` : ''}`}</p>{calendarSummary?.count > 0 && <p className="mt-1 text-[10px] text-slate-400">{calendarSummary.earliestDate} to {calendarSummary.latestDate} · {calendarSummary.workingDays} working / {calendarSummary.nonWorkingDays} non-working · Activity H: {calendarSummary.activityH}, L: {calendarSummary.activityL}</p>}</div><div className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">Campus organization</p><p className="mt-1 text-sm text-slate-200">{organization?.name || 'No organization selected'}</p></div></div>
    {!isIIIT && <p role="alert" className="rounded border border-amber-900 bg-amber-950/30 p-3 text-xs text-amber-200">Switch to the existing IIIT Delhi organization to manage its campus timetable and calendar.</p>}
    <div className="grid gap-3 sm:grid-cols-[minmax(180px,0.6fr)_1fr]">
      {!calendarOnly && <label className="text-xs text-slate-300">Import category<select value={kind} onChange={event => setKind(event.target.value as OperationalKind)} disabled={busy} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2.5"><option value="ACADEMIC_TIMETABLE">Operational timetable</option><option value="ACADEMIC_CALENDAR">Academic calendar</option></select></label>}
      <div><label className="text-xs text-slate-300">Select one or more CSV files<input type="file" accept=".csv,text/csv" multiple onChange={event => { void addFiles(event.target.files); event.target.value = ''; }} disabled={busy || !isIIIT} className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs" /></label><div className="mt-2 flex items-center gap-2"><button type="button" onClick={() => addMoreInput.current?.click()} disabled={busy || !isIIIT} className="rounded border border-indigo-700 px-3 py-1.5 text-xs text-indigo-200 disabled:opacity-50">Add more files</button><span className="text-[10px] text-slate-500">Adds to the same review session. Original filenames are retained.</span><input ref={addMoreInput} type="file" accept=".csv,text/csv" multiple onChange={event => { void addFiles(event.target.files); event.target.value = ''; }} disabled={busy || !isIIIT} className="hidden" /></div><span className="mt-1 block text-[10px] text-slate-500">Files import independently through the same IIIT Delhi organization. Re-uploading identical content is safely recognized by the existing endpoint.</span></div>
    </div>
    {kind === 'ACADEMIC_CALENDAR' && dailyCalendarValidation.isDailyCalendar && <div className={`rounded-lg border p-3 text-xs ${dailyCalendarBlocked ? 'border-amber-800 bg-amber-950/30 text-amber-200' : 'border-emerald-900 bg-emerald-950/20 text-emerald-200'}`} role={dailyCalendarBlocked ? 'alert' : 'status'}><b>Combined I-BLEND calendar validation</b><p className="mt-1">{dailyCalendarValidation.fileCount} calendar files · {dailyCalendarValidation.rows.toLocaleString()} source rows · {dailyCalendarValidation.validRows.toLocaleString()} valid · {dailyCalendarValidation.uniqueDates.toLocaleString()} unique dates · {dailyCalendarValidation.exactDuplicates.length} exact duplicates to skip · {dailyCalendarValidation.conflicts.length} conflicting dates · {dailyCalendarValidation.invalidRows.length} invalid rows</p>{dailyCalendarValidation.completeSourceSet && <p className="mt-1">Expected 1,614 rows / daily dates from 2013-08-01 to 2017-12-31 · {dailyCalendarValidation.rowCountMismatch ? 'row count mismatch · ' : ''}{dailyCalendarValidation.missingDates.length} dates missing · {dailyCalendarValidation.outOfRangeDates.length} dates out of range.</p>}{dailyCalendarValidation.conflicts.slice(0, 10).map(conflict => <p key={conflict.date} className="mt-1">Conflict {conflict.date}: {conflict.files.map((name, index) => `${name} row ${conflict.sourceRows[index]}`).join(' vs ')}</p>)}{dailyCalendarValidation.exactDuplicates.slice(0, 5).map(item => <p key={`${item.filename}:${item.rowNumber}`} className="mt-1">Duplicate {item.date}: {item.filename} row {item.rowNumber} · skipped safely</p>)}{dailyCalendarValidation.invalidRows.slice(0, 10).map(item => <p key={`${item.filename}:${item.rowNumber}:${item.reason}`} className="mt-1">{item.filename} row {item.rowNumber}: {item.reason}</p>)}</div>}
    {files.filter(entry => entry.kind === kind).map((entry, index) => {
      const globalIndex = files.indexOf(entry);
      return <article key={`${entry.file.name}:${entry.file.size}:${globalIndex}`} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
        <div className="flex items-start justify-between gap-3"><div><p className="break-all text-xs font-semibold text-white">{entry.file.name}</p><p className="mt-1 text-[10px] text-slate-500">{entry.file.size.toLocaleString()} bytes · {entry.rows.length.toLocaleString()} rows · {entry.status || 'READY'}</p></div><button type="button" onClick={() => setFiles(current => current.filter((_, i) => i !== globalIndex))} className="text-xs text-slate-400 hover:text-white">Remove</button></div>
        {entry.error ? <p role="alert" className="mt-2 text-xs text-rose-300">{entry.error}</p> : <>
          {entry.importError && <p role="alert" className="mt-2 text-xs text-rose-300">Import failed: {entry.importError} · Retry will send only this file and other files not yet imported.</p>}
          {entry.result && <p role="status" className="mt-2 text-xs text-emerald-300">{entry.result.duplicate ? 'Existing import recognized.' : `${entry.result.importedCount || 0} imported · ${entry.result.skippedDuplicateCount || 0} exact duplicates skipped · ${Math.max(0, Number(entry.result.rejectedCount || 0) - Number(entry.result.skippedDuplicateCount || 0))} rejected.`}</p>}
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{(kind === 'ACADEMIC_CALENDAR' && isDailyCalendarMapping(entry.mapping) ? fields.filter(field => ['date', 'working_day', 'activity'].includes(field.key)) : fields).map(field => <label key={field.key} className="text-[10px] text-slate-400">{field.label}{field.required ? ' *' : ''}<select value={entry.mapping[field.key] || ''} onChange={event => updateMapping(globalIndex, field.key, event.target.value)} disabled={busy || entry.status === 'IMPORTED'} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"><option value="">{field.required ? 'Choose source column' : 'Not present / unmapped'}</option>{entry.headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}</div>
          <details className="mt-3 text-[10px] text-slate-400"><summary className="cursor-pointer">Preview first five source rows</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-2">{JSON.stringify(entry.rows.slice(0, 5), null, 2)}</pre></details>
        </>}
      </article>;
    })}
    <div className="flex flex-wrap items-center gap-3"><button type="button" onClick={() => void importReviewed()} disabled={busy || loading || !pendingFiles || dailyCalendarBlocked || !isIIIT} className="inline-flex items-center gap-2 rounded-lg bg-indigo-400 px-4 py-2.5 text-xs font-semibold text-slate-950 disabled:opacity-50"><UploadCloud className="h-4 w-4" />{busy ? 'Importing…' : `Import reviewed ${kind === 'ACADEMIC_TIMETABLE' ? 'timetable' : 'calendar'} files`}</button>{message && <p role="status" className="text-xs text-slate-300">{message}</p>}</div>
    <div className="rounded-xl border border-slate-800"><h3 className="border-b border-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">{kind === 'ACADEMIC_TIMETABLE' ? 'Timetable' : 'Academic calendar'} import history · {categoryBatches.length}</h3>{categoryBatches.length ? <div className="divide-y divide-slate-800">{categoryBatches.map(batch => <div key={batch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"><span className="break-all text-slate-200">{batch.originalFilename}</span><span className="text-slate-400">{batch.status} · {batch.validRecordsCount}/{batch.totalRowsProcessed} accepted · {new Date(batch.importedAt).toLocaleString()}</span></div>)}</div> : <p className="px-3 py-4 text-xs text-slate-500">{loading ? 'Loading import history…' : 'No imports in this category. Existing records, if any, remain available through Operational Intelligence.'}</p>}</div>
    <p className="text-[10px] leading-4 text-slate-500">Expected timetable occupancy remains schedule context, never an occupancy observation. Calendar event classifications are explicit; Activity H/L and working-day values are preserved without interpreting low activity as a holiday. I-BLEND daily dates are stored as date-only calendar records, not recurring schedules.</p>
  </section>;
};
