type TariffPeriod = { periodName?: string; startTime: string; endTime: string; dayType?: string; pricePerKwh: number | string; adjustmentType?: string; energyUnit?: string; effectiveFrom?: Date | null; effectiveTo?: Date | null; applicableDaysJson?: unknown; season?: string | null };
type Tariff = { id?: string; tariffName?: string; tariffType?: string; status?: string; currency?: string | null; energyUnit?: string; effectiveFrom: Date | null; effectiveTo?: Date | null; pricePerKwh: number | string | null; periods?: TariffPeriod[]; timezone?: string | null };
type CostReading = { timestamp: Date; consumptionKwh: number; intervalMinutes: number; dataSource?: string; buildingId?: string; meterId?: string };

const inWindow = (time: string, start: string, end: string) => start <= end ? time >= start && time < end : time >= start || time < end;

function rateAt(date: Date, tariffs: Tariff[], timezone: string) {
  const candidates = tariffs.filter(t => t.effectiveFrom !== null && date >= t.effectiveFrom && (!t.effectiveTo || date <= t.effectiveTo)).sort((a, b) => b.effectiveFrom!.getTime() - a.effectiveFrom!.getTime());
  if (candidates.length !== 1) return null;
  const tariff = candidates[0];
  if ((tariff.status && tariff.status !== 'ACTIVE') || tariff.tariffType === 'TIERED' || (tariff.energyUnit || 'KWH') === 'KVAH' || tariff.pricePerKwh === null || tariff.pricePerKwh === undefined) return null;
  if (tariff.periods?.some(p => p.season)) return null; // A named season has no dates/rule semantics in this schema.
  const unitMultiplier = (tariff.energyUnit || 'KWH') === 'MWH' ? 0.001 : 1;
  if (!tariff.periods?.length) return { tariff, rate: Number(tariff.pricePerKwh) * unitMultiplier, periodName: 'BASE' };
  const tz = tariff.timezone || timezone;
  let formatter = formatters.get(tz);
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone: tz, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); formatters.set(tz, formatter); }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
  const weekend = ['saturday', 'sunday'].includes(String(parts.weekday).toLowerCase());
  const time = `${parts.hour}:${parts.minute}`;
  const weekdayCode = ({ monday: 'MON', tuesday: 'TUE', wednesday: 'WED', thursday: 'THU', friday: 'FRI', saturday: 'SAT', sunday: 'SUN' } as Record<string,string>)[String(parts.weekday).toLowerCase()];
  const matching = tariff.periods.filter(period => (!period.effectiveFrom || date >= period.effectiveFrom) && (!period.effectiveTo || date <= period.effectiveTo) && (period.energyUnit || tariff.energyUnit || 'KWH') === (tariff.energyUnit || 'KWH') && (!Array.isArray(period.applicableDaysJson) || !period.applicableDaysJson.length || period.applicableDaysJson.includes(weekdayCode)) && (period.dayType === 'ALL' || (period.dayType === 'WEEKEND' && weekend) || (period.dayType === 'WEEKDAY' && !weekend)) && inWindow(time, period.startTime, period.endTime));
  if (matching.length !== 1) return null;
  const period = matching[0]; const raw = Number(period.pricePerKwh);
  const base = Number(tariff.pricePerKwh);
  const rate = period.adjustmentType === 'PERCENTAGE' ? base * (1 + raw / 100) : raw;
  return { tariff, rate: rate * unitMultiplier, periodName: period.periodName || '' };
}
const formatters = new Map<string, Intl.DateTimeFormat>();
const wallFormatters = new Map<string, Intl.DateTimeFormat>();
function localWallMinute(date: Date, timezone: string) {
  let formatter = wallFormatters.get(timezone);
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); wallFormatters.set(timezone, formatter); }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
  const day = Math.floor(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400000);
  return day * 1440 + Number(parts.hour) * 60 + Number(parts.minute);
}
function hasTariffBoundary(start: Date, durationMinutes: number, tariff: Tariff, timezone: string) {
  const tz = tariff.timezone || timezone; const startWall = localWallMinute(start, tz); const endWall = localWallMinute(new Date(start.getTime() + durationMinutes * 60000), tz);
  if (endWall - startWall !== durationMinutes) return true; // DST/offset transition: leave the interval unpriced.
  const periods = tariff.periods || [];
  const startDay = Math.floor(startWall / 1440); const endDay = Math.floor(endWall / 1440);
  for (let day = startDay; day <= endDay; day++) for (const period of periods) for (const value of [period.startTime, period.endTime]) {
    const minute = value === '24:00' ? 1440 : Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
    const boundary = day * 1440 + minute;
    if (boundary > startWall && boundary < endWall) return true;
  }
  return false;
}

/**
 * Prices an interval only when the start/end resolve to one rate and no
 * configured TOU boundary falls inside it. I-BLEND timestamps are bucket
 * starts; other sources use their timestamp as a representative rate instant.
 */
export function calculateCoveredEnergyCost(readings: CostReading[], tariffs: Tariff[], timezone: string, options: { collectItems?: boolean; onItem?: (reading: CostReading, item: { timestamp: Date; buildingId?: string; meterId?: string; cost: number | null; rate: number | null; currency?: string | null; tariffId?: string; tariffTimezone?: string; periodName?: string }) => void } = {}) {
  let total = 0; let coveredReadings = 0; let unavailableReadings = 0; const items: Array<{ timestamp: Date; buildingId?: string; meterId?: string; cost: number | null; rate: number | null; currency?: string | null; tariffId?: string; tariffTimezone?: string; periodName?: string }> = [];
  const emit = (reading: CostReading, item: typeof items[number]) => { if (options.collectItems !== false) items.push(item); options.onItem?.(reading, item); };
  for (const reading of readings) {
    const minutes = Number(reading.intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) { unavailableReadings++; emit(reading, { timestamp: reading.timestamp, buildingId: reading.buildingId, meterId: reading.meterId, cost: null, rate: null }); continue; }
    const start = reading.timestamp;
    const duration = reading.dataSource === 'IBLEND_REAL_WORLD' ? minutes : 0;
    const selected = rateAt(start, tariffs, timezone);
    const intervalEnd = duration ? new Date(start.getTime() + duration * 60000 - 1) : start;
    const ending = rateAt(intervalEnd, tariffs, timezone);
    const crossesPeriod = Boolean(duration && selected?.tariff.periods?.length && hasTariffBoundary(start, duration, selected.tariff, timezone));
    const valid = Boolean(selected && ending && !crossesPeriod && selected.tariff.id === ending.tariff.id && selected.rate === ending.rate && selected.periodName === ending.periodName);
    if (!valid || !selected || !Number.isFinite(Number(reading.consumptionKwh))) { unavailableReadings++; emit(reading, { timestamp: reading.timestamp, buildingId: reading.buildingId, meterId: reading.meterId, cost: null, rate: null }); continue; }
    const cost = Number(reading.consumptionKwh) * selected.rate; total += cost; coveredReadings++;
    emit(reading, { timestamp: reading.timestamp, buildingId: reading.buildingId, meterId: reading.meterId, cost, rate: selected.rate, currency: selected.tariff.currency, tariffId: selected.tariff.id, tariffTimezone: selected.tariff.timezone || timezone, periodName: selected.periodName });
  }
  return { total, coveredReadings, unavailableReadings, complete: readings.length > 0 && unavailableReadings === 0, items, allocation: 'Energy cost is an estimate from the interval timestamp. For I-BLEND bucket-start intervals, any configured time-of-use boundary or timezone offset transition inside the interval is left unpriced; other sources use the stored timestamp as their representative rate instant.' };
}
