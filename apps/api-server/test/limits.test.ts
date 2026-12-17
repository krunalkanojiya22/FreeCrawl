/**
 * Per-key request and crawl limits, with a clock the tests move by hand.
 * The one crawl target is a small site on 127.0.0.1; the guard is off here
 * because these tests are about the limits, not the network rules.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { JobManager } from '../src/jobs.js';
import { RateLimiter } from '../src/rate-limit.js';
import { createApiServer } from '../src/server.js';
import { callApi, listen } from './helpers.js';

for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
  delete process.env[name];
}

const KEY_A = 'key-a-0123456789abcdef';
const KEY_B = 'key-b-0123456789abcdef';
const as = (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` });

describe('RateLimiter', () => {
  it('allows the limit, refuses the next, and refills over time', () => {
    let t = 0;
    const limiter = new RateLimiter(3, 60_000, () => t);
    expect([1, 2, 3].map(() => limiter.take('k').ok)).toEqual([true, true, true]);
    const refused = limiter.take('k');
    expect(refused).toEqual({ ok: false, remaining: 0, retryAfterSec: 20 });
    t += 20_000;
    expect(limiter.take('k').ok).toBe(true);
    expect(limiter.take('other').remaining).toBe(2);
  });

  it('does nothing when the limit is 0', () => {
    const limiter = new RateLimiter(0, 60_000);
    expect(limiter.enabled).toBe(false);
    for (let i = 0; i < 1000; i++) expect(limiter.take('k').ok).toBe(true);
  });
});

describe('limits on the API', () => {
  let site: Server;
  let siteUrl: string;
  let api: Server;
  let apiUrl: string;
  let jobs: JobManager;
  let dataDir: string;
  let now = 1_000_000;

  beforeAll(async () => {
    site = createServer((_req, res) =>
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><title>Hi</title></html>'),
    );
    siteUrl = await listen(site);
    dataDir = mkdtempSync(join(tmpdir(), 'freecrawl-limits-'));
    const config = loadConfig({
      FREECRAWL_API_KEYS: `${KEY_A},${KEY_B}`,
      FREECRAWL_API_DATA_DIR: dataDir,
      FREECRAWL_API_MAX_QUEUED_CRAWLS: '50',
      FREECRAWL_API_RATE_LIMIT_PER_MINUTE: '5',
      FREECRAWL_API_CRAWL_LIMIT_PER_HOUR: '2',
      FREECRAWL_API_ALLOW_PRIVATE_NETWORKS: 'true',
    });
    expect(config.rateLimitPerMinute).toBe(5);
    expect(config.crawlLimitPerHour).toBe(2);
    jobs = new JobManager(config.dataDir, config.maxConcurrentCrawls, config.maxQueuedCrawls);
    api = createApiServer(config, jobs, { now: () => now });
    apiUrl = await listen(api);
  });

  afterAll(async () => {
    await jobs?.shutdown();
    await new Promise((r) => api?.close(r));
    await new Promise((r) => site?.close(r));
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('limits requests per minute for each key on its own', async () => {
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await callApi(apiUrl, 'GET', '/v1/crawls', { headers: as(KEY_A) });
      seen.push(res.status);
      expect(res.headers.get('x-ratelimit-limit')).toBe('5');
      expect(res.headers.get('x-ratelimit-remaining')).toBe(String(4 - i));
    }
    expect(seen).toEqual([200, 200, 200, 200, 200]);

    const over = await callApi(apiUrl, 'GET', '/v1/crawls', { headers: as(KEY_A) });
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe('rate_limited');
    expect(over.headers.get('retry-after')).toBe('12');

    // The other key has its own allowance, and /health is never counted.
    expect((await callApi(apiUrl, 'GET', '/v1/crawls', { headers: as(KEY_B) })).status).toBe(200);
    expect((await callApi(apiUrl, 'GET', '/health')).status).toBe(200);

    // A minute later the first key is back to full.
    now += 60_000;
    expect((await callApi(apiUrl, 'GET', '/v1/crawls', { headers: as(KEY_A) })).status).toBe(200);
  });

  it('limits crawls started per hour for each key', async () => {
    now += 60_000;
    const start = (key: string): ReturnType<typeof callApi> =>
      callApi(apiUrl, 'POST', '/v1/crawls', {
        headers: as(key),
        body: { url: `${siteUrl}/`, maxUrls: 1, respectRobotsTxt: false },
      });
    expect((await start(KEY_A)).status).toBe(202);
    expect((await start(KEY_A)).status).toBe(202);
    const over = await start(KEY_A);
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe('crawl_limit_exceeded');
    expect(Number(over.headers.get('retry-after'))).toBe(1800);

    // A request the API refuses for another reason does not use up a crawl.
    now += 60_000;
    const bad = await callApi(apiUrl, 'POST', '/v1/crawls', { headers: as(KEY_B), body: { url: 'ftp://x' } });
    expect(bad.status).toBe(400);
    expect((await start(KEY_B)).status).toBe(202);
    expect((await start(KEY_B)).status).toBe(202);

    // Half an hour on, key A may start one more.
    now += 30 * 60_000;
    expect((await start(KEY_A)).status).toBe(202);
    await jobs.idle();
  });
});

describe('local mode', () => {
  const env = { FREECRAWL_API_KEY: 'k'.repeat(32), FREECRAWL_API_LOCAL_MODE: 'true' };

  it('turns the rate limits off and raises the page limit', () => {
    const config = loadConfig(env);
    expect(config.rateLimitPerMinute).toBe(0);
    expect(config.crawlLimitPerHour).toBe(0);
    expect(config.maxUrlsLimit).toBe(1_000_000);
  });

  it('refuses to listen beyond this computer', () => {
    expect(() => loadConfig({ ...env, FREECRAWL_API_HOST: '0.0.0.0' })).toThrow(/loopback/);
  });
});
