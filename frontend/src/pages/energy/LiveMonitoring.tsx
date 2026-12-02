import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, BatteryCharging, CalendarClock, CheckCircle2, CirclePause, CirclePlay, CircleStop, Clock3, Loader2, Radio, RefreshCw, SunMedium, TrendingUp, Zap } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { buildSourceChartRows, formatMonitoringTimestamp, isSyntheticDemoOrganization, loadImportProvenance, loadMeterReadings, loadOrganizationMeters, MonitoringMeter, MonitoringReading, readingSourceKey, sameHourMedian, sourceLabel } from './monitoring-data';

type TelemetryStatus = { enabled: boolean; meters: Array<{ id: string; meterName: string; buildingId: string; building: { name: string } }>; latestCampusTimestamp: string | null; lastIngestedAt: string | null };

const tickIntervalMs = 15_000;
const sourceColors = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb7185'];
const localHour = (timestamp: string, timezone: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp)));

function stableNoise(key: string) {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return (hash >>> 0) / 4294967295;
}

function simulatedKwh(meter: { id: string; meterName: string; building: { name: string } }, timestamp: string, tick: number) {
  const timezone = 'Asia/Kolkata';
  const hour = localHour(timestamp, timezone);
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' }).format(new Date(timestamp)));
  const name = `${meter.building.name} ${meter.meterName}`.toLowerCase();
  const profiles = name.includes('research') ? { base: 66, active: 150 } : name.includes('academic') ? { base: 92, active: 115 } : name.includes('library') ? { base: 48, active: 62 } : name.includes('residence') ? { base: 72, active: 35 } : { base: 20, active: 48 };
  const open = weekday && hour >= 8 && hour < 19;
  const residenceBusy = name.includes('residence') && ((hour >= 6 && hour < 10) || (hour >= 17 && hour < 23));
  const seed = 0.96 + stableNoise(`${meter.id}:${timestamp}`) * 0.08;
  let value = (profiles.base + (open || residenceBusy ? profiles.active : 0)) * seed;
  if (name.includes('research') && tick % 6 === 0) value *= 2.6;
  return Math.round(value * 1000) / 1000;
}

