import { Request, Response } from 'express';
import { prisma } from '../../config';

export const WEATHER_DATASET_TYPE = 'WEATHER_OBSERVATIONS';
export const WEATHER_VARIABLES = ['temperature', 'relative_humidity', 'precipitation', 'wind_speed', 'wind_direction', 'solar_radiation'] as const;
export type WeatherVariable = typeof WEATHER_VARIABLES[number];
export type WeatherMeasurementMapping = { variable: WeatherVariable; column: string; rawUnit: string; normalizedUnit: string };

const unitMap: Record<WeatherVariable, Record<string, { normalizedUnit: string; convert: (value: number) => number }>> = {
  temperature: { '°c': { normalizedUnit: '°C', convert: v => v }, c: { normalizedUnit: '°C', convert: v => v }, '°f': { normalizedUnit: '°C', convert: v => (v - 32) * 5 / 9 }, f: { normalizedUnit: '°C', convert: v => (v - 32) * 5 / 9 }, k: { normalizedUnit: '°C', convert: v => v - 273.15 } },
  relative_humidity: { '%': { normalizedUnit: '%', convert: v => v }, percent: { normalizedUnit: '%', convert: v => v }, fraction: { normalizedUnit: '%', convert: v => v * 100 } },
  precipitation: { mm: { normalizedUnit: 'mm', convert: v => v }, cm: { normalizedUnit: 'mm', convert: v => v * 10 }, in: { normalizedUnit: 'mm', convert: v => v * 25.4 } },
  wind_speed: { 'm/s': { normalizedUnit: 'm/s', convert: v => v }, 'km/h': { normalizedUnit: 'm/s', convert: v => v / 3.6 }, mph: { normalizedUnit: 'm/s', convert: v => v * 0.44704 } },
  wind_direction: { deg: { normalizedUnit: 'degree', convert: v => v }, degree: { normalizedUnit: 'degree', convert: v => v } },
  solar_radiation: { 'w/m2': { normalizedUnit: 'W/m²', convert: v => v }, 'w/m²': { normalizedUnit: 'W/m²', convert: v => v }, 'kw/m2': { normalizedUnit: 'W/m²', convert: v => v * 1000 }, 'kw/m²': { normalizedUnit: 'W/m²', convert: v => v * 1000 } },
};

export function normalizeWeatherMeasurement(variable: string, raw: string, rawUnit: string, normalizedUnit?: string) {
  if (!WEATHER_VARIABLES.includes(variable as WeatherVariable)) throw new Error('Choose a supported weather variable.');
  const value = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(value)) throw new Error('Measurement must be a finite numeric value.');
  const rule = unitMap[variable as WeatherVariable][rawUnit.trim().toLowerCase()];
  if (!rule) throw new Error(`Unsupported ${variable.replace(/_/g, ' ')} unit: ${rawUnit || '(empty)'}.`);
  if (normalizedUnit && normalizedUnit !== rule.normalizedUnit) throw new Error('The selected normalized unit does not match the source unit conversion.');
  const normalizedValue = Number(rule.convert(value).toPrecision(12));
  if (!Number.isFinite(normalizedValue)) throw new Error('Normalized measurement is not finite.');
  if (variable === 'relative_humidity' && (normalizedValue < 0 || normalizedValue > 100)) throw new Error('Relative humidity must be between 0 and 100%.');
  if (variable === 'wind_direction' && (normalizedValue < 0 || normalizedValue > 360)) throw new Error('Wind direction must be between 0 and 360 degrees.');
  if (['precipitation', 'wind_speed', 'solar_radiation'].includes(variable) && normalizedValue < 0) throw new Error(`${variable.replace(/_/g, ' ')} cannot be negative.`);
  return { rawValue: value, normalizedValue, rawUnit: rawUnit.trim(), normalizedUnit: rule.normalizedUnit };
}

export async function getWeatherImportSummary(req: Request, res: Response) {
  const organizationId = req.user!.organizationId;
  try {
    const [batches, variables, range] = await Promise.all([
      prisma.dataImportBatch.findMany({ where: { organizationId, dataSource: WEATHER_DATASET_TYPE }, orderBy: { importedAt: 'desc' }, take: 100, include: { files: true, _count: { select: { weatherObservations: true, rejectedRows: true } } } }),
      prisma.weatherObservation.groupBy({ by: ['variable'], where: { organizationId }, _count: { _all: true } }),
      prisma.weatherObservation.aggregate({ where: { organizationId }, _min: { timestamp: true }, _max: { timestamp: true }, _count: { _all: true } }),
    ]);
    return res.json({ totalObservations: range._count._all, minTimestamp: range._min.timestamp, maxTimestamp: range._max.timestamp, variables: variables.map(item => ({ variable: item.variable, count: item._count._all })), batches: batches.map(({ files, ...batch }) => { let mappings:any={};try{mappings=JSON.parse(batch.mappingJson||'{}');}catch{}const stationIds=[...new Set((mappings.files||[]).flatMap((file:any)=>[file.stationId,...(file.weatherMeasurements||[]).map((measurement:any)=>measurement.stationId)]).filter(Boolean))];return {...batch,stationIds,files:files.map(({ storagePath, ...file }) => file)}; }) });
  } catch { return res.status(500).json({ error: 'Could not load organization-scoped weather observations and import history.' }); }
}

export async function getHistoricalWeatherObservations(req: Request, res: Response) {
  const organizationId = req.user!.organizationId;
  const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 1000));
  const from = req.query.from ? new Date(String(req.query.from)) : undefined;
  const to = req.query.to ? new Date(String(req.query.to)) : undefined;
  if ((from && !Number.isFinite(from.getTime())) || (to && !Number.isFinite(to.getTime()))) return res.status(400).json({ error: 'Weather time filters must be valid ISO dates.' });
  try {
    const cursor=typeof req.query.cursor==='string'?req.query.cursor:undefined;
    const observations = await prisma.weatherObservation.findMany({ where: { organizationId, ...(req.query.stationId ? { stationId: String(req.query.stationId).slice(0, 255) } : {}), ...(req.query.variable ? { variable: String(req.query.variable) } : {}), timestamp: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }, orderBy: [{ timestamp: 'asc' }, { variable: 'asc' }, { id: 'asc' }], ...(cursor?{cursor:{id:cursor},skip:1}:{}), take: limit, select: { id: true, stationId: true, variable: true, timestamp: true, sourceLocalTimestamp: true, timezone: true, rawValue: true, rawUnit: true, normalizedValue: true, normalizedUnit: true, qualityStatus: true, sourceRow: true, importFile: { select: { originalFilename: true, sha256: true } } } });
    return res.json({ organizationId, count: observations.length, nextCursor:observations.length===limit?observations[observations.length-1].id:null, observations });
  } catch { return res.status(500).json({ error: 'Could not load historical weather observations for the active organization.' }); }
}
