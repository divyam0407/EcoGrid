export type CampusBuilding = { id: string; name: string; externalId?: string | null; meters: Array<{ id: string; meterName: string; externalMeterId?: string | null; meterType?: string }> };

export const CAMPUS_BUILDINGS_PATH = '/buildings';
export const CAMPUS_DISCOVERY_INSPECT_PATH = '/imports/discovery/inspect';

export function requireCampusOrganizationContext(context: { isLoading: boolean; isAuthenticated: boolean; organizationId?: string }) {
  if (context.isLoading) return 'Checking your authenticated session…';
  if (!context.isAuthenticated) return 'Sign in to initialize Campus Discovery.';
  if (!context.organizationId) return 'Select an active organization to load its campus buildings and meters.';
  return '';
}

export async function loadOrganizationBuildings(api: { get: (path: string) => Promise<{ data: unknown }> }, organizationId: string): Promise<CampusBuilding[]> {
  if (!organizationId) throw new Error('Select an active organization before loading campus buildings.');
  const response = await api.get(CAMPUS_BUILDINGS_PATH);
  const data = response?.data as { buildings?: unknown } | undefined;
  if (!Array.isArray(data?.buildings)) throw new Error('The buildings API returned an unexpected response.');
  return data.buildings.map((value: any, index: number) => {
    if (!value || typeof value.id !== 'string' || typeof value.name !== 'string') throw new Error(`The buildings API returned an invalid campus record at row ${index + 1}.`);
    const meters = Array.isArray(value.meters) ? value.meters.filter((meter: any) => meter && typeof meter.id === 'string' && typeof meter.meterName === 'string') : [];
    return { id: value.id, name: value.name, externalId: value.externalId ?? null, meters };
  });
}

export function campusApiDiagnostic(error: any, endpoint: string, baseUrl: string, fallbackMethod = 'GET') {
  const status = Number(error?.response?.status || 0);
  const requestId = typeof error?.response?.headers?.['x-request-id'] === 'string' ? error.response.headers['x-request-id'] : undefined;
  const method = String(error?.config?.method || fallbackMethod).toUpperCase();
  const requestPath = String(error?.config?.url || endpoint).split('?')[0];
  const fullUrl = /^https?:\/\//i.test(requestPath)
    ? requestPath
    : `${baseUrl.replace(/\/$/, '')}/${requestPath.replace(/^\//, '')}`;
  if (status === 401) return 'Your session or organization membership could not be verified. Sign in again and select an active organization.';
  if (status === 403) return 'Your account is not permitted to view this organization’s campus data. Ask an organization administrator to check your role.';
  if (status === 400) return 'The campus request was rejected. Verify that an organization is selected and retry.';
  if (status >= 500) return `The backend failed while loading campus data (HTTP ${status})${requestId ? ` · request ${requestId}` : ''}. Check backend logs; database readiness is a separate check.`;
  if (error?.request && !status) return `Could not reach ${baseUrl}${endpoint}. Check the frontend API URL, backend service, and browser network/CORS status.`;
  if (status) return `Campus data request failed: ${method} ${fullUrl} returned HTTP ${status}${status === 404 ? ' (the running backend did not match this route).' : '.'}${requestId ? ` · request ${requestId}` : ''}`;
  return error?.message || 'Could not load campus data. Retry the request.';
}
