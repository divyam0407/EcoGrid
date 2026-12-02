export type OccupancyBuilding = { id: string; name: string; externalId?: string | null };
export type OccupancyImportEntry = { status: string; mapping: { buildingId: string; timestampColumn: string; valueColumn: string; timezone: string } };

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const buildingNames: Record<string, string[]> = {
  ACB: ['academic building', 'academic block'],
  BH: ["boys dormitory building", 'boys dormitory', 'boys hostel', 'boy hostel'],
  DB: ['dining building', 'dining block', 'mess building', 'mess block'],
  GH: ["girls dormitory building", 'girls dormitory', 'girls hostel', 'girl hostel'],
  LB: ['library building', 'library block'],
  LCB: ['lecture building', 'lecture block'],
  SRB: ['facilities building', 'facilities block'],
};

export function matchExistingIBlendBuilding(buildings: OccupancyBuilding[], code?: string, name?: string) {
  if (!code) return undefined;
  const external = buildings.find(building => building.externalId === `IBLEND_${code}`);
  if (external) return external;
  const acceptedNames = new Set([...(buildingNames[code] || []), ...(name ? [name] : [])].map(normalize));
  const matches = buildings.filter(building => acceptedNames.has(normalize(building.name)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function occupancyStageTargets<T extends OccupancyImportEntry>(entries: T[], ready: (entry: T) => boolean) {
  return entries.filter(entry => !['IMPORTED', 'DUPLICATE', 'VALIDATED'].includes(entry.status) && ready(entry));
}

export function occupancyValidationMessage(result: { missingColumns?: string[]; missingCount?: number; invalidCount?: number; issues?: Array<{ rowNumber: number; reason: string }> }) {
  const details: string[] = [];
  if (result.missingColumns?.length) details.push(`Missing columns: ${result.missingColumns.join(', ')}.`);
  if (result.missingCount) details.push(`${result.missingCount} rows have missing timestamps or counts.`);
  if (result.invalidCount) details.push(`${result.invalidCount} rows have invalid timestamps or counts.`);
  const issue = result.issues?.[0];
  if (issue) details.push(`Row ${issue.rowNumber}: ${issue.reason}`);
  return details.length ? details.join(' ') : 'No valid rows or required mapped columns were found.';
}