export const LiveMonitoring: React.FC = () => {
  const { user } = useAuth();
  const organization = user?.organization;
  const organizationId = organization?.id || '';
  const timezone = organization?.timezone || 'UTC';
  const isSyntheticDemo = isSyntheticDemoOrganization(organization);
  const [meters, setMeters] = useState<MonitoringMeter[]>([]);
  const [selectedMeterId, setSelectedMeterId] = useState('');
  const [readings, setReadings] = useState<MonitoringReading[]>([]);
  const [readingTotal, setReadingTotal] = useState(0);
  const [readingsTruncated, setReadingsTruncated] = useState(false);
  const [batches, setBatches] = useState<any[]>([]);
  const [sourceFilter, setSourceFilter] = useState('all');
  const [metersLoading, setMetersLoading] = useState(true);
  const [readingsLoading, setReadingsLoading] = useState(false);
  const [metersError, setMetersError] = useState('');
  const [readingsError, setReadingsError] = useState('');
  const [provenanceError, setProvenanceError] = useState('');
  const [simulatorStatus, setSimulatorStatus] = useState<TelemetryStatus | null>(null);
  const [simulatorError, setSimulatorError] = useState('');
  const [simulatorState, setSimulatorState] = useState<'stopped' | 'running' | 'paused'>('stopped');
  const [successfulTicks, setSuccessfulTicks] = useState(0);
  const [lastTickMessage, setLastTickMessage] = useState('No simulated reading has been sent in this session.');
  const [busyAction, setBusyAction] = useState('');
  const [insightMessage, setInsightMessage] = useState('');
  const timerRef = useRef<number | null>(null);
  const baseTimestampRef = useRef<number | null>(null);
  const tickRef = useRef(0);
  const sendingRef = useRef(false);

  useEffect(() => {
    let active = true;
    setMetersLoading(true);
    setMetersError('');
    setMeters([]);
    setReadings([]);
    setSelectedMeterId('');
    setSourceFilter('all');
    if (!organizationId) { setMetersLoading(false); return; }
    loadOrganizationMeters(api).then((items) => {
      if (!active) return;
      setMeters(items);
      setSelectedMeterId((current) => items.some((meter) => meter.id === current) ? current : items[0]?.id || '');
    }).catch((error: any) => {
      if (active) setMetersError(error?.response?.data?.error || 'Organization buildings and meters could not be loaded.');
    }).finally(() => { if (active) setMetersLoading(false); });
    return () => { active = false; };
  }, [organizationId]);

  useEffect(() => {
    let active = true;
    setReadingsError('');
    setReadings([]);
    setReadingTotal(0);
    setReadingsTruncated(false);
    if (!selectedMeterId) { setReadingsLoading(false); return; }
    setReadingsLoading(true);
    loadMeterReadings(api, selectedMeterId).then((result) => {
      if (!active) return;
      setReadings(result.readings);
      setReadingTotal(result.total);
      setReadingsTruncated(result.truncated);
    }).catch((error: any) => {
      if (active) setReadingsError(error?.response?.data?.error || 'Historical readings could not be loaded.');
    }).finally(() => { if (active) setReadingsLoading(false); });
    return () => { active = false; };
  }, [selectedMeterId, organizationId]);

  const selectedMeter = meters.find((meter) => meter.id === selectedMeterId);
  useEffect(() => {
    let active = true;
    setBatches([]);
    setProvenanceError('');
    if (!selectedMeter?.dataSource || ['SYNTHETIC_DEMO', 'UNSPECIFIED'].includes(selectedMeter.dataSource)) return;
    loadImportProvenance(api, selectedMeter.dataSource).then((result) => { if (active) setBatches(result); })
      .catch(() => { if (active) setProvenanceError('Import attribution could not be loaded. Reading source labels remain available.'); });
    return () => { active = false; };
  }, [selectedMeter?.dataSource, organizationId]);

  const refreshSimulatorStatus = useCallback(async () => {
    if (!isSyntheticDemo) { setSimulatorStatus(null); setSimulatorError(''); return; }
    try {
      const params = selectedMeterId ? `?meterId=${encodeURIComponent(selectedMeterId)}` : '';
      const response = await api.get(`/energy/telemetry/status${params}`);
      setSimulatorStatus(response.data as TelemetryStatus);
      setSimulatorError('');
    } catch (error: any) {
      setSimulatorStatus(null);
      setSimulatorError(error?.response?.data?.error || 'The demo simulator is unavailable. Historical records remain accessible.');
    }
  }, [isSyntheticDemo, selectedMeterId]);

  useEffect(() => {
    void refreshSimulatorStatus();
    if (!isSyntheticDemo) return;
    const poll = window.setInterval(() => void refreshSimulatorStatus(), 5_000);
    return () => window.clearInterval(poll);
  }, [refreshSimulatorStatus, isSyntheticDemo]);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);
  useEffect(() => () => stopTimer(), [stopTimer]);
  useEffect(() => {
    if (!isSyntheticDemo) { stopTimer(); setSimulatorState('stopped'); }
  }, [isSyntheticDemo, stopTimer]);

  const sendSimulatedInterval = useCallback(async () => {
    if (!simulatorStatus?.meters.length || baseTimestampRef.current === null || sendingRef.current) return;
    sendingRef.current = true;
    const nextTick = tickRef.current + 1;
    const timestamp = new Date(baseTimestampRef.current + nextTick * 60 * 60 * 1000).toISOString();
    try {
      const readings = simulatorStatus.meters.map((meter) => ({ meterId: meter.id, timestamp, value: simulatedKwh(meter, timestamp, nextTick), unit: 'kWh', measurementType: 'INTERVAL_ENERGY' }));
      const result = await api.post('/energy/telemetry', { readings });
      tickRef.current = nextTick;
      setSuccessfulTicks((count) => count + 1);
      setLastTickMessage(`${result.data.insertedCount} new hourly synthetic intervals accepted; ${result.data.duplicateCount} safe retries ignored.`);
      await refreshSimulatorStatus();
    } catch (error: any) {
      const message = error?.response?.data?.error || 'The simulator could not submit its readings.';
      setLastTickMessage(message);
      setSimulatorError(message);
    } finally { sendingRef.current = false; }
  }, [refreshSimulatorStatus, simulatorStatus]);

  const simulatorMeterAllowed = !!selectedMeterId && simulatorStatus?.meters.some((meter) => meter.id === selectedMeterId) === true;
  const start = () => {
    if (!isSyntheticDemo || !simulatorStatus?.enabled || !simulatorStatus.latestCampusTimestamp || !simulatorMeterAllowed) return;
    if (simulatorState === 'paused') {
      setSimulatorState('running');
      timerRef.current = window.setInterval(() => void sendSimulatedInterval(), tickIntervalMs);
      return;
    }
    baseTimestampRef.current = Math.max(new Date(simulatorStatus.latestCampusTimestamp).getTime(), Math.floor(Date.now() / 3_600_000) * 3_600_000);
    tickRef.current = 0;
    setSuccessfulTicks(0);
    setSimulatorState('running');
    void sendSimulatedInterval();
    timerRef.current = window.setInterval(() => void sendSimulatedInterval(), tickIntervalMs);
  };
  const pause = () => { stopTimer(); setSimulatorState('paused'); };
  const stop = () => { stopTimer(); baseTimestampRef.current = null; tickRef.current = 0; setSimulatorState('stopped'); };

  const availableSources = useMemo(() => [...new Set(readings.map(readingSourceKey))].sort(), [readings]);
  const visibleReadings = useMemo(() => sourceFilter === 'all' ? readings : readings.filter((reading) => readingSourceKey(reading) === sourceFilter), [readings, sourceFilter]);
  const chart = useMemo(() => buildSourceChartRows(visibleReadings, timezone), [visibleReadings, timezone]);
  const latestReading = visibleReadings[visibleReadings.length - 1];
  const latestSource = latestReading ? readingSourceKey(latestReading) : '';
  const matchingHourCount = latestReading ? visibleReadings.filter((reading) => readingSourceKey(reading) === latestSource && reading.intervalMinutes === latestReading.intervalMinutes && new Date(reading.timestamp).getTime() < new Date(latestReading.timestamp).getTime() && localHour(reading.timestamp, timezone) === localHour(latestReading.timestamp, timezone)).length : 0;
  const historicalMedian = sameHourMedian(visibleReadings, latestSource, latestReading, timezone);

  const runAnomalyAnalysis = async () => {
    const labMeter = simulatorStatus?.meters.find((meter) => meter.building.name.toLowerCase().includes('research'));
    if (!labMeter) return setInsightMessage('The research-lab synthetic demo meter is unavailable.');
    setBusyAction('anomaly'); setInsightMessage('Running seasonal anomaly analysis on explicitly selected synthetic demo readings…');
    try {
      const result = await api.post('/anomalies/detect', { method: 'combined', sensitivity: 2.2, buildingId: labMeter.buildingId, dataSource: 'SYNTHETIC_DEMO' });
      const latestTime = simulatorStatus?.latestCampusTimestamp ? new Date(simulatorStatus.latestCampusTimestamp).getTime() : 0;
      const newEvents = (result.data.anomalies || []).filter((item: any) => new Date(item.timestamp).getTime() > latestTime - 6 * 60 * 60 * 1000);
      setInsightMessage(`Analysis evaluated synthetic demo readings and returned ${result.data.anomalies?.length || 0} anomaly candidates; ${newEvents.length} are in the recent simulator window.`);
    } catch (error: any) { setInsightMessage(error?.response?.data?.error || 'Anomaly analysis failed.'); }
    finally { setBusyAction(''); }
  };

  const runForecast = async () => {
    if (!selectedMeterId) return setInsightMessage('Select a synthetic demo meter first.');
    setBusyAction('forecast'); setInsightMessage('Running the active model for the selected synthetic demo meter.');
    try {
      const result = await api.post('/forecast/run', { meterId: selectedMeterId, horizonHours: 24 });
      setInsightMessage(`The ${result.data.dataSource || 'selected-source'} model returned ${result.data.forecasts?.length || 0} hourly forecast intervals.`);
    } catch (error: any) { setInsightMessage(error?.response?.data?.error || 'Forecast inference failed.'); }
    finally { setBusyAction(''); }
  };

  const refreshRecommendations = async () => {
    setBusyAction('recommendations'); setInsightMessage('Refreshing recommendations from this organization’s stored evidence.');
    try {
      const result = await api.post('/recommendations/refresh', { analysisDays: 30, baselineDays: 60, minimumBaselineSamples: 4, minimumOccurrenceDays: 2 });
      setInsightMessage(`${result.data.generated || 0} recommendations were generated or refreshed. Estimates remain unverified.`);
    } catch (error: any) { setInsightMessage(error?.response?.data?.error || 'Recommendation refresh failed.'); }
    finally { setBusyAction(''); }
  };

  const selectedSourceBatches = batches.filter((batch) => batch.dataSource === selectedMeter?.dataSource);
  const sourceHeading = isSyntheticDemo ? 'SIMULATED TELEMETRY · ABC DEMO' : 'RESEARCH / HISTORICAL DATA';

  return <div className="mx-auto max-w-7xl space-y-5 sm:space-y-6">
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">{isSyntheticDemo ? 'Live Campus Monitoring' : 'Campus Historical Monitoring'}</h1>
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-wider ${isSyntheticDemo ? 'border-amber-400/30 bg-amber-400/10 text-amber-200' : 'border-sky-400/30 bg-sky-400/10 text-sky-200'}`}><Radio className="h-3 w-3" />{sourceHeading}</span>
        </div>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">{isSyntheticDemo ? 'Synthetic intervals are generated locally only for the isolated ABC University demo and sent through its authenticated simulator API. No physical smart meters are connected.' : `Historical organization meter readings and research imports. This view does not represent a physical live-meter connection. Times are shown in ${timezone}.`}</p>
      </div>
      {isSyntheticDemo && <div className="flex flex-wrap gap-2">
        <button onClick={start} disabled={!simulatorStatus?.enabled || !simulatorStatus?.latestCampusTimestamp || !simulatorMeterAllowed || simulatorState === 'running'} className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40"><CirclePlay className="h-4 w-4" />{simulatorState === 'paused' ? 'Resume' : 'Start'} simulator</button>
        <button onClick={pause} disabled={simulatorState !== 'running'} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40"><CirclePause className="h-4 w-4" />Pause</button>
        <button onClick={stop} disabled={simulatorState === 'stopped'} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40"><CircleStop className="h-4 w-4" />Stop</button>
      </div>}
    </header>

    {metersError && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-100">{metersError}</div>}
    {isSyntheticDemo && <div className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-300 sm:flex-row sm:items-center sm:justify-between"><span className="inline-flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${simulatorStatus?.enabled ? 'bg-emerald-400' : 'bg-slate-500'}`} />{simulatorStatus?.enabled ? 'ABC demo simulator is available' : 'ABC demo simulator is disabled; historical records remain available'}</span><span className="text-slate-500">Simulator: {simulatorState.toUpperCase()} · synthetic source kept distinct</span></div>}

    <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4"><div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">Organization meter <Zap className="h-4 w-4 text-emerald-400" /></div><select aria-label="Select organization meter" value={selectedMeterId} onChange={(event) => setSelectedMeterId(event.target.value)} className="mt-3 w-full truncate rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" disabled={metersLoading || !meters.length}><option value="">{metersLoading ? 'Loading meters…' : meters.length ? 'Select a meter' : 'No active meters'}</option>{meters.map((meter) => <option key={meter.id} value={meter.id}>{meter.building.name} · {meter.meterName} · {sourceLabel(meter.dataSource || 'UNSPECIFIED')}</option>)}</select><div className="mt-2 text-[10px] text-slate-500">{selectedMeter ? `${selectedMeter.building.name} · ${sourceLabel(selectedMeter.dataSource || 'UNSPECIFIED')}` : metersLoading ? 'Loading organization meters' : 'No active organization meter is available'}</div></div>
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4"><div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">Latest available reading <Clock3 className="h-4 w-4 text-cyan-400" /></div><div className="mt-3 text-2xl font-bold text-white">{latestReading ? Number(latestReading.consumptionKwh).toFixed(3) : '—'} <span className="text-xs font-medium text-slate-400">kWh</span></div><div className="mt-1 truncate text-[10px] text-slate-500">{latestReading ? `${formatMonitoringTimestamp(latestReading.timestamp, timezone)} (${timezone})` : 'No reading available'}</div></div>
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4"><div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">Same local-hour history <TrendingUp className="h-4 w-4 text-indigo-400" /></div><div className="mt-3 text-2xl font-bold text-white">{historicalMedian === null ? '—' : historicalMedian.toFixed(3)} <span className="text-xs font-medium text-slate-400">kWh median</span></div><div className="mt-1 text-[10px] text-slate-500">{historicalMedian === null ? `Insufficient data: need at least 4 same-hour records from ${latestSource ? sourceLabel(latestSource) : 'one source'}; found ${matchingHourCount}.` : `Compared only with ${sourceLabel(latestSource)} readings at the same hour in ${timezone}.`}</div></div>
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4"><div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">Selected meter data <CheckCircle2 className="h-4 w-4 text-emerald-400" /></div><div className="mt-3 text-sm font-semibold text-white">{readingsLoading ? 'Loading…' : `${visibleReadings.length.toLocaleString()} records`}</div><div className="mt-1 text-[10px] text-slate-500">{readingTotal.toLocaleString()} matching organization records · normalized interval kWh</div></div>
    </section>

    <section className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(270px,0.8fr)]">
      <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div><h2 className="text-sm font-semibold text-white">Historical consumption by source</h2><p className="mt-1 text-[10px] text-slate-500">Normalized interval energy in kWh; timestamp display uses {timezone}. A historical record is not a live meter update.</p></div>
          <label className="text-[10px] text-slate-400">Source view <select aria-label="Filter monitoring by source" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} className="ml-2 rounded border border-slate-700 bg-slate-950 p-1.5 text-white"><option value="all">All available sources</option>{availableSources.map((source) => <option value={source} key={source}>{sourceLabel(source)}</option>)}</select></label>
        </div>
        {sourceFilter === 'all' && chart.sources.length > 1 && <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/5 p-2 text-[10px] text-amber-100">Mixed-source view: {chart.sources.map(sourceLabel).join(', ')}. Each source has a separate chart series and is not combined into one line.</div>}
        {readingsTruncated && <div className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/5 p-2 text-[10px] text-amber-100">Showing the most recent {visibleReadings.length.toLocaleString()} of {readingTotal.toLocaleString()} records. <Link className="underline" to="/energy">Open Energy Monitoring</Link> to select a narrower date range.</div>}
        {readingsError && <div role="alert" className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-100">{readingsError}</div>}
        <div className="mt-4 h-64 w-full sm:h-80">{readingsLoading ? <div className="flex h-full items-center justify-center text-xs text-slate-400">Loading selected meter history…</div> : chart.rows.length ? <ResponsiveContainer width="100%" height="100%"><LineChart data={chart.rows} margin={{ top: 8, right: 10, left: -16, bottom: 0 }}><CartesianGrid stroke="#1e293b" strokeDasharray="3 3" /><XAxis dataKey="label" minTickGap={30} tick={{ fill: '#64748b', fontSize: 10 }} /><YAxis unit=" kWh" tick={{ fill: '#64748b', fontSize: 10 }} /><Tooltip contentStyle={{ background: '#020617', border: '1px solid #334155', borderRadius: 10, fontSize: 11 }} labelStyle={{ color: '#cbd5e1' }} />{chart.sources.map((source, index) => <Line key={source} name={sourceLabel(source)} type="monotone" dataKey={chart.keyFor(source)} stroke={sourceColors[index % sourceColors.length]} strokeWidth={2} dot={false} connectNulls={false} />)}</LineChart></ResponsiveContainer> : <div className="flex h-full items-center justify-center text-center text-xs text-slate-500">{metersLoading ? 'Loading organization meters…' : !selectedMeterId ? 'Select an organization meter to view readings.' : readingsError ? 'Readings are unavailable because the request failed.' : 'No historical readings are available for this meter yet.'}</div>}</div>
        {!!chart.sources.length && <div className="mt-3 flex flex-wrap gap-2">{chart.sources.map((source, index) => <span key={source} className="inline-flex items-center gap-1.5 rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: sourceColors[index % sourceColors.length] }} />{sourceLabel(source)}</span>)}</div>}
        {selectedMeter?.dataSource === 'IBLEND_REAL_WORLD' && <div className="mt-3 border-t border-slate-800 pt-3"><h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">I-BLEND source attribution</h3>{selectedSourceBatches.length ? selectedSourceBatches.slice(0, 3).map((batch) => <div key={batch.id} className="mt-2 text-[10px] text-slate-400"><span className="text-slate-200">{batch.originalFilename}</span> · {batch.license || 'License recorded in import provenance'}{batch.sourceUrl && <> · <a className="text-sky-300 underline" href={batch.sourceUrl} target="_blank" rel="noreferrer">Source</a></>}</div>) : <p className="mt-2 text-[10px] text-slate-500">Source: I-BLEND real-world data. {provenanceError || 'Import batch attribution is unavailable.'}</p>}</div>}
      </div>

      <div className="space-y-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:p-5"><div className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-sky-400" /><h2 className="text-sm font-semibold text-white">Reading provenance</h2></div>{latestReading ? <><p className="mt-3 text-xs leading-5 text-slate-300">{sourceLabel(readingSourceKey(latestReading))}</p><p className="mt-1 text-[10px] leading-4 text-slate-400">Measurement source: {latestReading.source || 'Not recorded'} · Quality: {latestReading.qualityStatus || 'Not recorded'}</p><p className="mt-1 text-[10px] leading-4 text-slate-500">{latestReading.intervalMinutes}-minute interval · energy shown as normalized kWh{latestReading.rawUnit ? ` · original unit ${latestReading.rawUnit}` : ''}</p></> : <p className="mt-3 text-xs leading-5 text-slate-400">{readingsLoading ? 'Reading provenance will appear when history loads.' : 'No reading provenance is available because this meter has no readings.'}</p>}{isSyntheticDemo && <p className="mt-3 text-[10px] leading-4 text-amber-200">Simulator-generated readings are labelled and plotted separately from other source records. They are not physical measurements.</p>}</div>
        {isSyntheticDemo ? <div className="rounded-2xl border border-amber-500/20 bg-amber-950/15 p-4 sm:p-5"><div className="flex items-center gap-2"><Radio className="h-4 w-4 text-amber-300" /><h2 className="text-sm font-semibold text-white">ABC synthetic telemetry simulator</h2></div><p className="mt-2 text-[10px] leading-4 text-slate-400">This isolated demo advances one synthetic hour every 15 seconds. It remains disabled unless the guarded local demo backend is explicitly configured.</p>{simulatorError && <p role="status" className="mt-2 text-[10px] leading-4 text-amber-200">{simulatorError}</p>}{!simulatorMeterAllowed && <p className="mt-2 text-[10px] leading-4 text-slate-500">Select an authorized synthetic demo meter to enable simulator controls.</p>}<p className="mt-2 text-[10px] text-slate-500">{successfulTicks} accepted simulator ticks this session · {lastTickMessage}</p><div className="mt-3 grid gap-2"><button disabled={!!busyAction || !simulatorStatus?.enabled || !simulatorMeterAllowed} onClick={runAnomalyAnalysis} className="flex items-center justify-between rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2.5 text-left text-xs font-medium text-slate-200 disabled:opacity-50"><span className="inline-flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-300" />Analyze synthetic demo readings</span>{busyAction === 'anomaly' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}</button><button disabled={!!busyAction || !simulatorStatus?.enabled || !simulatorMeterAllowed} onClick={runForecast} className="flex items-center justify-between rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2.5 text-left text-xs font-medium text-slate-200 disabled:opacity-50"><span className="inline-flex items-center gap-2"><TrendingUp className="h-4 w-4 text-cyan-300" />Run demo meter 24-hour forecast</span>{busyAction === 'forecast' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}</button><button disabled={!!busyAction || !simulatorStatus?.enabled} onClick={refreshRecommendations} className="flex items-center justify-between rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2.5 text-left text-xs font-medium text-slate-200 disabled:opacity-50"><span className="inline-flex items-center gap-2"><RefreshCw className="h-4 w-4 text-emerald-300" />Refresh demo recommendations</span>{busyAction === 'recommendations' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}</button></div>{insightMessage && <p role="status" className="mt-3 text-[10px] leading-4 text-slate-400">{insightMessage}</p>}</div> : <div className="rounded-2xl border border-sky-500/20 bg-sky-950/15 p-4 sm:p-5"><div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-sky-300" /><h2 className="text-sm font-semibold text-white">Historical/research view</h2></div><p className="mt-2 text-xs leading-5 text-slate-300">This page displays stored organization readings only. It does not generate telemetry, claim a physical live connection, or combine research data with synthetic demo records.</p>{selectedMeter?.dataSource === 'IBLEND_REAL_WORLD' && <p className="mt-2 text-[10px] leading-4 text-slate-400">I-BLEND historical readings are shown with their source, import attribution and original measurement metadata where recorded.</p>}</div>}
      </div>
    </section>

    <section className="grid grid-cols-1 gap-3 sm:grid-cols-3"><Link to="/operations" className="rounded-xl border border-slate-800 bg-slate-900 p-4 transition hover:border-sky-500/40"><CalendarClock className="h-4 w-4 text-sky-400" /><div className="mt-2 text-xs font-semibold text-white">Schedules & operations</div><div className="mt-1 text-[10px] text-slate-500">Show timetable evidence and operating context</div></Link><Link to="/solar" className="rounded-xl border border-slate-800 bg-slate-900 p-4 transition hover:border-amber-500/40"><SunMedium className="h-4 w-4 text-amber-300" /><div className="mt-2 text-xs font-semibold text-white">Solar & storage assumptions</div><div className="mt-1 text-[10px] text-slate-500">Illustrative campus solar and battery setup</div></Link><Link to="/digital-twin" className="rounded-xl border border-slate-800 bg-slate-900 p-4 transition hover:border-indigo-500/40"><BatteryCharging className="h-4 w-4 text-indigo-300" /><div className="mt-2 text-xs font-semibold text-white">Run Digital Twin</div><div className="mt-1 text-[10px] text-slate-500">Use the explicitly selected forecast and organization tariff</div></Link></section>
  </div>;
};
