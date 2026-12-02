import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMPUS_BUILDINGS_PATH, CAMPUS_DISCOVERY_INSPECT_PATH, campusApiDiagnostic, loadOrganizationBuildings, requireCampusOrganizationContext } from './campus-discovery-workspace.ts';

test('authenticated organization initialization loads organization buildings and nested meters', async () => {
  const calls = [];
  const api = { get: async path => { calls.push(path); return { data: { buildings: [{ id: 'b-1', name: 'Library', externalId: 'LIB', meters: [{ id: 'm-1', meterName: 'Main meter', externalMeterId: 'M1', meterType: 'MAIN_FEEDER' }] }] } }; } };
  assert.equal(requireCampusOrganizationContext({ isLoading: false, isAuthenticated: true, organizationId: 'org-1' }), '');
  const buildings = await loadOrganizationBuildings(api, 'org-1');
  assert.deepEqual(calls, ['/buildings']);
  assert.equal(buildings[0].name, 'Library');
  assert.equal(buildings[0].meters[0].externalMeterId, 'M1');
});

test('empty campus structure initializes successfully and missing organization context makes no API request', async () => {
  let calls = 0;
  const api = { get: async () => { calls++; return { data: { buildings: [] } }; } };
  assert.equal((await loadOrganizationBuildings(api, 'org-empty')).length, 0);
  assert.equal(requireCampusOrganizationContext({ isLoading: false, isAuthenticated: true }), 'Select an active organization to load its campus buildings and meters.');
  assert.equal(requireCampusOrganizationContext({ isLoading: false, isAuthenticated: false }), 'Sign in to initialize Campus Discovery.');
  assert.equal(calls, 1);
  await assert.rejects(() => loadOrganizationBuildings(api, ''), /active organization/);
  assert.equal(calls, 1);
});

test('initialization errors distinguish unauthorized, backend and network failures', () => {
  assert.match(campusApiDiagnostic({ response: { status: 401 } }, '/buildings', 'http://localhost:5001/api/v1'), /Sign in again/);
  assert.match(campusApiDiagnostic({ response: { status: 403 } }, '/buildings', 'http://localhost:5001/api/v1'), /not permitted/);
  assert.match(campusApiDiagnostic({ response: { status: 500, headers: { 'x-request-id': 'req-safe' } } }, '/buildings', 'http://localhost:5001/api/v1'), /HTTP 500\).*request req-safe.*database readiness is a separate check/);
  assert.match(campusApiDiagnostic({ request: {} }, '/buildings', 'http://localhost:5001/api/v1'), /Could not reach http:\/\/localhost:5001\/api\/v1\/buildings/);
});

test('404 diagnostics identify the exact campus request and its registered route path', () => {
  assert.equal(CAMPUS_BUILDINGS_PATH, '/buildings');
  assert.equal(CAMPUS_DISCOVERY_INSPECT_PATH, '/imports/discovery/inspect');
  const apiBase = 'http://localhost:5001/api/v1';
  const buildingsError = campusApiDiagnostic({ response: { status: 404 }, config: { method: 'get', url: '/buildings' } }, CAMPUS_BUILDINGS_PATH, apiBase, 'GET');
  const inspectError = campusApiDiagnostic({ response: { status: 404 }, config: { method: 'post', url: '/imports/discovery/inspect' } }, CAMPUS_DISCOVERY_INSPECT_PATH, apiBase, 'POST');
  assert.match(buildingsError, /GET http:\/\/localhost:5001\/api\/v1\/buildings returned HTTP 404/);
  assert.match(inspectError, /POST http:\/\/localhost:5001\/api\/v1\/imports\/discovery\/inspect returned HTTP 404/);
});

test('invalid backend payloads are reported instead of becoming a blank campus', async () => {
  await assert.rejects(() => loadOrganizationBuildings({ get: async () => ({ data: {} }) }, 'org-1'), /unexpected response/);
});
