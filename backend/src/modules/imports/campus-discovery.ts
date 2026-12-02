import { classifyIBlendFile, detectIBlendColumns, IBLEND_PROFILE } from './dataset-profiles';
import { detectIBlendOccupancyColumns, identifyIBlendOccupancyBuilding } from './occupancy-import';

export type DiscoveryCategory = 'ENERGY_READINGS' | 'TRANSFORMER_MEASUREMENTS' | 'METADATA_COVERAGE' | 'ACADEMIC_CALENDAR' | 'OPERATIONAL_TIMETABLE' | 'OCCUPANCY' | 'WEATHER_CANDIDATE' | 'UNKNOWN';
export type ConfidenceBand = 'HIGH' | 'MEDIUM' | 'LOW';
export type CampusFileSummary = { name: string; headers: string[]; samples: Record<string, string>[] };
export type CampusInterpretation = {
  category: DiscoveryCategory;
  confidence: ConfidenceBand;
  evidence: string[];
  proposedMappings: Record<string, string>;
  timestampFormat?: string;
  timezone?: string;
  unit?: string;
  measurementType?: string;
  warning?: string;
};
export type ExistingCampusBuilding = { id: string; name: string; externalId: string | null; meters: Array<{ id: string; meterName: string; externalMeterId: string | null; meterType: string }> };
export type CampusReconciliation = { summary: CampusFileSummary; interpretation: CampusInterpretation; building: { code?: string; name?: string; externalId?: string; existingId?: string; match: 'EXACT_ID' | 'EXACT_NAME' | 'NEW' | 'AMBIGUOUS' | 'CONFLICT' | 'ORGANIZATION_MISMATCH' | 'NONE'; candidates: Array<{ id: string; name: string }> }; meter?: { externalId?: string; name?: string; type?: string; existingId?: string; match: 'EXACT_ID' | 'NEW' | 'AMBIGUOUS' | 'CONFLICT' | 'NONE' }; possibleOverlaps?: string[]; importReadiness: 'READY_FOR_EXISTING_IMPORTER' | 'REVIEW_MAPPING' | 'AWAITING_IMPLEMENTATION' | 'UNSUPPORTED'; }

/** Provider boundary for structured, non-executable interpretation proposals. */
export interface CampusInterpretationProvider {
  readonly name: string;
  interpret(summary: CampusFileSummary): Promise<unknown>;
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, '_');
const choose = (headers: string[], aliases: string[]) => headers.find(header => aliases.includes(normalize(header)));

export function validateCampusInterpretation(value: unknown, headers: string[]): CampusInterpretation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proposal = value as Partial<CampusInterpretation>;
  const categories: DiscoveryCategory[] = ['ENERGY_READINGS', 'TRANSFORMER_MEASUREMENTS', 'METADATA_COVERAGE', 'ACADEMIC_CALENDAR', 'OPERATIONAL_TIMETABLE', 'OCCUPANCY', 'WEATHER_CANDIDATE', 'UNKNOWN'];
  if (!categories.includes(proposal.category as DiscoveryCategory) || !['HIGH', 'MEDIUM', 'LOW'].includes(proposal.confidence as string) || !Array.isArray(proposal.evidence) || !proposal.evidence.every(item => typeof item === 'string') || !proposal.proposedMappings || typeof proposal.proposedMappings !== 'object' || Array.isArray(proposal.proposedMappings)) return null;
  const headerSet = new Set(headers);
  const proposedMappings: Record<string, string> = {};
  for (const [target, source] of Object.entries(proposal.proposedMappings)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(target) || typeof source !== 'string' || !headerSet.has(source)) return null;
    proposedMappings[target] = source;
  }
  if (proposal.warning !== undefined && typeof proposal.warning !== 'string') return null;
  for (const key of ['timestampFormat', 'timezone', 'unit', 'measurementType'] as const) if (proposal[key] !== undefined && (typeof proposal[key] !== 'string' || proposal[key]!.length > 80)) return null;
  return { category: proposal.category as DiscoveryCategory, confidence: proposal.confidence as ConfidenceBand, evidence: proposal.evidence.slice(0, 12), proposedMappings, timestampFormat: proposal.timestampFormat, timezone: proposal.timezone, unit: proposal.unit, measurementType: proposal.measurementType, warning: proposal.warning };
}

