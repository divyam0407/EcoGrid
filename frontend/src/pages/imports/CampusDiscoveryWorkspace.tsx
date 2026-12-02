import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Network, ScanSearch } from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { buildCampusHandoff, inspectCampusFiles, type CampusDiscoverySummary } from './operational-csv';
import { CAMPUS_BUILDINGS_PATH, CAMPUS_DISCOVERY_INSPECT_PATH, campusApiDiagnostic, loadOrganizationBuildings, requireCampusOrganizationContext } from './campus-discovery-workspace';

type Summary = CampusDiscoverySummary;
type Entry = { file: File; summary: Summary; proposal: any; buildingId: string; meterId: string; columnMappings: Record<string, string> };
type Building = Awaited<ReturnType<typeof loadOrganizationBuildings>>[number];
const CATEGORY_HANDOFF: Record<string, string> = { ENERGY_READINGS: 'ENERGY_READINGS', OCCUPANCY: 'OCCUPANCY', ACADEMIC_TIMETABLE: 'ACADEMIC_TIMETABLE', ACADEMIC_CALENDAR: 'ACADEMIC_CALENDAR', WEATHER_CANDIDATE: 'WEATHER' };

export const CampusDiscoveryWorkspace: React.FC = () => {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [campusStatus, setCampusStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [message, setMessage] = useState('Select a mixed CSV collection. Discovery only inspects files and reads existing organization assets; it does not create or import records.');
  const hierarchy = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    entries.forEach(entry => {
      const id = entry.buildingId || entry.proposal.building.existingId || `proposed:${entry.proposal.building.externalId || entry.proposal.building.name || 'unresolved'}`;
      groups.set(id, [...(groups.get(id) || []), entry]);
    });
    return [...groups.entries()].filter(([id]) => id !== 'proposed:unresolved');
  }, [entries]);

  useEffect(() => {
    const organizationId = user?.organization?.id || '';
    const contextError = requireCampusOrganizationContext({ isLoading: authLoading, isAuthenticated, organizationId });
    if (authLoading) { setCampusStatus('loading'); setMessage(contextError); return; }
    if (contextError) { setBuildings([]); setEntries([]); setCampusStatus('error'); setMessage(contextError); return; }
    let cancelled = false;
    setCampusStatus('loading'); setBuildings([]); setEntries([]); setMessage(`Loading buildings and meters for ${user?.organization?.name || 'the active organization'}…`);
    void loadOrganizationBuildings(api, organizationId).then(existing => {
      if (cancelled) return;
      setBuildings(existing); setCampusStatus('ready');
      const meterCount = existing.reduce((total, building) => total + building.meters.length, 0);
      setMessage(existing.length ? `Loaded ${existing.length} building(s) and ${meterCount} meter(s) for ${user?.organization?.name}.` : `No buildings are registered for ${user?.organization?.name || 'the active organization'} yet. You can still inspect files; discovery will not create records.`);
    }).catch(error => {
      if (cancelled) return;
      setCampusStatus('error'); setMessage(campusApiDiagnostic(error, CAMPUS_BUILDINGS_PATH, String(api.defaults.baseURL || ''), 'GET'));
    });
    return () => { cancelled = true; };
  }, [authLoading, isAuthenticated, user?.organization?.id, reloadKey]);

  const inspect = async (list: FileList | null) => {
    if (!list?.length) return;
    const selected = Array.from(list);
    setBusy(true); setEntries([]); setMessage('Reading bounded CSV previews and reconciling proposals with this organization…');
    try {
      const { items: summaryFiles, errors: fileProblems } = await inspectCampusFiles(selected);
      const summaries = summaryFiles.map(item => item.summary);
      if (!summaries.length) { setMessage(fileProblems.join(' ')); return; }
      if (campusStatus !== 'ready') { setMessage('Campus assets are not loaded yet. Wait for initialization or retry the organization request.'); return; }
      const { data } = await api.post(CAMPUS_DISCOVERY_INSPECT_PATH, { files: summaries });
      if (!Array.isArray(data?.files) || data.files.length !== summaries.length) throw new Error('The discovery API returned an invalid file proposal list.');
      const existing = buildings;
      const proposals: any[] = data.files || [];
      const discovered = summaries.map((summary, index) => {
        const proposal = proposals[index] || { interpretation: { category: 'UNKNOWN', confidence: 'LOW', evidence: [], proposedMappings: {}, warning: 'No proposal was returned.' }, building: { match: 'NONE', candidates: [] }, importReadiness: 'UNSUPPORTED' };
        const buildingId = proposal.building.existingId || '';
        const meterId = proposal.meter?.existingId || '';
        return { file: summaryFiles[index].file, summary, proposal, buildingId, meterId, columnMappings: { ...(proposal.interpretation.proposedMappings || {}) } } as Entry;
      });
      setEntries(discovered);
      setMessage([...fileProblems, data.interpreter?.explanation || 'Deterministic recognition is active; no LLM provider is configured.'].join(' '));
    } catch (error: any) {
      setMessage(campusApiDiagnostic(error, CAMPUS_DISCOVERY_INSPECT_PATH, String(api.defaults.baseURL || ''), 'POST'));
    } finally { setBusy(false); }
  };

  const update = (index: number, patch: Partial<Entry>) => setEntries(current => current.map((entry, i) => i === index ? { ...entry, ...patch, ...(patch.buildingId !== undefined ? { meterId: '' } : {}) } : entry));
  const handoff = (category: string) => {
    const selected = entries.filter(entry => entry.proposal.interpretation.category === category);
    if (!selected.length) return;
    const eventCategory = CATEGORY_HANDOFF[category];
    if (!eventCategory) return;
    window.dispatchEvent(new CustomEvent('ecogrid:dataset-discovery-handoff', { detail: buildCampusHandoff(eventCategory, selected) }));
    const destination: Record<string, string> = { ENERGY_READINGS: 'energy', OCCUPANCY: 'occupancy', ACADEMIC_TIMETABLE: 'timetable', ACADEMIC_CALENDAR: 'calendar', WEATHER_CANDIDATE: 'weather' };
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`dataset-import-${destination[category]}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })));
    setMessage(`${selected.length} file(s) handed to the existing ${category.replace(/_/g, ' ').toLowerCase()} importer for its own mapping, validation and explicit confirmation.`);
  };

  return <section id="dataset-import-discovery" className="space-y-4 rounded-2xl border border-violet-900/70 bg-slate-900/90 p-4 sm:p-6">
    <header className="flex items-start gap-3"><span className="rounded-lg bg-violet-400/10 p-2 text-violet-300"><Network className="h-4 w-4" /></span><div><h2 className="text-base font-semibold text-white">Campus discovery review</h2><p className="mt-1 max-w-4xl text-xs leading-5 text-slate-400">Inspect energy, occupancy, timetable, calendar, weather and transformer candidates together. Reconcile evidence against existing buildings and meters, correct building associations, then hand supported files to their existing importers.</p></div></header>
    <label className="block text-xs text-slate-300">Choose mixed CSV files<input type="file" multiple accept=".csv,text/csv" onChange={event => { void inspect(event.target.files); event.target.value = ''; }} disabled={busy || campusStatus !== 'ready'} className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs" /><span className="mt-1 block text-[10px] text-slate-500">Discovery reads at most 128 KiB per file and sends only headers plus five bounded rows to the organization-scoped API. No raw files leave the browser at this stage.</span></label>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 p-3"><div><p className="text-[10px] uppercase tracking-wide text-slate-500">Campus structure · {user?.organization?.name || 'organization not selected'}</p><p role="status" className={`mt-1 text-xs ${campusStatus === 'error' ? 'text-rose-300' : 'text-slate-300'}`}>{campusStatus === 'loading' ? 'Loading organization buildings and meters…' : campusStatus === 'error' ? message : buildings.length ? `${buildings.length} building(s) · ${buildings.reduce((total, building) => total + building.meters.length, 0)} meter(s)` : 'No buildings or meters found. Empty campus structures are supported.'}</p></div>{campusStatus === 'error' && isAuthenticated && user?.organization?.id && <button type="button" disabled={authLoading} onClick={() => setReloadKey(value => value + 1)} className="rounded border border-slate-700 px-3 py-2 text-[10px] text-slate-200 disabled:opacity-50">Retry campus load</button>}</div>
    {busy && <p role="status" className="text-xs text-violet-200"><ScanSearch className="mr-1 inline h-3.5 w-3.5" />Analyzing collection…</p>}
    {entries.length > 0 && <>
      <div className="grid gap-3 sm:grid-cols-2"><article className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase text-slate-500">Authenticated organization</p><p className="mt-1 text-sm text-slate-200">{user?.organization?.name || 'Unknown organization'}</p></article><article className="rounded-lg border border-slate-800 bg-slate-950 p-3"><p className="text-[10px] uppercase text-slate-500">Proposed collection</p><p className="mt-1 text-sm text-slate-200">{entries.length} supported CSV file(s) · {hierarchy.length} building group(s)</p></article></div>
      <div className="space-y-3">{entries.map((entry, index) => {
        const proposal = entry.proposal; const result = proposal.interpretation; const candidateBuildings = buildings.filter(building => proposal.building.candidates?.some((candidate: any) => candidate.id === building.id));
        const selectedBuilding = buildings.find(building => building.id === entry.buildingId);
        const isReady = proposal.importReadiness === 'READY_FOR_EXISTING_IMPORTER';
        const requiresBuilding = ['ENERGY_READINGS', 'OCCUPANCY', 'OPERATIONAL_TIMETABLE'].includes(result.category);
        return <article key={`${entry.file.name}-${entry.file.size}-${index}`} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="break-all text-xs font-semibold text-white">{entry.file.name}</p><p className="mt-1 text-[10px] text-slate-500">{entry.file.size.toLocaleString()} bytes · {entry.summary.headers.length} detected headers · {entry.summary.samples.length} sampled rows</p></div><span className={`rounded-full border px-2 py-1 text-[10px] ${isReady ? 'border-emerald-900 text-emerald-200' : 'border-amber-900 text-amber-200'}`}>{proposal.importReadiness.replace(/_/g, ' ')}</span></div>
          <p className="mt-2 text-xs text-violet-200">{result.category.replace(/_/g, ' ')} · {result.confidence} confidence · {result.provider === 'llm' ? 'LLM suggestion' : 'deterministic rule'}</p>
          <p className="mt-1 text-[10px] text-slate-400">Headers: {entry.summary.headers.join(', ')}</p>
          {(result.timestampFormat || result.timezone || result.unit || result.measurementType) && <p className="mt-1 text-[10px] text-slate-400">{result.timestampFormat ? `Timestamp ${result.timestampFormat}` : ''}{result.timezone ? ` · timezone ${result.timezone}` : ''}{result.unit ? ` · unit ${result.unit}` : ''}{result.measurementType ? ` · ${result.measurementType.replace(/_/g, ' ').toLowerCase()}` : ''}</p>}
          {result.evidence?.map((item: string, i: number) => <p key={i} className="mt-1 text-[10px] text-slate-400">Evidence: {item}</p>)}
          {result.warning && <p className="mt-2 text-[10px] text-amber-300">{result.warning}</p>}
          {proposal.possibleOverlaps?.length > 0 && <p className="mt-2 text-[10px] text-amber-300">Possible sample overlap on the same source meter with: {proposal.possibleOverlaps.join(', ')}. This is a review warning, not a duplicate determination.</p>}
          {Object.keys(entry.columnMappings).length > 0 && <div className="mt-3 grid gap-2 sm:grid-cols-3">{Object.entries(entry.columnMappings).map(([target, source]) => <label key={target} className="text-[10px] text-slate-400">{target.replace(/_/g, ' ')}<select value={source} onChange={event => update(index, { columnMappings: { ...entry.columnMappings, [target]: event.target.value } })} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"><option value="">Unmapped</option>{entry.summary.headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}</div>}
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {(proposal.building.name || requiresBuilding) && <label className="text-[10px] text-slate-400">Building association: {proposal.building.name || 'not identified'} · {proposal.building.match.replace(/_/g, ' ')}<select value={entry.buildingId} onChange={event => update(index, { buildingId: event.target.value })} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"><option value="">Use proposed match / unresolved</option>{buildings.map(building => <option key={building.id} value={building.id}>{building.name}{building.externalId ? ` · ${building.externalId}` : ''}</option>)}</select></label>}
            {proposal.meter && <label className="text-[10px] text-slate-400">Proposed meter: {proposal.meter.name || proposal.meter.externalId} · {proposal.meter.type || 'type unknown'} · {proposal.meter.match.replace(/_/g, ' ')}<select value={entry.meterId} onChange={event => update(index, { meterId: event.target.value })} disabled={!selectedBuilding} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"><option value="">Keep proposed / new meter</option>{selectedBuilding?.meters?.map(meter => <option key={meter.id} value={meter.id}>{meter.meterName}{meter.externalMeterId ? ` · ${meter.externalMeterId}` : ''}</option>)}</select></label>}
          </div>
          <details className="mt-3 text-[10px] text-slate-400"><summary className="cursor-pointer">Sample preview</summary><pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-2">{JSON.stringify(entry.summary.samples, null, 2)}</pre></details>
          {candidateBuildings.length > 1 && <p className="mt-2 text-[10px] text-amber-300">Ambiguous existing building candidates: {candidateBuildings.map(building => building.name).join(', ')}. Select the correct association.</p>}
        </article>;
      })}</div>
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3"><h3 className="text-xs font-semibold text-slate-200">Proposed campus hierarchy</h3>{hierarchy.map(([id, files]) => { const building = buildings.find(item => item.id === id); const suggested = files[0].proposal.building.name; return <div key={id} className="mt-2 rounded-lg border border-slate-800 p-2"><p className="text-xs font-medium text-white">{building?.name || suggested || 'Unresolved building'} <span className="text-[10px] text-slate-500">{building ? 'existing' : 'proposed only — not created'}</span></p>{files.map((entry, i) => <p key={i} className="mt-1 text-[10px] text-slate-400">↳ {entry.file.name} · {entry.proposal.interpretation.category.replace(/_/g, ' ')}{entry.proposal.meter ? ` · ${entry.proposal.meter.name} (${entry.proposal.meter.type}) · ${entry.proposal.meter.match.replace(/_/g, ' ')}` : ''}</p>)}</div>; })}</div>
      <div className="flex flex-wrap gap-2">{['ENERGY_READINGS', 'OCCUPANCY', 'ACADEMIC_TIMETABLE', 'ACADEMIC_CALENDAR', 'WEATHER_CANDIDATE'].map(category => entries.some(entry => entry.proposal.interpretation.category === category) && <button key={category} type="button" onClick={() => handoff(category)} className="inline-flex items-center gap-1 rounded-lg bg-violet-400 px-3 py-2 text-[10px] font-semibold text-slate-950">Review {category==='WEATHER_CANDIDATE'?'weather':category.replace(/_/g, ' ').toLowerCase()} in importer <ArrowRight className="h-3 w-3" /></button>)}</div>
      <p className="text-[10px] text-slate-500">Weather candidates can be reviewed in the generic weather importer; I-BLEND-specific format recognition is pending. Transformer candidates remain discovery-only. Discovery creates no buildings, meters, schedules, or records. Supported files are handed off to their category-specific importers for final validation and confirmation.</p>
    </>}
    {message && <p role="status" className="text-xs text-slate-300">{message}</p>}
  </section>;
};
