export type IBlendFileKind = 'BUILDING_MAINS' | 'BUILDING_UPS' | 'TRANSFORMER' | 'BUILDING_AGGREGATE' | 'TRANSFORMER_AGGREGATE' | 'COVERAGE_METADATA' | 'UNKNOWN';
export type IBlendBuilding = { code: string; name: string; filename: RegExp; sourceMeterId: string; meterName: string; meterType: string };

export const IBLEND_PROFILE = {
  id: 'IBLEND_REAL_WORLD', name: 'I-BLEND — IIIT Delhi', timezone: 'Asia/Kolkata',
  sourceUrl: 'https://repository.iiitd.edu.in/xmlui/handle/123456789/759',
  sourceLicense: 'CC-BY-4.0 (IIIT Delhi / ACM BuildSys)',
  preprocessingVersion: 'v1.0.0-iblend-trapz',
  buildings: [
    { code: 'ACB', name: 'Academic Building', filename: /acad(?:emic)?_build/i, sourceMeterId: 'IBLEND_ACB_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'BH', name: "Boys' Dormitory Building", filename: /boys?_hostel/i, sourceMeterId: 'IBLEND_BH_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'DB', name: 'Dining Building', filename: /mess_build/i, sourceMeterId: 'IBLEND_DB_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'GH', name: "Girls' Dormitory Building", filename: /girls?_hostel/i, sourceMeterId: 'IBLEND_GH_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'LB', name: 'Library Building', filename: /library_build/i, sourceMeterId: 'IBLEND_LB_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'LCB', name: 'Lecture Building', filename: /lecture_build/i, sourceMeterId: 'IBLEND_LCB_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
    { code: 'SRB', name: 'Facilities Building', filename: /facilities_build/i, sourceMeterId: 'IBLEND_SRB_MAINS', meterName: 'Main feeder', meterType: 'MAIN_FEEDER' },
  ] as IBlendBuilding[],
};

export function resolveIBlendSource(buildingCode: string, sourceMeterId: string) {
  const building = IBLEND_PROFILE.buildings.find((item) => item.code === buildingCode);
  if (!building) return null;
  if (sourceMeterId === building.sourceMeterId) return { building, meter: { externalMeterId: building.sourceMeterId, name: building.meterName, type: building.meterType } };
  if (['BH', 'GH'].includes(building.code) && sourceMeterId === `IBLEND_${building.code}_UPS`) return { building, meter: { externalMeterId: sourceMeterId, name: 'UPS feeder', type: 'UPS_FEEDER' } };
  return null;
}

export function classifyIBlendFile(filename: string, headers: string[] = []): { kind: IBlendFileKind; buildingCode?: string; sourceMeterId?: string; meterName?: string; meterType?: string; warning?: string } {
  const name = filename.toLowerCase();
  const columns = new Set(headers.map((h) => h.trim().toLowerCase()));
  if (/data_present_status/.test(name)) return { kind: 'COVERAGE_METADATA' };
  if (/all_transformer_power/.test(name)) return { kind: 'TRANSFORMER_AGGREGATE', warning: 'Aggregate transformer source; overlaps may exist with individual transformer files.' };
  if (/all_buildings_power/.test(name)) return { kind: 'BUILDING_AGGREGATE', warning: 'Aggregate building source; overlaps may exist with individual building files.' };
  if (/transformer_[123]/.test(name)) return { kind: 'TRANSFORMER', warning: 'Transformer readings are recognized but cannot map to an ordinary building meter in the current schema.' };
  const building = IBLEND_PROFILE.buildings.find((item) => item.filename.test(name));
  if (!building) return { kind: 'UNKNOWN', warning: 'Unrecognized filename; review its source and columns manually.' };
  const ups = /ups/.test(name) && ['BH', 'GH'].includes(building.code);
  const timestamp = ['timestamp', 'time', 'date'].find((h) => columns.has(h));
  const power = ['power_w', 'active_power_w', 'power', 'active_power'].find((h) => columns.has(h));
  const supported = Boolean(timestamp && power);
  const id = ups ? `IBLEND_${building.code}_UPS` : building.sourceMeterId;
  return {
    kind: ups ? 'BUILDING_UPS' : 'BUILDING_MAINS', buildingCode: building.code, sourceMeterId: id,
    meterName: ups ? 'UPS feeder' : building.meterName, meterType: ups ? 'UPS_FEEDER' : building.meterType,
    warning: !supported ? 'Filename suggests a known building, but required timestamp and reading columns were not detected.' : undefined,
  };
}

export function detectIBlendColumns(headers: string[], sampleValues: Record<string, string>[]): { timestampColumn?: string; valueColumn?: string; unit?: 'W' | 'kW' | 'kWh'; measurementType?: 'INSTANTANEOUS_POWER' | 'INTERVAL_ENERGY'; timestampFormat?: 'UNIX_SECONDS' | 'UNIX_MILLISECONDS' | 'LOCAL_DATETIME' | 'OFFSET_DATETIME'; confidence: 'HIGH' | 'REVIEW'; warnings: string[] } {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  const columns = new Set(normalized);
  const warnings: string[] = [];
  const timestampColumn = headers[normalized.findIndex((h) => ['timestamp', 'time', 'date'].includes(h))];
  const valueIndex = normalized.findIndex((h) => ['power_w', 'active_power_w', 'power', 'active_power'].includes(h));
  const valueColumn = headers[valueIndex];
  const numericSamples = valueColumn ? sampleValues.map((r) => String(r[valueColumn] ?? '').trim()).filter(Boolean).map(Number) : [];
  const sampleValuesValid = numericSamples.length > 0 && numericSamples.every(Number.isFinite);
  const values = sampleValues.map((r) => String(r[timestampColumn] || '').trim()).filter(Boolean);
  let timestampFormat: 'UNIX_SECONDS' | 'UNIX_MILLISECONDS' | 'LOCAL_DATETIME' | 'OFFSET_DATETIME' | undefined;
  const numericEpoch = values.map((value) => /^\d+(?:\.0+)?$/.test(value) ? Number(value) : NaN);
  if (values.length && numericEpoch.every((v) => Number.isSafeInteger(v) && v > 946684800 && v < 4102444800)) timestampFormat = 'UNIX_SECONDS';
  else if (values.length && numericEpoch.every((v) => Number.isSafeInteger(v) && v > 946684800000 && v < 4102444800000)) timestampFormat = 'UNIX_MILLISECONDS';
  else if (values.length && values.every((v) => /^\d{4}-\d\d-\d\d[T ]/.test(v))) timestampFormat = values.some((v) => /(?:Z|[+-]\d\d:?\d\d)$/.test(v)) ? 'OFFSET_DATETIME' : 'LOCAL_DATETIME';
  if (!timestampColumn || !timestampFormat) warnings.push('Timestamp column or representation is uncertain; review before import.');
  const hasElectricalTelemetry = ['voltage', 'voltage_v', 'current', 'current_a', 'frequency', 'frequency_hz', 'power_factor', 'pf'].filter((name) => columns.has(name)).length >= 2;
  const detectedUnit = valueColumn && /(?:^|_)w$/.test(valueColumn.toLowerCase()) ? 'W' : valueColumn && /(?:^|_)kw$/.test(valueColumn.toLowerCase()) ? 'kW' : valueColumn && /(?:^|_)kwh$/.test(valueColumn.toLowerCase()) ? 'kWh' : ['power', 'active_power'].includes((valueColumn || '').toLowerCase()) && hasElectricalTelemetry ? 'W' : undefined;
  const unit = sampleValuesValid ? detectedUnit : undefined;
  const measurementType = unit === 'kWh' ? 'INTERVAL_ENERGY' : unit ? 'INSTANTANEOUS_POWER' : undefined;
  if (!unit) warnings.push('Unit is not explicit in the detected header; inspect source documentation or file metadata.');
  if (!sampleValuesValid) warnings.push('Representative reading values are missing or non-numeric; unit/measurement detection needs review.');
  if (!valueColumn) warnings.push('No supported power or energy column was detected.');
  if (normalized.some((h) => ['energy_kwh', 'cumulative_kwh', 'kwh'].includes(h))) warnings.push('A kWh counter may be cumulative. Cumulative counter differentiation is not supported by this resumable profile; do not treat it as interval energy without verifying semantics.');
  return { timestampColumn, valueColumn, unit, measurementType, timestampFormat, confidence: warnings.length ? 'REVIEW' : 'HIGH', warnings };
}