/** Deterministic profile used when no real interpretation provider is configured. */
export function deterministicCampusInterpretation(summary: CampusFileSummary): CampusInterpretation {
  const classification = classifyIBlendFile(summary.name, summary.headers);
  const columns = detectIBlendColumns(summary.headers, summary.samples);
  const mappings: Record<string, string> = {};
  const evidence: string[] = [];
  let category: DiscoveryCategory = 'UNKNOWN';
  let confidence: ConfidenceBand = 'LOW';
  let warning: string | undefined;
  let timestampFormat: string | undefined;
  let timezone: string | undefined;
  let unit: string | undefined;
  let measurementType: string | undefined;

  if (classification.kind === 'BUILDING_MAINS' || classification.kind === 'BUILDING_UPS') {
    category = 'ENERGY_READINGS';
    confidence = classification.buildingCode && columns.timestampColumn && columns.valueColumn ? 'HIGH' : 'MEDIUM';
    evidence.push(`I-BLEND filename profile: ${classification.kind.toLowerCase().replace(/_/g, ' ')}`);
    if (classification.buildingCode) evidence.push(`Building code ${classification.buildingCode} matches the source profile`);
    if (classification.sourceMeterId) evidence.push(`Distinct source meter identity ${classification.sourceMeterId}`);
    if (columns.timestampColumn) mappings.timestamp = columns.timestampColumn;
    if (columns.valueColumn) mappings.reading = columns.valueColumn;
    unit = columns.unit; measurementType = columns.measurementType; timestampFormat = columns.timestampFormat;
    timezone = columns.timestampFormat === 'UNIX_SECONDS' || columns.timestampFormat === 'UNIX_MILLISECONDS' ? 'UTC' : columns.timestampFormat === 'OFFSET_DATETIME' ? 'Embedded in timestamp' : columns.timestampFormat === 'LOCAL_DATETIME' ? IBLEND_PROFILE.timezone : undefined;
    if (columns.unit) evidence.push(`Unit indicated by source header: ${columns.unit}`);
    if (columns.timestampFormat) evidence.push(`Sample timestamp format: ${columns.timestampFormat}`);
    if (timezone) evidence.push(`Timestamp interpretation: ${timezone}`);
    warning = classification.warning || (columns.warnings.length ? columns.warnings.join(' ') : undefined);
  } else if (classification.kind === 'TRANSFORMER' || classification.kind === 'TRANSFORMER_AGGREGATE') {
    category = 'TRANSFORMER_MEASUREMENTS'; confidence = 'HIGH';
    evidence.push('I-BLEND transformer filename pattern matched');
    warning = 'Recognized as a transformer source; current building-meter import does not create transformer assets.';
  } else if (classification.kind === 'COVERAGE_METADATA') {
    category = 'METADATA_COVERAGE'; confidence = 'HIGH'; evidence.push('I-BLEND coverage metadata filename pattern matched');
  } else {
    const date = choose(summary.headers, ['date', 'event_date', 'calendar_date']);
    const workingDay = choose(summary.headers, ['working_day', 'is_working_day', 'workingday']);
    const activity = choose(summary.headers, ['activity', 'activity_type', 'classification']);
    const time = choose(summary.headers, ['timestamp', 'datetime', 'date_time', 'time']);
    const occupancy = choose(summary.headers, ['occupancy', 'occupancy_count', 'wifi_count', 'count']);
    const start = choose(summary.headers, ['start_time', 'start']);
    const end = choose(summary.headers, ['end_time', 'end']);
    const day = choose(summary.headers, ['day_of_week', 'weekday', 'day']);
    const weather = choose(summary.headers, ['temperature', 'air_temperature', 'airtemperature', 'temp_c', 'temperature_c']);
    const buildingField = choose(summary.headers, ['building', 'building_name', 'building_id', 'building_code', 'source_building_code']);
    const roomField = choose(summary.headers, ['room', 'room_id', 'room_number', 'location']);
    const activityField = choose(summary.headers, ['activity_name', 'course_name', 'class_name', 'activity']);
    const eventType = choose(summary.headers, ['event_type', 'activity_type', 'classification']);
    const calendarStart = choose(summary.headers, ['start_datetime', 'start_date', 'date']);
    const calendarEnd = choose(summary.headers, ['end_datetime', 'end_date', 'date']);
    if (date && workingDay && activity) {
      category = 'ACADEMIC_CALENDAR'; confidence = 'HIGH';
      Object.assign(mappings, { date, working_day: workingDay, activity });
      evidence.push('Daily academic calendar header trio matched: date, working_day and activity');
      warning = 'Calendar values remain dated source events. Low activity is not interpreted as a holiday.';
    } else if (time && occupancy) {
      category = 'OCCUPANCY'; confidence = 'MEDIUM'; Object.assign(mappings, { timestamp: time, occupancy });
      evidence.push('Timestamp and occupancy-count header synonyms matched');
      warning = 'Building or room identity must be supported by file contents or reviewed manually.';
    } else if (day && start && end) {
      category = 'OPERATIONAL_TIMETABLE'; confidence = 'MEDIUM'; Object.assign(mappings, { day_of_week: day, start_time: start, end_time: end, ...(buildingField ? { building: buildingField } : {}), ...(roomField ? { room: roomField } : {}), ...(activityField ? { activity_name: activityField } : {}) });
      evidence.push('Recurring schedule day and start/end time headers matched');
      warning = 'Building and location fields must be reviewed; no schedule records were inferred from a calendar.';
    } else if (calendarStart && calendarEnd && (eventType || activityField)) {
      category = 'ACADEMIC_CALENDAR'; confidence = 'MEDIUM'; Object.assign(mappings, { start_datetime: calendarStart, end_datetime: calendarEnd, ...(eventType ? { event_type: eventType } : {}), ...(activityField ? { title: activityField } : {}), ...(buildingField ? { building: buildingField } : {}) });
      evidence.push('Dated event start/end and activity classification headers matched');
      warning = 'Dated calendar events remain separate from recurring schedules; preserve source classifications during review.';
    } else if (time && weather) {
      category = 'WEATHER_CANDIDATE'; confidence = 'MEDIUM'; Object.assign(mappings, { timestamp: time, temperature: weather });
      evidence.push('Timestamp and temperature-like header synonyms matched');
      warning = 'Generic weather import is available. No verified I-BLEND weather source format is present; review every variable, unit, and timezone manually.';
    } else {
      evidence.push('No supported source profile or unambiguous category header combination matched');
      warning = 'Unknown file; review its source and mappings manually. It will not be imported automatically.';
    }
  }
  return { category, confidence, evidence, proposedMappings: mappings, timestampFormat, timezone, unit, measurementType, warning };
}

