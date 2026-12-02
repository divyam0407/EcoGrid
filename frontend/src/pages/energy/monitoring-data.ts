export type MonitoringMeter = {
  id: string;
  meterName: string;
  buildingId: string;
  unit?: string;
  dataSource?: string;
  status?: string;
  building: { id: string; name: string };
};

export type MonitoringReading = {
  id: string;
  meterId: string;
  timestamp: string;
  consumptionKwh: number;
  powerKw: number | null;
  intervalMinutes: number;
  dataSource: string;
  source: string;
  qualityStatus: string;
  rawUnit?: string | null;
  rawReading?: number | null;
  building: { id: string; name: string };
  meter: { id: string; meterName: string };
};

export type MonitoringApi = {
  get: (path: string, config?: { params?: Record<string, string | number> }) => Promise<{ data: any }>;
};

export const PAGE_SIZE = 1000;
export const MAX_MONITORING_READINGS = 10000;

export function isSyntheticDemoOrganization(organization?: { name?: string; tier?: string; isBenchmark?: boolean } | null): boolean {
  return organization?.name === 'ABC University' && organization.tier === 'DEMO_SANDBOX' && organization.isBenchmark !== true;
}

export function flattenOrganizationMeters(buildings: any[]): MonitoringMeter[] {
  return (buildings || []).flatMap((building) => (building.meters || [])
    .filter((meter: any) => !meter.status || meter.status === 'ACTIVE')
    .map((meter: any) => ({
      id: meter.id,
      meterName: meter.meterName,
      buildingId: building.id,
      unit: meter.unit || 'kWh',
      dataSource: meter.dataSource || 'UNSPECIFIED',
      status: meter.status,
      building: { id: building.id, name: building.name },
    })));
}

export async function loadOrganizationMeters(api: MonitoringApi): Promise<MonitoringMeter[]> {
  const response = await api.get('/buildings');
  return flattenOrganizationMeters(response.data.buildings || []);
}

export async function loadMeterReadings(api: MonitoringApi, meterId: string): Promise<{ readings: MonitoringReading[]; total: number; truncated: boolean }> {
  if (!meterId) return { readings: [], total: 0, truncated: false };
  const first = await api.get('/energy/readings', { params: { meterId, limit: PAGE_SIZE, skip: 0 } });
  const total = Number(first.data.total ?? first.data.count ?? (first.data.readings || []).length);
  const boundedTotal = Math.max(0, Number.isFinite(total) ? total : 0);
  const take = Math.min(boundedTotal, MAX_MONITORING_READINGS);
  const firstSkip = Math.max(0, boundedTotal - take);
  const offsets = Array.from({ length: Math.ceil(take / PAGE_SIZE) }, (_, index) => firstSkip + index * PAGE_SIZE);
  const pageResponses = await Promise.all(offsets.map((skip) => skip === 0
    ? Promise.resolve(first)
    : api.get('/energy/readings', { params: { meterId, limit: PAGE_SIZE, skip } })));
  const readings = pageResponses.flatMap((response) => response.data.readings || [])
    .filter((reading: MonitoringReading) => reading.meterId === meterId)
    .sort((a: MonitoringReading, b: MonitoringReading) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { readings, total: boundedTotal, truncated: boundedTotal > MAX_MONITORING_READINGS };
}

export async function loadImportProvenance(api: MonitoringApi, dataSource: string) {
  if (!dataSource || dataSource === 'SYNTHETIC_DEMO' || dataSource === 'UNSPECIFIED') return [];
  const response = await api.get('/imports', { params: { dataSource, limit: 10 } });
  return response.data.batches || [];
}

export function readingSourceKey(reading: Pick<MonitoringReading, 'dataSource' | 'source'>): string {
  if (reading.source === 'SIMULATED_LIVE_TELEMETRY') return 'SIMULATED_LIVE_TELEMETRY';
  return reading.dataSource || reading.source || 'UNSPECIFIED';
}

export function sourceLabel(source: string): string {
  const labels: Record<string, string> = {
    IBLEND_REAL_WORLD: 'I-BLEND real-world',
    SYNTHETIC_DEMO: 'Synthetic ABC demo records',
    SIMULATED_LIVE_TELEMETRY: 'Simulated telemetry (synthetic)',
    BDG2_BENCHMARK: 'BDG2 benchmark',
    ASHRAE_GEPIII: 'ASHRAE GEPIII benchmark',
  };
  return labels[source] || source.replace(/_/g, ' ');
}

export function formatMonitoringTimestamp(timestamp: string | null | undefined, timezone: string): string {
  if (!timestamp) return 'No reading available';
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return 'Timestamp unavailable';
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone: timezone || 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(date) + ' UTC';
  }
}

export function sameHourMedian(readings: MonitoringReading[], source: string, latest: MonitoringReading | undefined, timezone: string, minimumSamples = 4): number | null {
  if (!latest) return null;
  const latestTime = Date.parse(latest.timestamp);
  const hourOf = (timestamp: string) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone || 'UTC', hour: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp));
  const hour = hourOf(latest.timestamp);
  const values = readings.filter((reading) => readingSourceKey(reading) === source && reading.intervalMinutes === latest.intervalMinutes && Date.parse(reading.timestamp) < latestTime && hourOf(reading.timestamp) === hour)
    .map((reading) => Number(reading.consumptionKwh)).filter(Number.isFinite).sort((a, b) => a - b);
  if (values.length < minimumSamples) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

export function buildSourceChartRows(readings: MonitoringReading[], timezone: string) {
  const rows = new Map<string, Record<string, any>>();
  const sources = [...new Set(readings.map(readingSourceKey))];
  const keyFor = (source: string) => `source_${sources.indexOf(source)}`;
  readings.forEach((reading) => {
    const timestamp = new Date(reading.timestamp).toISOString();
    const row = rows.get(timestamp) || {
      timestamp,
      label: new Intl.DateTimeFormat('en-IN', { timeZone: timezone || 'UTC', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp)),
    };
    row[keyFor(readingSourceKey(reading))] = Number(reading.consumptionKwh);
    rows.set(timestamp, row);
  });
  return { rows: [...rows.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)), sources, keyFor };
}
