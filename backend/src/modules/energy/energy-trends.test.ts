import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../config';
import { getEnergyTrends } from './energy.controller';

async function call(handler: any, req: any) {
  const res: any = {
    statusCode: 200,
    body: null,
    locals: {},
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  await handler(req, res);
  return res;
}

test('trends solar aggregation selects, groups, formats and orders by one hourly/daily bucket', async () => {
  const organization: any = prisma.organization;
  const client: any = prisma;
  const originalFindUnique = organization.findUnique;
  const originalQueryRaw = client.$queryRaw;
  const captured: any[] = [];
  organization.findUnique = async () => ({ timezone: 'Asia/Kolkata' });
  client.$queryRaw = async (query: any) => {
    captured.push(query);
    if (query.text.includes('"SolarReading"')) {
      return [{ timestamp: '2024-01-01', solarKwh: 3.4 }];
    }
    return [{ timestamp: '2024-01-01', consumptionKwh: 10.4, peakKw: 2.25 }];
  };
  try {
    for (const interval of ['hourly', 'daily']) {
      captured.length = 0;
      const response = await call(getEnergyTrends, {
        user: { organizationId: 'org-a' },
        query: { interval, buildingId: 'building-a', dataSource: 'SYNTHETIC_DEMO' },
      });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(Object.keys(response.body), ['trends']);
      assert.deepEqual(response.body.trends, [{
        timestamp: '2024-01-01', consumptionKwh: 10, peakKw: 2.3,
        solarKwh: 3, gridKwh: 7,
      }]);

      const energyQuery = captured.find(query => query.text.includes('"EnergyReading"'));
      assert.ok(energyQuery, 'the main EnergyReading aggregate query should execute');
      assert.match(energyQuery.text, /WITH energy_buckets AS/);
      assert.match(energyQuery.text, /date_trunc\(\$\d+, e\."timestamp" AT TIME ZONE \$\d+\) AS bucket/);
      assert.match(energyQuery.text, /GROUP BY 1/);
      assert.match(energyQuery.text, /SELECT to_char\(bucket, \$\d+\) AS "timestamp", "consumptionKwh", "peakKw"/);
      assert.match(energyQuery.text, /ORDER BY bucket ASC/);
      assert.match(energyQuery.text, /"organizationId" = \$\d+/);
      assert.match(energyQuery.text, /"buildingId" = \$\d+/);
      assert.match(energyQuery.text, /"dataSource" = \$\d+/);
      assert.ok(energyQuery.values.includes(interval === 'hourly' ? 'hour' : 'day'));

      const solarQuery = captured.find(query => query.text.includes('"SolarReading"'));
      assert.ok(solarQuery, 'the solar aggregate query should execute');
      assert.match(solarQuery.text, /WITH solar_buckets AS/);
      assert.match(solarQuery.text, /date_trunc\(\$\d+, s\."timestamp" AT TIME ZONE \$\d+\) AS bucket/);
      assert.match(solarQuery.text, /GROUP BY 1/);
      assert.match(solarQuery.text, /SELECT to_char\(bucket, \$\d+\) AS "timestamp", "solarKwh"/);
      assert.match(solarQuery.text, /ORDER BY bucket ASC/);
      assert.match(solarQuery.text, /s\."organizationId" = \$\d+/);
      assert.match(solarQuery.text, /i\."buildingId" = \$\d+/);
      assert.ok(solarQuery.values.includes(interval === 'hourly' ? 'hour' : 'day'));
    }
  } finally {
    organization.findUnique = originalFindUnique;
    client.$queryRaw = originalQueryRaw;
  }
});
