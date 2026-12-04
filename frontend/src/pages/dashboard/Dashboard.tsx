import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import { formatMoney } from '../../utils/currency';
import {
  Zap,
  Activity,
  DollarSign,
  SunMedium,
  BatteryCharging,
  TrendingUp,
  AlertTriangle,
  Lightbulb,
  Building,
  ArrowUpRight,
  ArrowDownRight,
  Calendar,
  Radio,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from 'recharts';

const sourceLabel = (source: string) => source === 'SYNTHETIC_DEMO'
  ? 'ABC demo'
  : source === 'BDG2_BENCHMARK'
    ? 'BDG2 benchmark'
    : source === 'ASHRAE_GEPIII'
      ? 'ASHRAE GEPIII benchmark'
      : source === 'IBLEND_REAL_WORLD'
        ? 'I-BLEND real-world'
        : source;

export const Dashboard: React.FC = () => {
  const [summary, setSummary] = useState<any>(null);
  const [trends, setTrends] = useState<any[]>([]);
  const [buildingComp, setBuildingComp] = useState<any[]>([]);
  const [dataSources, setDataSources] = useState<string[]>([]);
  const [selectedSource, setSelectedSource] = useState('all');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState('');
  const [billSaving, setBillSaving] = useState(false);
  const [billMessage, setBillMessage] = useState('');
  const [billForm, setBillForm] = useState({ billingPeriodStart: '', billingPeriodEnd: '', actualBillAmount: '', actualEnergy: '', actualEnergyUnit: 'KWH', currency: '', sourceReference: '', notes: '', actualChargesJson: '' });
  const [selectedBuilding, setSelectedBuilding] = useState<string>('all');
  const [timeRange, setTimeRange] = useState<string>('all');
  const analyticsInFlight = useRef(false);

  useEffect(() => {
    fetchDashboardData();
  }, [selectedBuilding, timeRange, selectedSource]);

  useEffect(() => {
    if (selectedSource !== 'all' && selectedSource !== 'SYNTHETIC_DEMO') return;
    const refreshLiveSummary = async () => {
      if (analyticsInFlight.current || document.visibilityState !== 'visible') return;
      analyticsInFlight.current = true;
      const filters = new URLSearchParams({ days: timeRange, dataSource: selectedSource });
      if (selectedBuilding !== 'all') filters.set('buildingId', selectedBuilding);
      try {
        const [summaryResult, trendResult] = await Promise.all([
          api.get(`/energy/summary?${filters.toString()}`),
          api.get(`/energy/trends?interval=daily&${filters.toString()}`),
        ]);
        setSummary(summaryResult.data);
        setTrends(trendResult.data.trends || []);
      } catch { /* Keep the last successfully loaded dashboard values during a brief poll failure. */ }
      finally { analyticsInFlight.current = false; }
    };
    const timer = window.setInterval(() => void refreshLiveSummary(), 60_000);
    return () => window.clearInterval(timer);
  }, [selectedBuilding, selectedSource, timeRange]);

  const fetchDashboardData = async () => {
    if (analyticsInFlight.current) return;
    analyticsInFlight.current = true;
    setLoading(true);
    setError('');
    try {
      const filters = new URLSearchParams();
      if (selectedBuilding !== 'all') filters.set('buildingId', selectedBuilding);
      filters.set('dataSource', selectedSource);
      const filterParam = filters.toString() ? `&${filters.toString()}` : '';
      const [sumRes, trendRes, compRes, sourcesRes] = await Promise.all([
        api.get(`/energy/summary?days=${timeRange}${filterParam}`),
        api.get(`/energy/trends?interval=daily${filterParam}`),
        api.get(`/energy/building-comparison?${selectedSource === 'all' ? '' : `dataSource=${encodeURIComponent(selectedSource)}`}`),
        api.get('/energy/sources'),
      ]);

      setSummary(sumRes.data);
      setTrends(trendRes.data.trends || []);
      setBuildingComp(compRes.data.comparison || []);
      setDataSources(sourcesRes.data.sources || []);
    } catch (err) {
      console.error('Error fetching dashboard telemetry:', err);
      setError('Campus energy data could not be loaded. Check your connection and try again.');
    } finally {
      analyticsInFlight.current = false;
      setLoading(false);
    }
  };

  const saveActualBill = async (event: React.FormEvent) => {
    event.preventDefault(); setBillSaving(true); setBillMessage('');
    try {
      const actualCharges = billForm.actualChargesJson.trim() ? JSON.parse(billForm.actualChargesJson) : undefined;
      await api.post('/energy/billing-reconciliations', { ...billForm, currency: billForm.currency || summary?.currency, actualCharges, actualBillAmount: Number(billForm.actualBillAmount), actualEnergy: billForm.actualEnergy === '' ? null : Number(billForm.actualEnergy), actualEnergyUnit: billForm.actualEnergy === '' ? null : billForm.actualEnergyUnit });
      setBillMessage('Actual bill saved. It will be compared only with a full estimate for the same period and currency.');
      setBillForm({ ...billForm, actualBillAmount: '', actualEnergy: '', sourceReference: '', notes: '', actualChargesJson: '' });
      await fetchDashboardData();
    } catch (err: any) { setBillMessage(err.response?.data?.error || 'Actual bill could not be saved.'); }
    finally { setBillSaving(false); }
  };

  const COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ec4899', '#8b5cf6'];

  return (
    <div className="space-y-7">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-white tracking-tight">Executive Energy Intelligence</h1>
          <p className="text-xs text-slate-400">
            Real-time campus energy telemetry, solar utilization, battery dispatch & operational efficiency
          </p>
        </div>

        {/* Global Dashboard Filters */}
        <div className="grid w-full grid-cols-1 gap-2 sm:w-auto sm:grid-cols-3 sm:gap-3">
          <label className="min-w-0 text-[10px] font-medium uppercase tracking-wide text-slate-500">Data source<select aria-label="Filter by data source" value={selectedSource} onChange={(e) => setSelectedSource(e.target.value)} className="mt-1 w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200">
            <option value="all">All data sources</option>
            {dataSources.map((source) => <option key={source} value={source}>{sourceLabel(source)}</option>)}
          </select></label>
          <label className="min-w-0 text-[10px] font-medium uppercase tracking-wide text-slate-500">Building<select
            aria-label="Filter by building"
            value={selectedBuilding}
            onChange={(e) => setSelectedBuilding(e.target.value)}
            className="mt-1 w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
          >
            <option value="all">All Campus Buildings</option>
            {buildingComp.map((b) => (
              <option key={b.buildingId} value={b.buildingId}>
                {b.buildingName}
              </option>
            ))}
          </select></label>

          <label className="min-w-0 text-[10px] font-medium uppercase tracking-wide text-slate-500">Time period<select
            aria-label="Filter by time period"
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value)}
            className="mt-1 w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
          >
            <option value="7">Last 7 Days</option>
            <option value="30">Last 30 Days</option>
            <option value="60">Last 60 Days</option>
            <option value="all">All Available History</option>
          </select></label>
        </div>
      </div>

      <Link to="/live-monitoring" className="flex flex-col gap-3 rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-4 transition hover:border-emerald-400/50 sm:flex-row sm:items-center sm:justify-between">
        <span className="flex items-start gap-3"><span className="mt-0.5 rounded-lg border border-emerald-400/20 bg-emerald-400/10 p-2"><Radio className="h-4 w-4 text-emerald-300" /></span><span><strong className="block text-xs text-white">Live campus monitoring</strong><span className="mt-1 block text-[10px] text-slate-400">View the labelled synthetic telemetry simulator and submit readings through the ingestion API.</span></span></span><span className="w-fit shrink-0 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-1 text-[9px] font-bold tracking-wide text-amber-200">SIMULATED TELEMETRY</span>
      </Link>

      {error && <div role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">{error}</div>}

      {/* Primary KPI Grid (PRD Module 4) */}
      <div className="grid grid-cols-1 min-[430px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* Card 1: Total Consumption */}
        <div className="bg-slate-900/90 border border-slate-800 p-4 sm:p-5 rounded-2xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wider">Total Consumed</span>
            <Activity className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-xl font-bold text-white">
            {loading ? 'Loading…' : summary?.totalConsumptionKwh?.toLocaleString() ?? '—'} <span className="text-xs font-normal text-slate-400">kWh</span>
          </div>
          <div className="text-[10px] text-emerald-400 mt-1 flex items-center">
            <ArrowDownRight className="w-3 h-3 mr-0.5" />
            <span>Recorded in selected period</span>
          </div>
        </div>

        {/* Card 2: Peak Demand */}
        <div className="bg-slate-900/90 border border-slate-800 p-4 sm:p-5 rounded-2xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wider">Peak Demand</span>
            <Zap className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-xl font-bold text-white">
            {loading ? 'Loading…' : summary?.peakDemandKw?.toLocaleString() ?? '—'} <span className="text-xs font-normal text-slate-400">kW</span>
          </div>
          <div className="text-[10px] text-slate-400 mt-1">Peak across available readings</div>
        </div>

        {/* Card 3: Electricity Expenditure */}
        <div className="bg-slate-900/90 border border-slate-800 p-4 sm:p-5 rounded-2xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wider">Expenditure</span>
            <DollarSign className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-xl font-bold text-white">
            {summary?.totalExpenditure != null ? formatMoney(summary.totalExpenditure, summary.costCurrency || summary.currency) : 'Unavailable'}
          </div>
          <div className="text-[10px] text-slate-400 mt-1">{summary?.costCalculation?.status === 'TARIFF_NOT_CONFIGURED' ? 'Tariff not configured' : summary?.costCalculation?.billEstimateComplete ? 'Estimated bill calculation; not an actual bill' : summary?.costCalculation?.estimatedEnergyCharges != null ? 'Partial estimated bill; review coverage and excluded charges' : 'Unavailable for incomplete or ambiguous tariff coverage'}</div>
        </div>

        {/* Card 4: Solar Generation */}
        <div className="bg-slate-900/90 border border-slate-800 p-4 sm:p-5 rounded-2xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wider">Solar Generated</span>
            <SunMedium className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-xl font-bold text-white">
            {loading ? 'Loading…' : summary?.solarGenerationKwh?.toLocaleString() ?? '—'} <span className="text-xs font-normal text-slate-400">kWh</span>
          </div>
          <div className="text-[10px] text-slate-400 mt-1">Recorded solar readings</div>
        </div>

        {/* Card 5: Potential Savings */}
        <div className="bg-emerald-950/20 border border-emerald-500/25 p-4 sm:p-5 rounded-2xl">
          <div className="flex items-center justify-between text-emerald-400 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wider">Identified Savings</span>
            <Lightbulb className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-xl font-bold text-emerald-400">
            {summary?.potentialSavingsCost != null ? formatMoney(summary.potentialSavingsCost, summary.currency) : 'Unavailable'}
          </div>
          <div className="text-[10px] text-emerald-300/80 mt-1">Priced A7 potential for its observed evidence window; not monthly</div>
        </div>
      </div>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-sm font-semibold text-white">Tariff and electricity cost</h2><p className="mt-1 text-[10px] text-slate-400">{summary?.costCalculation?.allocation || 'Loading cost coverage…'}</p></div><Link to="/settings" className="text-xs text-emerald-300 underline">Configure tariff</Link></div>
        <p className="mt-2 text-xs text-slate-300">{summary?.costCalculation?.status === 'TARIFF_NOT_CONFIGURED' ? 'No active tariff is configured for this organization.' : summary?.costCalculation?.status === 'FEEDER_TOPOLOGY_UNVERIFIED' ? 'Meter estimates are listed separately; combined expenditure is withheld because main and UPS overlap is unverified.' : summary?.costCalculation?.status === 'MIXED_CURRENCY' ? 'Meter estimates use different tariff currencies; combined expenditure is withheld.' : `${summary?.costCalculation?.coveredReadings || 0} readings priced · ${summary?.costCalculation?.unavailableReadings || 0} readings unavailable.`}</p>
        {summary?.averageCostPerKwh != null && <p className="mt-1 text-xs text-slate-300">Average energy charge: {formatMoney(summary.averageCostPerKwh, summary.costCurrency || summary.currency)} / kWh {summary?.costAnalysis?.peakHourExpenditure?.[0] && <span className="text-slate-400">· Highest hourly expenditure at hour {String(summary.costAnalysis.peakHourExpenditure[0].hour).padStart(2, '0')}:00: {formatMoney(summary.costAnalysis.peakHourExpenditure[0].cost, summary.costCurrency || summary.currency)}</span>}</p>}
        {!!summary?.costAnalysis?.byMeter?.length && <div className="mt-3 grid gap-4 lg:grid-cols-2"><div><h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Per-meter estimate</h3><div className="mt-2 space-y-1">{summary.costAnalysis.byMeter.slice(0, 8).map((meter: any) => <div key={meter.meterId} className="flex justify-between gap-3 text-xs"><span className="truncate text-slate-300">{meter.buildingName} · {meter.meterName} <span className="text-slate-500">({meter.meterType})</span></span><span className="shrink-0 text-white">{meter.cost != null ? formatMoney(meter.cost, meter.currency || summary.currency) : 'Unavailable'}</span></div>)}</div></div><div><h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Recent monthly estimates by meter</h3><div className="mt-2 space-y-1">{summary.costAnalysis.monthly.slice(-6).map((month: any) => <div key={`${month.meterId}:${month.month}`} className="flex justify-between gap-3 text-xs"><span className="text-slate-300">{month.month} · {month.buildingName} / {month.meterName}</span><span className="shrink-0 text-white">{month.cost != null ? formatMoney(month.cost, month.currency || summary.currency) : 'Unavailable'}</span></div>)}</div></div></div>}
        {summary?.costCalculation?.excludedComponents?.length > 0 && <p className="mt-3 text-[10px] text-slate-500">Excluded: {summary.costCalculation.excludedComponents.join(', ')}.</p>}
        {!!summary?.costCalculation?.cycleBreakdown?.length && <div className="mt-4 overflow-x-auto"><h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Billing-cycle calculation breakdown</h3><table className="mt-2 w-full min-w-[680px] text-left text-xs"><thead className="text-slate-500"><tr><th className="py-1">Meter / month</th><th>Energy / slab</th><th>Fixed</th><th>Demand</th><th>Other included</th><th>Estimated total</th><th>Status</th></tr></thead><tbody>{summary.costCalculation.cycleBreakdown.slice(-12).map((cycle: any) => <tr key={`${cycle.meterId}:${cycle.month}`} className="border-t border-slate-800"><td className="py-2 text-slate-300">{cycle.meterName} · {cycle.month}</td><td>{cycle.energyCharge != null ? formatMoney(cycle.energyCharge, cycle.currency) : cycle.slabCharge != null ? formatMoney(cycle.slabCharge, cycle.currency) : 'Unpriced'}</td><td>{cycle.fixedCharge != null ? formatMoney(cycle.fixedCharge, cycle.currency) : '—'}</td><td>{cycle.demandCharge != null ? formatMoney(cycle.demandCharge, cycle.currency) : '—'}</td><td>{cycle.additionalComponents?.map((c: any) => `${c.name}: ${c.amount != null ? formatMoney(c.amount, cycle.currency) : 'Unpriced'} (${c.included ? 'included' : c.status === 'EXCLUDED' ? 'excluded' : c.status.toLowerCase()})`).join(', ') || '—'}</td><td>{cycle.status === 'UNPRICED' || cycle.status === 'UNSUPPORTED' ? 'Unavailable' : formatMoney(cycle.estimatedTotal, cycle.currency)}</td><td className={cycle.partialPeriod || cycle.warnings?.length ? 'text-amber-300' : 'text-emerald-300'}>{cycle.partialPeriod ? 'Partial period' : cycle.status}</td></tr>)}</tbody></table>{(summary.costCalculation.unpricedComponents?.length > 0 || summary.costCalculation.excludedComponents?.length > 0) && <ul className="mt-2 space-y-1 text-[10px] text-amber-300">{[...summary.costCalculation.unpricedComponents, ...(summary.costCalculation.excludedComponents || [])].slice(0, 8).map((item: any, i: number) => <li key={`${item.componentId || item.name}:${i}`}>{item.name}: {item.reason}</li>)}</ul>}</div>}
        <div className="mt-4 grid gap-4 border-t border-slate-800 pt-4 lg:grid-cols-2"><div><h3 className="text-xs font-semibold text-white">Actual bill comparison</h3>{summary?.costCalculation?.actualBillComparisons?.length ? <div className="mt-2 space-y-2">{summary.costCalculation.actualBillComparisons.slice(0, 4).map((bill: any) => <div key={bill.id} className="rounded-lg bg-slate-950 p-3 text-xs"><div className="flex justify-between gap-3"><span className="text-slate-300">{new Date(bill.billingPeriodStart).toLocaleDateString()}–{new Date(bill.billingPeriodEnd).toLocaleDateString()}</span><span className="text-white">Actual {formatMoney(bill.actualBillAmount, bill.currency)}</span></div><div className="mt-1 text-slate-400">{bill.status === 'COMPARED' ? `Estimate ${formatMoney(bill.estimatedAmount, bill.currency)} · variance ${formatMoney(bill.variance, bill.currency)} (${bill.variancePercent ?? '—'}%)` : bill.reason}</div>{bill.sourceReference && <div className="mt-1 text-slate-500">Source: {bill.sourceReference}</div>}{bill.actualCharges && <pre className="mt-1 whitespace-pre-wrap text-[10px] text-slate-500">Actual charge breakdown: {JSON.stringify(bill.actualCharges)}</pre>}</div>)}</div> : <p className="mt-2 text-[11px] text-slate-500">No actual bill has been recorded for the selected range.</p>}</div><form onSubmit={saveActualBill} className="space-y-2"><h3 className="text-xs font-semibold text-white">Record an actual bill</h3><p className="text-[10px] text-slate-500">Manual comparison record only. It does not change tariff settings or meter readings.</p><div className="grid gap-2 sm:grid-cols-2"><input required aria-label="Bill period start" type="date" value={billForm.billingPeriodStart} onChange={e => setBillForm({ ...billForm, billingPeriodStart: e.target.value })} className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input required aria-label="Bill period end" type="date" value={billForm.billingPeriodEnd} onChange={e => setBillForm({ ...billForm, billingPeriodEnd: e.target.value })} className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input required aria-label="Actual bill amount" type="number" min="0" step="0.01" value={billForm.actualBillAmount} onChange={e => setBillForm({ ...billForm, actualBillAmount: e.target.value })} placeholder="Actual bill amount" className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input required maxLength={3} aria-label="Bill currency" value={billForm.currency || summary?.currency || ''} onChange={e => setBillForm({ ...billForm, currency: e.target.value.toUpperCase() })} placeholder="Currency code" className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input aria-label="Actual billed energy" type="number" min="0" step="any" value={billForm.actualEnergy} onChange={e => setBillForm({ ...billForm, actualEnergy: e.target.value })} placeholder="Actual energy (optional)" className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><select aria-label="Actual energy unit" value={billForm.actualEnergyUnit} onChange={e => setBillForm({ ...billForm, actualEnergyUnit: e.target.value })} className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"><option>KWH</option><option>KVAH</option><option>MWH</option></select><input aria-label="Bill source reference" value={billForm.sourceReference} onChange={e => setBillForm({ ...billForm, sourceReference: e.target.value })} placeholder="Bill reference / source" className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/><input aria-label="Bill notes" value={billForm.notes} onChange={e => setBillForm({ ...billForm, notes: e.target.value })} placeholder="Notes" className="rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/></div><textarea aria-label="Actual charge breakdown JSON" value={billForm.actualChargesJson} onChange={e => setBillForm({ ...billForm, actualChargesJson: e.target.value })} placeholder="Optional JSON: energyCharges, billingDemandKw or billingDemandKva" className="min-h-16 w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs text-white"/>{billMessage && <p className="text-[11px] text-amber-300">{billMessage}</p>}<button disabled={billSaving} className="rounded bg-emerald-700 px-3 py-2 text-xs text-white disabled:opacity-50">{billSaving ? 'Saving…' : 'Save actual bill'}</button></form></div>
      </section>

      {/* Secondary Quick-Status Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="bg-slate-900 border border-slate-800 p-3.5 rounded-xl flex items-center space-x-3">
          <div className="w-9 h-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center shrink-0">
            <BatteryCharging className="w-5 h-5 text-indigo-400" />
          </div>
          <div className="flex-1">
            <div className="flex justify-between items-center text-xs mb-1">
              <span className="text-slate-300 font-medium">Battery telemetry</span>
              <Link to="/batteries" className="text-indigo-400 underline">View battery records</Link>
            </div>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-3.5 rounded-xl flex items-center space-x-3">
          <div className="w-9 h-9 rounded-lg bg-rose-500/10 border border-rose-500/20 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-rose-400" />
          </div>
          <div className="flex-1">
            <div className="text-xs font-medium text-slate-300">Organization-wide Active Anomalies</div>
            <div className="text-[11px] text-rose-400 font-semibold mt-0.5">
              {summary?.activeAnomaliesCount ?? '—'} Anomalies Require Investigation
            </div>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-3.5 rounded-xl flex items-center space-x-3">
          <div className="w-9 h-9 rounded-lg bg-teal-500/10 border border-teal-500/20 flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5 text-teal-400" />
          </div>
          <div className="flex-1">
            <div className="text-xs font-medium text-slate-300">Next 24-Hour Forecast</div>
            <div className="text-[11px] text-teal-400 font-semibold mt-0.5">
              Forecast results require evaluation on held-out data
            </div>
          </div>
        </div>
      </div>

      {/* Main Charts: Consumption vs Solar Trend (AreaChart) & Building Comparison (BarChart) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Energy Profile Trend */}
        <div className="lg:col-span-2 bg-slate-900/90 border border-slate-800 p-5 sm:p-6 rounded-2xl">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-white">Daily Consumption & Solar Generation Profile</h3>
              <p className="text-[11px] text-slate-400">Total load vs on-site solar renewable offset (kWh)</p>
            </div>
            <div className="flex items-center space-x-3 text-xs">
              <span className="flex items-center space-x-1.5 text-slate-300">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                <span>Consumption</span>
              </span>
              <span className="flex items-center space-x-1.5 text-slate-300">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400"></span>
                <span>Solar Generation</span>
              </span>
            </div>
          </div>

          <div className="h-64 sm:h-72 w-full">
            {loading ? <div className="h-full animate-pulse rounded-lg bg-slate-800/40" aria-label="Loading energy trend" /> : trends.length === 0 ? <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 px-5 text-center"><Activity className="mb-3 h-7 w-7 text-slate-500"/><p className="text-sm font-medium text-slate-300">No measured energy for this selection</p><p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">Import readings for a campus meter to see the energy trend. Forecasts and estimates are not included here.</p><Link to="/imports" className="mt-3 text-xs font-semibold text-emerald-300 hover:text-emerald-200">Open dataset imports <span aria-hidden="true">→</span></Link></div> :
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trends} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorCons" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                  </linearGradient>
                  <linearGradient id="colorSolar" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="timestamp" stroke="#64748b" tick={{ fontSize: 10 }} tickFormatter={(value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }} />
                <YAxis stroke="#64748b" tick={{ fontSize: 10 }} tickFormatter={(value) => Number(value).toLocaleString()} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#111b2b', borderColor: '#334155', borderRadius: '10px', fontSize: '12px' }}
                  formatter={(value: any, name: string) => [`${Number(value).toLocaleString()} kWh`, name]}
                />
                <Area type="monotone" dataKey="consumptionKwh" stroke="#10b981" fillOpacity={1} fill="url(#colorCons)" name="Load (kWh)" />
                <Area type="monotone" dataKey="solarKwh" stroke="#f59e0b" fillOpacity={1} fill="url(#colorSolar)" name="Solar (kWh)" />
              </AreaChart>
            </ResponsiveContainer>
            }
          </div>
        </div>

        {/* Right: Building-Wise Share Pie Chart */}
        <div className="bg-slate-900/90 border border-slate-800 p-5 sm:p-6 rounded-2xl flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-bold text-white mb-1">Building Consumption Distribution</h3>
            <p className="text-[11px] text-slate-400 mb-3">Facility share across campus infrastructure</p>
          </div>

          <div className="h-56 w-full">
            {loading ? <div className="h-full animate-pulse rounded-lg bg-slate-800/40" aria-label="Loading building comparison" /> : buildingComp.length === 0 ? <div className="flex h-full flex-col items-center justify-center text-center"><Building className="mb-2 h-7 w-7 text-slate-500"/><p className="text-xs font-medium text-slate-300">Building comparison unavailable</p><p className="mt-1 max-w-56 text-[11px] leading-4 text-slate-500">There are no measured readings for the selected source yet.</p></div> :
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={buildingComp}
                  dataKey="totalConsumptionKwh"
                  nameKey="buildingName"
                  cx="50%"
                  cy="50%"
                  innerRadius={55}
                  outerRadius={80}
                  paddingAngle={4}
                >
                  {buildingComp.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{ backgroundColor: '#111b2b', borderColor: '#334155', borderRadius: '10px', fontSize: '12px' }}
                  formatter={(value: any) => [`${Number(value).toLocaleString()} kWh`, 'Consumption']}
                />
              </PieChart>
            </ResponsiveContainer>
            }
          </div>

          <div className="space-y-1.5 mt-2">
            {buildingComp.slice(0, 4).map((b, idx) => (
              <div key={b.buildingId} className="flex items-center justify-between text-xs">
                <span className="flex items-center space-x-1.5 text-slate-300 truncate max-w-[150px]">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }}></span>
                  <span className="truncate">{b.buildingName}</span>
                </span>
                <span className="font-mono text-slate-400 font-semibold">{b.totalConsumptionKwh?.toLocaleString()} kWh</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