const nameKey = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function reconcileCampusFiles(summaries: CampusFileSummary[], buildings: ExistingCampusBuilding[], organizationName: string): CampusReconciliation[] {
  const reconciled: CampusReconciliation[] = summaries.map(summary => {
    const interpretation = deterministicCampusInterpretation(summary);
    const fileClass = classifyIBlendFile(summary.name, summary.headers);
    let proposedName: string | undefined;
    let externalId: string | undefined;
    let code: string | undefined;
    let meterSourceId: string | undefined;
    let meterName: string | undefined;
    let meterType: string | undefined;
    if (fileClass.buildingCode) {
      code = fileClass.buildingCode;
      const profileBuilding = IBLEND_PROFILE.buildings.find(item => item.code === code);
      proposedName = profileBuilding?.name;
      externalId = `IBLEND_${code}`;
      if (interpretation.category === 'ENERGY_READINGS') { meterSourceId = fileClass.sourceMeterId; meterName = fileClass.meterName; meterType = fileClass.meterType; }
    } else if (interpretation.category === 'OCCUPANCY') {
      const detected = identifyIBlendOccupancyBuilding(summary.name, summary.headers, summary.samples);
      code = detected.buildingCode; proposedName = detected.buildingName;
      if (code) externalId = `IBLEND_${code}`;
      if (code) {
        const detectedColumns = detectIBlendOccupancyColumns(summary.headers, summary.samples);
        interpretation.timestampFormat = detectedColumns.timestampFormat;
        interpretation.timezone = detectedColumns.timezone;
        interpretation.evidence.push(`Occupancy building identified from ${detected.evidence.join(' and ')} evidence`);
        interpretation.evidence.push(`Source-local timestamps interpreted in ${detectedColumns.timezone}`);
      }
    }
    if (!proposedName) {
      const buildingHeader = choose(summary.headers, ['building', 'building_name', 'source_building_name', 'building_id', 'building_code']);
      const raw = buildingHeader && summary.samples.map(row => row[buildingHeader]).find(value => Boolean(value?.trim()));
      if (raw) {
        const codeMatch = IBLEND_PROFILE.buildings.find(building => building.code.toLowerCase() === raw.trim().toLowerCase());
        if (codeMatch) { code = codeMatch.code; proposedName = codeMatch.name; externalId = `IBLEND_${codeMatch.code}`; }
        else {
          const exact = buildings.filter(building => nameKey(building.name) === nameKey(raw) || Boolean(building.externalId && nameKey(building.externalId) === nameKey(raw)));
          if (exact.length === 1) { proposedName = exact[0].name; externalId = exact[0].externalId || undefined; }
          else if (exact.length > 1) proposedName = raw;
        }
      }
    }
    const idMatches = externalId ? buildings.filter(building => building.externalId === externalId) : [];
    const nameMatches = proposedName ? buildings.filter(building => nameKey(building.name) === nameKey(proposedName!)) : [];
    let candidates = [...new Map([...idMatches, ...nameMatches].map(building => [building.id, building])).values()];
    let match: CampusReconciliation['building']['match'] = 'NONE';
    let existingId: string | undefined;
    const isIBlendSource = Boolean(externalId?.startsWith('IBLEND_'));
    if (isIBlendSource && !/\bIIIT\s+Delhi\b/i.test(organizationName)) { match = 'ORGANIZATION_MISMATCH'; candidates = []; }
    else if (idMatches.length > 1 || nameMatches.length > 1) match = 'AMBIGUOUS';
    else if (idMatches.length === 1 && nameMatches.length === 1 && idMatches[0].id !== nameMatches[0].id) match = 'CONFLICT';
    else if (idMatches.length === 1) { existingId = idMatches[0].id; match = 'EXACT_ID'; }
    else if (nameMatches.length === 1 && externalId && nameMatches[0].externalId !== externalId && isIBlendSource) match = 'CONFLICT';
    else if (nameMatches.length === 1 && externalId && nameMatches[0].externalId && nameMatches[0].externalId !== externalId) match = 'CONFLICT';
    else if (nameMatches.length === 1) { existingId = nameMatches[0].id; match = 'EXACT_NAME'; }
    else if (candidates.length > 1) match = 'AMBIGUOUS';
    else if (candidates.length === 1) {
      existingId = candidates[0].id;
      match = candidates[0].externalId === externalId && externalId ? 'EXACT_ID' : 'EXACT_NAME';
    } else if (proposedName) match = 'NEW';
    const selectedBuilding = existingId ? buildings.find(building => building.id === existingId) : undefined;
    let meter: CampusReconciliation['meter'];
    if (meterSourceId) {
      const matches = selectedBuilding?.meters.filter(item => item.externalMeterId === meterSourceId) || [];
      const meterNameMatches = selectedBuilding?.meters.filter(item => nameKey(item.meterName) === nameKey(meterName || '')) || [];
      meter = { externalId: meterSourceId, name: meterName, type: meterType, existingId: matches.length === 1 ? matches[0].id : undefined, match: matches.length > 1 || meterNameMatches.length > 1 ? 'AMBIGUOUS' : matches.length === 1 ? 'EXACT_ID' : meterNameMatches.length === 1 && meterNameMatches[0].externalMeterId && meterNameMatches[0].externalMeterId !== meterSourceId ? 'CONFLICT' : selectedBuilding ? 'NEW' : 'NONE' };
    }
    const isDailyCalendar = Boolean(interpretation.proposedMappings.date && interpretation.proposedMappings.working_day && interpretation.proposedMappings.activity);
    const operationalFields = interpretation.category === 'ACADEMIC_CALENDAR'
      ? isDailyCalendar || Boolean(interpretation.proposedMappings.start_datetime && interpretation.proposedMappings.end_datetime && (interpretation.proposedMappings.event_type || interpretation.proposedMappings.title))
      : interpretation.category === 'OPERATIONAL_TIMETABLE'
        ? Boolean(interpretation.proposedMappings.day_of_week && interpretation.proposedMappings.start_time && interpretation.proposedMappings.end_time && interpretation.proposedMappings.building && interpretation.proposedMappings.room && interpretation.proposedMappings.activity_name)
        : true;
    const importReadiness: CampusReconciliation['importReadiness'] = ['TRANSFORMER_MEASUREMENTS', 'METADATA_COVERAGE'].includes(interpretation.category)
      ? 'AWAITING_IMPLEMENTATION'
      : interpretation.category === 'UNKNOWN' ? 'UNSUPPORTED'
        : ['AMBIGUOUS', 'CONFLICT', 'ORGANIZATION_MISMATCH'].includes(match) || (interpretation.category === 'ENERGY_READINGS' && match === 'NONE') || (interpretation.category === 'OCCUPANCY' && !['EXACT_ID', 'EXACT_NAME'].includes(match)) || (interpretation.category === 'OPERATIONAL_TIMETABLE' && match === 'NONE') || (interpretation.category === 'ACADEMIC_CALENDAR' && interpretation.proposedMappings.building && match === 'NONE') || !operationalFields
          ? 'REVIEW_MAPPING' : 'READY_FOR_EXISTING_IMPORTER';
    return { summary, interpretation, building: { code, name: proposedName, externalId, existingId, match, candidates: candidates.map(({ id, name }) => ({ id, name })) }, ...(meter ? { meter } : {}), importReadiness };
  });
  const timestampSet = (entry: CampusReconciliation) => {
    const column = entry.interpretation.proposedMappings.timestamp || entry.interpretation.proposedMappings.date;
    return new Set(column ? entry.summary.samples.map(row => row[column]?.trim()).filter(Boolean) : []);
  };
  for (let left = 0; left < reconciled.length; left++) for (let right = left + 1; right < reconciled.length; right++) {
    const a = reconciled[left], b = reconciled[right];
    if (!a.meter?.externalId || a.meter.externalId !== b.meter?.externalId) continue;
    const aTimes = timestampSet(a), bTimes = timestampSet(b);
    if ([...aTimes].some(value => bTimes.has(value))) {
      a.possibleOverlaps = [...(a.possibleOverlaps || []), b.summary.name];
      b.possibleOverlaps = [...(b.possibleOverlaps || []), a.summary.name];
    }
  }
  return reconciled;
}

export async function interpretCampusFile(summary: CampusFileSummary, provider?: CampusInterpretationProvider | null) {
  if (!provider) return { provider: 'deterministic-fallback' as const, configuredProvider: false, proposal: deterministicCampusInterpretation(summary) };
  try {
    const proposal = validateCampusInterpretation(await provider.interpret(summary), summary.headers);
    if (proposal) return { provider: provider.name, configuredProvider: true, proposal };
  } catch { /* Use safe deterministic interpretation when a provider fails. */ }
  return { provider: 'deterministic-fallback' as const, configuredProvider: false, proposal: deterministicCampusInterpretation(summary), warning: 'Configured interpretation provider returned an invalid proposal or was unavailable; deterministic review is required.' };
}
