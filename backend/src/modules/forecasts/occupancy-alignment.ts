/** Causal, tenant- and building-scoped as-of alignment for observed occupancy.
 * Energy timestamps are treated as measurement labels because the imported source
 * contract does not establish interval-start versus interval-end semantics.
 */
export type AlignmentEnergy = { organizationId: string; buildingId: string; timestamp: Date };
export type AlignmentOccupancy = {
  organizationId: string; buildingId: string | null; roomId?: string | null;
  granularity?: string; sourceType?: string; timestamp: Date; occupancyCount: number;
};
export type OccupancyMatch = {
  occupancyCount: number | null; occupancyTimestamp: string | null;
  occupancyAgeMs: number | null; occupancyMatch: 'EXACT' | 'PREVIOUS' | 'UNMATCHED';
};

export function alignOccupancy<T extends AlignmentEnergy>(
  energies: T[], occupancies: AlignmentOccupancy[], toleranceMs = 10 * 60 * 1000,
): Array<T & OccupancyMatch> {
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0) throw new Error('Occupancy tolerance must be a non-negative finite number.');
  const byScope = new Map<string, AlignmentOccupancy[]>();
  for (const occupancy of occupancies) {
    if (!occupancy.buildingId || occupancy.roomId || (occupancy.granularity && occupancy.granularity !== 'BUILDING_LEVEL') ||
        ['ESTIMATED', 'SCHEDULED'].includes(String(occupancy.sourceType || '').toUpperCase()) ||
        !Number.isInteger(occupancy.occupancyCount) || occupancy.occupancyCount < 0 || !Number.isFinite(occupancy.timestamp.getTime())) continue;
    const scope = `${occupancy.organizationId}\0${occupancy.buildingId}`;
    const values = byScope.get(scope) || []; values.push(occupancy); byScope.set(scope, values);
  }
  for (const values of byScope.values()) values.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  return energies.map((energy) => {
    const values = byScope.get(`${energy.organizationId}\0${energy.buildingId}`) || [];
    const at = energy.timestamp.getTime();
    let lo = 0, hi = values.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (values[mid].timestamp.getTime() <= at) lo = mid + 1; else hi = mid; }
    const candidate = values[lo - 1];
    const age = candidate ? at - candidate.timestamp.getTime() : null;
    if (!candidate || age === null || age > toleranceMs) return { ...energy, occupancyCount: null, occupancyTimestamp: null, occupancyAgeMs: null, occupancyMatch: 'UNMATCHED' as const };
    return { ...energy, occupancyCount: candidate.occupancyCount, occupancyTimestamp: candidate.timestamp.toISOString(), occupancyAgeMs: age,
      occupancyMatch: age === 0 ? 'EXACT' as const : 'PREVIOUS' as const };
  });
}

export const DEFAULT_OCCUPANCY_TOLERANCE_MS = 10 * 60 * 1000;
