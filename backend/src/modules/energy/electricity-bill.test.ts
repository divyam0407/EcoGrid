import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../config';
import { createElectricityBill, getElectricityBills, getEnergySummary } from './energy.controller';

async function call(handler: any, req: any) {
  const res: any = { statusCode: 200, body: null, locals: {}, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
  await handler(req, res); return res;
}

test('bill-list query is scoped to the authenticated organization', async () => {
  const delegate: any = prisma.electricityBillReconciliation;
  const original = delegate.findMany;
  let query: any;
  delegate.findMany = async (args: any) => { query = args; return []; };
  try {
    const response = await call(getElectricityBills, { user: { organizationId: 'org-a' } });
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    assert.deepEqual(query.where, { organizationId: 'org-a' });
  } finally { delegate.findMany = original; }
});

test('bill creation uses authenticated tenant and local date-only billing boundaries', async () => {
  const delegate: any = prisma.electricityBillReconciliation;
  const organization: any = prisma.organization;
  const originalCreate = delegate.create; const originalFind = organization.findUnique;
  let saved: any;
  delegate.create = async (args: any) => { saved = args.data; return { id: 'bill-1', ...args.data }; };
  organization.findUnique = async () => ({ timezone: 'Asia/Kolkata' });
  try {
    const response = await call(createElectricityBill, { user: { organizationId: 'org-a' }, body: { organizationId: 'org-b', billingPeriodStart: '2024-01-01', billingPeriodEnd: '2024-01-31', actualBillAmount: 1200, currency: 'INR', actualEnergy: 500, actualEnergyUnit: 'KWH' } });
    assert.equal(response.statusCode, 201);
    assert.equal(saved.organizationId, 'org-a');
    assert.equal(saved.billingPeriodStart.toISOString(), '2023-12-31T18:30:00.000Z');
    assert.equal(saved.billingPeriodEnd.toISOString(), '2024-01-31T18:29:59.999Z');
  } finally { delegate.create = originalCreate; organization.findUnique = originalFind; }
});

test('dashboard summary returns integrated meter-cycle charges and organization-scoped bill comparisons', async () => {
  const now = new Date();
  const organization: any = prisma.organization;
  const meter: any = prisma.meter;
  const building: any = prisma.building;
  const bills: any = prisma.electricityBillReconciliation;
  const tariffs: any = prisma.electricityTariff;
  const readings: any = prisma.energyReading;
  const anomalies: any = prisma.anomaly;
  const recommendations: any = prisma.recommendation;
  const client: any = prisma;
  const originals = {
    organization: organization.findUnique, meter: meter.findMany, building: building.findMany,
    bills: bills.findMany, tariffs: tariffs.findMany, readings: readings.findMany,
    anomalies: anomalies.count, recommendations: recommendations.aggregate, queryRaw: client.$queryRaw,
  };
  let queryRawCalls = 0;
  let readingCalls = 0;
  let actualBillQuery: any;
  client.$queryRaw = async () => {
    queryRawCalls++;
    return queryRawCalls === 1
      ? [{ rowCount: 1, totalKwh: 10, peakKw: 10, firstTimestamp: now, lastTimestamp: now }]
      : [{ totalSolarKwh: 0 }];
  };
  organization.findUnique = async () => ({ currency: 'INR', timezone: 'Asia/Kolkata' });
  meter.findMany = async () => [{ id: 'meter-a', meterName: 'Main meter', meterType: 'MAIN' }];
  building.findMany = async () => [{ id: 'building-a', name: 'Test building' }];
  bills.findMany = async (args: any) => { actualBillQuery = args; return []; };
  tariffs.findMany = async () => [{ id: 'tariff-a', tariffName: 'Test flat rate', tariffType: 'FLAT', status: 'ACTIVE', currency: 'INR', energyUnit: 'KWH', pricePerKwh: 5, effectiveFrom: new Date(0), effectiveTo: null, periods: [], components: [] }];
  readings.findMany = async () => readingCalls++ === 0 ? [{ id: 'reading-a', timestamp: now, consumptionKwh: 10, powerKw: 10, intervalMinutes: 60, dataSource: 'TEST', meterId: 'meter-a', buildingId: 'building-a' }] : [];
  anomalies.count = async () => 0;
  recommendations.aggregate = async () => ({ _sum: { estimatedCostSaving: 0 }, _count: 0 });
  try {
    const response = await call(getEnergySummary, { user: { organizationId: 'org-a' }, query: { days: '30' } });
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    assert.equal(actualBillQuery.where.organizationId, 'org-a');
    assert.equal(response.body.costCalculation.cycleBreakdown.length, 1);
    assert.equal(response.body.costCalculation.cycleBreakdown[0].meterId, 'meter-a');
    assert.equal(response.body.costCalculation.cycleBreakdown[0].energyCharge, 50);
    assert.equal(response.body.costCalculation.cycleBreakdown[0].status, 'PARTIAL_ESTIMATE');
    assert.equal(response.body.costCalculation.actualBillComparison.status, 'NOT_PROVIDED');
  } finally {
    organization.findUnique = originals.organization; meter.findMany = originals.meter;
    building.findMany = originals.building; bills.findMany = originals.bills;
    tariffs.findMany = originals.tariffs; readings.findMany = originals.readings;
    anomalies.count = originals.anomalies; recommendations.aggregate = originals.recommendations;
    client.$queryRaw = originals.queryRaw;
  }
});
