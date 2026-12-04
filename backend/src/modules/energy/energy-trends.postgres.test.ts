import assert from 'node:assert/strict';
import { test } from 'node:test';
import dotenv from 'dotenv';
import path from 'path';

const enabled = process.env.RUN_TRENDS_PG_INTEGRATION === '1';

test('hourly and daily trends SQL executes against guarded PostgreSQL data', { skip: !enabled }, async () => {
  dotenv.config({ path: path.resolve(__dirname, '../../..', '.env') });
  const rawUrl = process.env.DATABASE_URL;
  assert.ok(rawUrl, 'DATABASE_URL must be configured locally');
  const url = new URL(rawUrl!);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(url.hostname), 'integration test permits only local PostgreSQL');
  const configuredDatabase = url.pathname.replace(/^\//, '');
  assert.ok(['ecogrid_db', 'ecogrid_demo'].includes(configuredDatabase), 'integration test refuses non-demo and protected databases');
  url.pathname = '/ecogrid_demo';
  process.env.DATABASE_URL = url.toString();

  const { prisma } = await import('../../config');
  const { getEnergyTrends } = await import('./energy.controller');
  const identity = await prisma.$queryRaw<Array<{ databaseName: string }>>`SELECT current_database() AS "databaseName"`;
  assert.equal(identity[0]?.databaseName, 'ecogrid_demo', 'query target must be ecogrid_demo');

  try {
    const sample = await prisma.$queryRaw<Array<{ organizationId: string; buildingId: string }>>`
      SELECT "organizationId", "buildingId"
      FROM "EnergyReading"
      GROUP BY "organizationId", "buildingId"
      ORDER BY COUNT(*) DESC
      LIMIT 1
    `;
    assert.ok(sample.length, 'ecogrid_demo must contain an existing energy dataset');
    const { organizationId, buildingId } = sample[0];
    const response = async (interval: 'hourly' | 'daily') => {
      const res: any = { statusCode: 200, body: null, locals: {}, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
      await getEnergyTrends({ user: { organizationId }, query: { interval, buildingId, dataSource: 'all' } } as any, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.trends));
      return res.body.trends as Array<{ timestamp: string }>;
    };

    for (const [interval, pattern] of [['hourly', /^\d{4}-\d\d-\d\dT\d\d:00:00$/], ['daily', /^\d{4}-\d\d-\d\d$/]] as const) {
      const trends = await response(interval);
      const timestamps = trends.map(row => row.timestamp);
      assert.ok(timestamps.every(timestamp => pattern.test(timestamp)), `${interval} buckets must retain their expected timestamp format`);
      assert.deepEqual(timestamps, [...timestamps].sort(), `${interval} bucket timestamps must be ordered`);
      assert.equal(new Set(timestamps).size, timestamps.length, `${interval} query must return one result per bucket`);
    }
  } finally {
    await prisma.$disconnect();
  }
});
