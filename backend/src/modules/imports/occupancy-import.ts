import { Request, Response } from 'express';
import { prisma } from '../../config';
import { IBLEND_PROFILE } from './dataset-profiles';

export const OCCUPANCY_DATASET_TYPE = 'IBLEND_OCCUPANCY';
export const OCCUPANCY_SOURCE_LICENSE = IBLEND_PROFILE.sourceLicense;
export const OCCUPANCY_SOURCE_URL = IBLEND_PROFILE.sourceUrl;

export function parseOccupancyCount(raw: string): number {
  const value=raw.trim();
  // I-BLEND CSV exports numeric counts as decimal strings (for example 1.0).
  // Only zero-only fractional parts represent whole occupancy counts.
  if(!/^\d+(?:\.0+)?$/.test(value))throw new Error('Occupancy count must be a finite non-negative whole number within the supported range.');
  const count=Number(value);
  if(!Number.isSafeInteger(count)||count>2147483647)throw new Error('Occupancy count must be a finite non-negative whole number within the supported range.');
  return count;
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const aliases: Record<string, string[]> = {
  ACB: ['academic building', 'academic block', 'acb'],
  BH: ["boys dormitory building", 'boys dormitory', 'boys hostel', 'boy hostel', 'bh'],
  DB: ['dining building', 'dining block', 'mess building', 'mess block', 'db'],
  GH: ["girls dormitory building", 'girls dormitory', 'girls hostel', 'girl hostel', 'gh'],
  LB: ['library building', 'library block', 'lb'],
  LCB: ['lecture building', 'lecture block', 'lcb'],
  SRB: ['facilities building', 'facilities block', 'srb'],
};

export function identifyIBlendOccupancyBuilding(filename: string, headers: string[], samples: Record<string, unknown>[]) {
  const evidence = new Map<string, Set<string>>();
  const add = (code: string, source: string) => evidence.set(code, new Set([...(evidence.get(code) || []), source]));
  const filenameText = normalize(filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
  for (const [code, terms] of Object.entries(aliases)) {
    if (terms.some(term => filenameText.includes(normalize(term)))) add(code, 'filename');
    const codePattern = new RegExp(`(^|[^a-z0-9])${code.toLowerCase()}([^a-z0-9]|$)`);
    if (codePattern.test(filenameText)) add(code, 'filename');
  }

  const normalizedHeaders = new Map(headers.map(header => [normalize(header).replace(/ /g, '_'), header]));
  const buildingColumn = ['building_code', 'source_building_code', 'building_id', 'source_building_id', 'building', 'building_name', 'external_building_id']
    .map(key => normalizedHeaders.get(key)).find(Boolean);
  if (buildingColumn) for (const sample of samples) {
    const value = normalize(String(sample[buildingColumn] ?? '').replace(/[_-]+/g, ' '));
    for (const [code, terms] of Object.entries(aliases)) {
      if (terms.some(term => value === normalize(term)) || value === code.toLowerCase() || new RegExp(`(^| )${code.toLowerCase()}( |$)`).test(value)) add(code, 'contents');
    }
  }

  const candidates = [...evidence.keys()];
  const building = candidates.length === 1 ? IBLEND_PROFILE.buildings.find(item => item.code === candidates[0]) : undefined;
  return {
    buildingCode: building?.code,
    buildingName: building?.name,
    confidence: candidates.length === 1 ? 'HIGH' as const : 'REVIEW' as const,
    evidence: building ? [...(evidence.get(building.code) || [])] : [],
    candidates,
    warning: candidates.length === 0 ? 'No unambiguous building code or name was found; choose the existing IIIT Delhi building manually.'
      : candidates.length > 1 ? `Conflicting building evidence (${candidates.join(', ')}); choose the correct existing building manually.` : undefined,
  };
}

export function detectIBlendOccupancyColumns(headers: string[], samples: Record<string, unknown>[]) {
  const normalized = new Map(headers.map(header => [normalize(header).replace(/ /g, '_'), header]));
  const timestampColumn = ['timestamp', 'time', 'date', 'datetime', 'date_time'].map(key => normalized.get(key)).find(Boolean);
  const valueColumn = ['occupancy', 'occupancy_count', 'wifi_count', 'count'].map(key => normalized.get(key)).find(Boolean);
  const timestampSamples = timestampColumn ? samples.map(row => String(row[timestampColumn] ?? '').trim()).filter(Boolean) : [];
  let timestampFormat: 'UNIX_SECONDS' | 'UNIX_MILLISECONDS' | 'LOCAL_DATETIME' | 'OFFSET_DATETIME' | undefined;
  const numbers = timestampSamples.map(value => /^\d+(?:\.0+)?$/.test(value) ? Number(value.replace(/\.0+$/, '')) : NaN);
  if (timestampSamples.length && numbers.every(value => Number.isSafeInteger(value) && value > 946684800 && value < 4102444800)) timestampFormat = 'UNIX_SECONDS';
  else if (timestampSamples.length && numbers.every(value => Number.isSafeInteger(value) && value > 946684800000 && value < 4102444800000)) timestampFormat = 'UNIX_MILLISECONDS';
  else if (timestampSamples.length && timestampSamples.every(value => /^\d{4}-\d\d-\d\d[T ]/.test(value))) timestampFormat = timestampSamples.some(value => /(?:Z|[+-]\d\d:?\d\d)$/.test(value)) ? 'OFFSET_DATETIME' : 'LOCAL_DATETIME';
  const countSamples = valueColumn ? samples.map(row => String(row[valueColumn] ?? '').trim()).filter(Boolean) : [];
  const invalidSamples = countSamples.filter(value => { try { parseOccupancyCount(value); return false; } catch { return true; } }).length;
  const warnings: string[] = [];
  if (!timestampColumn || !timestampFormat) warnings.push('Timestamp column or format is uncertain; select and review it.');
  if (!valueColumn) warnings.push('No supported occupancy-count column was detected.');
  if (countSamples.length === 0) warnings.push('No non-empty occupancy values were present in the sample.');
  else if (invalidSamples) warnings.push('Sample contains non-integer or negative occupancy counts; these rows will be rejected.');
  const timezone=timestampFormat==='UNIX_SECONDS'||timestampFormat==='UNIX_MILLISECONDS'?'UTC':'Asia/Kolkata';
  return { timestampColumn, valueColumn, timestampFormat, timezone, confidence: warnings.length ? 'REVIEW' as const : 'HIGH' as const, warnings };
}

export async function inspectIBlendOccupancyFiles(req: Request, res: Response) {
  const files = req.body?.files;
  if (!Array.isArray(files) || files.length < 1 || files.length > 32) return res.status(400).json({ error: 'Provide 1–32 occupancy file summaries.' });
  try {
    const organization = await prisma.organization.findUnique({ where: { id: req.user!.organizationId }, select: { name: true } });
    if (!organization || !/\bIIIT\s+Delhi\b/i.test(organization.name)) return res.status(403).json({ error: 'Select the existing IIIT Delhi organization before inspecting I-BLEND occupancy files.' });
    const results = files.map((file: any, index: number) => {
      const name = typeof file?.name === 'string' ? file.name.slice(0, 255) : `File ${index + 1}`;
      const clientId=typeof file?.clientId==='string'&&file.clientId.length<=64?file.clientId:undefined;
      if (typeof file?.name !== 'string' || !Array.isArray(file.headers) || file.headers.length > 200 || file.headers.some((header: any) => typeof header !== 'string' || header.length > 256) || !Array.isArray(file.samples) || file.samples.length > 5 || file.samples.some((sample: any) => !sample || typeof sample !== 'object' || Array.isArray(sample))) {
        return { clientId, name, status: 'INSPECTION_ERROR', importable: false, inspectionError: 'Provide a filename, up to 200 text headers, and up to five sampled rows.' };
      }
      const building = identifyIBlendOccupancyBuilding(name, file.headers, file.samples);
      const detection = detectIBlendOccupancyColumns(file.headers, file.samples);
      return { clientId, name, ...building, detection, importable: Boolean(detection.timestampColumn && detection.valueColumn && detection.timestampFormat), status: building.buildingCode && detection.timestampColumn && detection.valueColumn && detection.timestampFormat ? 'AUTO_MAPPED' : 'NEEDS_REVIEW' };
    });
    const buildings = await prisma.building.findMany({ where: { organizationId: req.user!.organizationId }, select: { id: true, name: true, externalId: true } });
    return res.json({ profile: { id: 'IBLEND_REAL_WORLD', timezone: 'Asia/Kolkata', sourceUrl: IBLEND_PROFILE.sourceUrl, sourceLicense: IBLEND_PROFILE.sourceLicense }, buildings, files: results });
  } catch { return res.status(500).json({ error: 'Could not inspect occupancy files for the active IIIT Delhi organization.' }); }
}

export async function getOccupancyImportSummary(req: Request, res: Response) {
  try {
    const organizationId = req.user!.organizationId;
    const [grouped, buildings, batches, totalRecords] = await Promise.all([
      prisma.occupancyRecord.groupBy({ by: ['buildingId'], where: { organizationId, dataSource: 'IBLEND_REAL_WORLD', granularity: 'BUILDING_LEVEL' }, _count: { _all: true } }),
      prisma.building.findMany({ where: { organizationId }, select: { id: true, name: true, externalId: true } }),
      prisma.dataImportBatch.findMany({ where: { organizationId, dataSource: 'IBLEND_REAL_WORLD', files: { some: { fieldName: 'occupancy' } } }, orderBy: { importedAt: 'desc' }, take: 100, include: { files: true, _count: { select: { occupancyRecords: true, rejectedRows: true } } } }),
      prisma.occupancyRecord.count({ where: { organizationId, dataSource: 'IBLEND_REAL_WORLD', granularity: 'BUILDING_LEVEL' } }),
    ]);
    const nameById = new Map(buildings.map(building => [building.id, building.name]));
    return res.json({ totalRecords, buildings: grouped.map(row => ({ buildingId: row.buildingId, buildingName: nameById.get(row.buildingId || '') || 'Unmapped building', recordCount: row._count._all })), batches:batches.map(({files,...batch})=>({...batch,files:files.map(({storagePath,...file})=>file)})) });
  } catch { return res.status(500).json({ error: 'Could not load organization-scoped occupancy records and import history.' }); }
}
