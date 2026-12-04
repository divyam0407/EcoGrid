import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundedAnalyticsCache, cacheAnalytics } from './analytics-cache';

const entry = (body: unknown, expiresAt = Date.now() + 1000) => ({ status: 200, body, etag: 'test', expiresAt, bytes: Buffer.byteLength(JSON.stringify(body)) });

test('analytics response cache remains bounded and expires stale values', async () => {
  const cache = new BoundedAnalyticsCache();
  for (let i = 0; i < 40; i++) await cache.compute(`org:${i}`, async () => entry({ value: i }));
  assert.ok(cache.size <= 32);
  assert.ok(cache.byteSize <= 8 * 1024 * 1024);
  await cache.compute('expired', async () => entry({ value: 1 }, Date.now() - 1));
  assert.equal(cache.get('expired'), undefined);
});

test('repeated and concurrent summary/trends-style requests coalesce and support 304', async (t) => {
  const cache = new BoundedAnalyticsCache();
  let summaryComputes = 0;
  let trendComputes = 0;
  const summaryMiddleware = cacheAnalytics(10_000, cache);
  const trendsMiddleware = cacheAnalytics(10_000, cache);
  const invoke = (path: string, query: Record<string, string>, ifNoneMatch?: string, organizationId = 'memory-test-org') => new Promise<{ status: number; body?: any; headers: Record<string, string> }>((resolve) => {
    const headers: Record<string, string> = {};
    const response: any = {
      statusCode: 200,
      setHeader: (key: string, value: string) => { headers[key.toLowerCase()] = value; },
      getHeader: (key: string) => headers[key.toLowerCase()],
      status(code: number) { this.statusCode = code; return this; },
      end() { resolve({ status: this.statusCode, headers }); return this; },
      json(body: any) { resolve({ status: this.statusCode, body, headers }); return this; },
      on() { return this; },
    };
    const request: any = { method: 'GET', path, baseUrl: '/api/energy', query, user: { organizationId }, headers: { 'if-none-match': ifNoneMatch } };
    Object.defineProperty(request, 'fresh', { get: () => Boolean(ifNoneMatch && ifNoneMatch === response.getHeader('ETag')) });
    const middleware = path.endsWith('summary') ? summaryMiddleware : trendsMiddleware;
    void middleware(request, response, () => {
      if (path.endsWith('summary')) {
        summaryComputes++;
        setTimeout(() => response.json({ total: 42, samples: Array.from({ length: 100 }, (_, i) => i) }), 15);
      } else {
        trendComputes++;
        setTimeout(() => response.json({ trends: Array.from({ length: 1500 }, (_, i) => ({ day: i, kwh: i / 3 })) }), 15);
      }
    });
  });
  const memoryBefore = process.memoryUsage().heapUsed;
  const concurrent = await Promise.all(Array.from({ length: 12 }, () => invoke('/summary', { days: 'all' })));
  assert.ok(concurrent.every(response => response.status === 200));
  assert.equal(summaryComputes, 1);
  await invoke('/summary', { days: 'all' }, undefined, 'other-test-org');
  assert.equal(summaryComputes, 2);
  const firstTrend = await invoke('/trends', { interval: 'daily' });
  const etag = firstTrend.headers.etag;
  assert.ok(etag);
  assert.equal(firstTrend.body.trends.length, 1500);
  assert.equal((await invoke('/trends', { interval: 'daily' }, etag)).status, 304);
  for (let i = 0; i < 100; i++) {
    const [summary, trends] = await Promise.all([invoke('/summary', { days: 'all' }), invoke('/trends', { interval: 'daily' })]);
    assert.equal(summary.status, 200); assert.equal(trends.status, 200);
  }
  const memoryAfter = process.memoryUsage().heapUsed;
  t.diagnostic(`mock analytics smoke: heap delta ${memoryAfter - memoryBefore} bytes; cache ${cache.size} entries / ${cache.byteSize} bytes after 100 repeated request pairs`);
  assert.equal(summaryComputes, 2);
  assert.equal(trendComputes, 1);
  assert.ok(cache.size <= 32);
  assert.ok(cache.byteSize <= 8 * 1024 * 1024);
  // This is a smoke assertion, not a heap benchmark: allow normal V8 noise.
  assert.ok(memoryAfter - memoryBefore < 64 * 1024 * 1024);
});
