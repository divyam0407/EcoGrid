export type SavedInspection = {
  kind: string;
  detection: { confidence: 'HIGH' | 'REVIEW'; warnings: string[]; [key: string]: unknown };
  status: string;
  importable: boolean;
  name: string;
  [key: string]: unknown;
};

export function isValidInspection(value: unknown, expectedName?: string): value is SavedInspection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, any>;
  const detection = item.detection;
  return typeof item.kind === 'string' && item.kind.length > 0
    && typeof item.status === 'string' && typeof item.importable === 'boolean'
    && item.status !== 'INSPECTION_ERROR' && typeof item.inspectionError !== 'string'
    && typeof item.name === 'string' && (!expectedName || item.name === expectedName)
    && !!detection && typeof detection === 'object' && !Array.isArray(detection)
    && ['HIGH', 'REVIEW'].includes(detection.confidence)
    && Array.isArray(detection.warnings) && detection.warnings.every((warning: unknown) => typeof warning === 'string');
}

export function inspectionPlaceholder(name: string, message = 'Inspection is required before this file can be imported.') {
  return {
    name, kind: 'UNKNOWN', status: 'INSPECTION_REQUIRED', importable: false,
    inspectionError: message, detection: { confidence: 'REVIEW' as const, warnings: [] as string[] },
  };
}

export function isRestorableManifestFile(value: unknown, expected: { name: string; size: number }) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const file = value as Record<string, any>;
  return file.name === expected.name && file.sizeBytes === expected.size
    && typeof file.fileId === 'string' && file.fileId.length > 0
    && Number.isSafeInteger(file.uploadedBytes) && file.uploadedBytes >= 0 && file.uploadedBytes <= expected.size
    && !!file.mapping && typeof file.mapping === 'object' && !Array.isArray(file.mapping);
}

export function isImportMappingReady(entry: { inspection?: unknown; inspectionValid?: boolean; mapping: Record<string, any> }) {
  if (!entry.inspectionValid || !isValidInspection(entry.inspection)) return false;
  const inspection = entry.inspection;
  const discoveredCategory = (inspection as SavedInspection & { discovery?: { category?: string } }).discovery?.category;
  if (discoveredCategory && !['ENERGY_READINGS', 'UNKNOWN'].includes(discoveredCategory)) return false;
  return ['BUILDING_MAINS', 'BUILDING_UPS', 'UNKNOWN'].includes(inspection.kind)
    && Boolean((entry.mapping.autoCreate ? entry.mapping.sourceBuildingId && entry.mapping.sourceMeterId : entry.mapping.buildingId && entry.mapping.meterId)
      && entry.mapping.timestampColumn && entry.mapping.valueColumn && entry.mapping.timestampFormat
      && entry.mapping.unit && entry.mapping.measurementType && entry.mapping.timezone && entry.mapping.sourceLicense);
}

export function restoreSessionEntries<T extends { name: string; size: number }>(
  selected: T[], manifests: unknown, cachedInspections: Record<string, unknown>,
) {
  if (!Array.isArray(manifests) || selected.length !== manifests.length
    || !selected.every((file, index) => isRestorableManifestFile(manifests[index], file))) {
    throw new Error('The saved upload session is incomplete or does not match these files.');
  }
  return selected.map((file, index) => {
    const manifest = manifests[index] as Record<string, any>;
    const cached = cachedInspections[manifest.fileId];
    const inspectionValid = isValidInspection(cached, file.name);
    return {
      file,
      inspection: inspectionValid ? cached : inspectionPlaceholder(file.name),
      inspectionValid,
      mapping: manifest.mapping,
      fileId: manifest.fileId as string,
      uploadedBytes: manifest.uploadedBytes as number,
      progress: file.size === 0 ? 100 : Math.floor(manifest.uploadedBytes / file.size * 100),
      status: inspectionValid ? (manifest.uploadedBytes === file.size ? 'Uploaded' : 'Resume available') : 'Inspection required',
    };
  });
}
