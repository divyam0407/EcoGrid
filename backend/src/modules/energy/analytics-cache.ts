import { createHash } from 'crypto';
import { NextFunction, Request, Response } from 'express';

type CacheEntry = { status: number; body: unknown; etag: string; expiresAt: number; bytes: number };
const MAX_ENTRIES = 32;
const MAX_BYTES = 8 * 1024 * 1024;
const TTL_MS = 20_000;
const MAX_IN_FLIGHT = 64;

/** Small process-local response cache. Keys always include the authenticated organization. */
export class BoundedAnalyticsCache {
  private entries = new Map<string, CacheEntry>();
  private bytes = 0;
  private flights = new Map<string, Promise<CacheEntry>>();

  get size() { this.pruneExpired(); return this.entries.size; }
  get byteSize() { this.pruneExpired(); return this.bytes; }

  private pruneExpired(now = Date.now()) {
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.remove(key);
  }
  private remove(key: string) { const entry = this.entries.get(key); if (entry) this.bytes -= entry.bytes; this.entries.delete(key); }
  get(key: string): CacheEntry | undefined {
    this.pruneExpired();
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key); this.entries.set(key, entry);
    return entry;
  }
  async compute(key: string, producer: () => Promise<CacheEntry>): Promise<CacheEntry> {
    const hit = this.get(key); if (hit) return hit;
    const pending = this.flights.get(key); if (pending) return pending;
    const flight = producer().then((entry) => {
      if (entry.bytes <= MAX_BYTES) {
        this.remove(key); this.entries.set(key, entry); this.bytes += entry.bytes;
        while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_BYTES) this.remove(this.entries.keys().next().value as string);
      }
      return entry;
    }).finally(() => this.flights.delete(key));
    this.flights.set(key, flight);
    return flight;
  }
}

export const analyticsResponseCache = new BoundedAnalyticsCache();
const analyticsCounters = new Map<string, number>();

function sendEntry(req: Request, res: Response, entry: CacheEntry, cacheHit: boolean) {
  res.setHeader('ETag', entry.etag);
  res.setHeader('Cache-Control', 'private, max-age=20');
  res.setHeader('X-Analytics-Cache', cacheHit ? 'HIT' : 'MISS');
  if (req.fresh) return res.status(304).end();
  return res.status(entry.status).json(entry.body);
}

export function cacheAnalytics(ttlMs = TTL_MS, cache = analyticsResponseCache) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const organizationId = req.user?.organizationId;
    if (req.method !== 'GET' || !organizationId) return next();
    const normalizedQuery = new URLSearchParams();
    for (const [name, value] of Object.entries(req.query).sort(([a], [b]) => a.localeCompare(b))) {
      if (Array.isArray(value)) for (const item of value) normalizedQuery.append(name, String(item));
      else normalizedQuery.append(name, String(value));
    }
    const key = `${organizationId}:${req.baseUrl}${req.path}?${normalizedQuery.toString()}`;
    const startedAt = Date.now();
    try {
      const hit = cache.get(key);
      if (hit) return sendEntry(req, res, hit, true);
      const pending = analyticsFlights.get(key);
      if (pending) return sendEntry(req, res, await pending, true);
      // Avoid retaining arbitrary numbers of distinct tenant/filter requests.
      if (analyticsFlights.size >= MAX_IN_FLIGHT) return next();

      let resolveFlight!: (entry: CacheEntry) => void;
      const flight = new Promise<CacheEntry>((resolve) => { resolveFlight = resolve; });
      analyticsFlights.set(key, flight);
      const originalJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        const serialized = JSON.stringify(body);
        const bytes = Buffer.byteLength(serialized);
        const etag = `W/"${createHash('sha1').update(serialized).digest('base64url')}"`;
        const entry: CacheEntry = { status: res.statusCode, body, etag, expiresAt: Date.now() + ttlMs, bytes };
        resolveFlight(entry); analyticsFlights.delete(key);
        if (res.statusCode < 400 && bytes <= MAX_BYTES) void cache.compute(key, async () => entry);
        const durationMs = Date.now() - startedAt;
        const counterKey = req.path;
        const count = (analyticsCounters.get(counterKey) || 0) + 1; analyticsCounters.set(counterKey, count);
        if (durationMs >= 2000 || count % 20 === 0) {
          const memory = process.memoryUsage();
          const returnedRows = Number(res.locals.analyticsRows ?? (Array.isArray((body as any)?.trends) ? (body as any).trends.length : Array.isArray((body as any)?.comparison) ? (body as any).comparison.length : 0));
          process.stdout.write(`${JSON.stringify({ level: 'info', event: 'analytics_memory', endpoint: req.path, durationMs, returnedRows, rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, externalBytes: memory.external })}\n`);
        }
        res.setHeader('ETag', etag); res.setHeader('Cache-Control', 'private, max-age=20'); res.setHeader('X-Analytics-Cache', 'MISS');
        if (req.fresh) return res.status(304).end();
        return originalJson(body);
      }) as Response['json'];
      res.on('close', () => { if (analyticsFlights.get(key) === flight) { analyticsFlights.delete(key); resolveFlight({ status: 500, body: { error: 'Analytics request ended before a response was generated.' }, etag: '', expiresAt: 0, bytes: 0 }); } });
      next();
    } catch { next(); }
  };
}

const analyticsFlights = new Map<string, Promise<CacheEntry>>();

