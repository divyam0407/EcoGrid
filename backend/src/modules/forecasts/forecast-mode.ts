export type ForecastMode = 'LIVE' | 'HISTORICAL_DEMO';
export const USABLE_FORECAST_QUALITY = ['VALIDATED', 'MEASURED', 'CALCULATED_INTERVAL'];
const HOUR_MS = 60 * 60 * 1000;

export function parseForecastMode(value: unknown): ForecastMode | null {
  if (value === undefined || value === null || value === '') return 'LIVE';
  return value === 'LIVE' || value === 'HISTORICAL_DEMO' ? value : null;
}

export function nextForecastHour(mode: ForecastMode, latestTimestamp: Date, now = new Date()) {
  const afterLatest = Math.ceil((latestTimestamp.getTime() + 1) / HOUR_MS) * HOUR_MS;
  if (mode === 'HISTORICAL_DEMO') return new Date(afterLatest);
  const nextCurrentHour = Math.ceil(now.getTime() / HOUR_MS) * HOUR_MS;
  return new Date(Math.max(nextCurrentHour, afterLatest));
}

export function historicalReadingsWhere(organizationId: string, meterId: string, buildingId: string, dataSource: string, anchor: Date) {
  return { organizationId, meterId, buildingId, dataSource, qualityStatus: { in: USABLE_FORECAST_QUALITY }, timestamp: { lte: anchor } };
}

export function validateForecastSeries(forecasts: any, start: Date, horizonHours: number) {
  if (!Array.isArray(forecasts) || forecasts.length !== horizonHours) throw new Error(`Forecast service returned ${Array.isArray(forecasts) ? forecasts.length : 0} intervals; expected ${horizonHours}.`);
  for (let index = 0; index < forecasts.length; index++) {
    const item = forecasts[index]; const timestamp = new Date(item?.timestamp); const value = Number(item?.predicted_consumption_kwh);
    if (!Number.isFinite(timestamp.getTime()) || timestamp.getTime() !== start.getTime() + index * HOUR_MS || !Number.isFinite(value) || value < 0) {
      throw new Error(`Forecast service returned an invalid hourly prediction at interval ${index + 1}.`);
    }
  }
  return forecasts;
}
