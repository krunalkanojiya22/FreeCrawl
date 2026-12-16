/**
 * End-to-end tests: a real API server crawling a small local site served
 * from this process, so no request leaves the machine. The network guard
 * is on, with the test site allowed by host and port; a second local
 * server stands in for an internal service that crawls must not reach.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { JobManager, type JobView } from '../src/jobs.js';
import { HostPolicy, startGuardProxy, type GuardProxy } from '../src/network-guard.js';
import { createApiServer } from '../src/server.js';
import { callApi, listen, type Answer, type Json } from './helpers.js';

// The crawler routes through HTTP(S)_PROXY when set; the fixture site is
// on 127.0.0.1, so talk to it directly.
for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
  delete process.env[name];
}

// Response bodies are checked field by field; a loose type keeps that short.

const KEY = 'test-key-0123456789abcdef';
const AUTH = { Authorization: `Bearer ${KEY}` };

const PAGES: Record<string, { status: number; body: string; delayMs?: number }> = {
  '/': {
    status: 200,
    body: page('Home page of the test site', '<a href="/about">About</a> <a href="/no-title">No title</a> <a href="/missing">Missing</a>'),
  },
  '/about': {
    status: 200,
    body: page('About the test site', '<a href="/">Home</a> <a href="/contact">Contact</a>'),
  },
  '/contact': { status: 200, body: page('Contact the test site', '<a href="/">Home</a>') },
  '/no-title': {
    status: 200,
    body: '<!doctype html><html lang="en"><head></head><body><h1>No title here</h1><a href="/">Home</a></body></html>',
  },
  '/slow': { status: 200, body: page('A slow page', '<a href="/">Home</a>'), delayMs: 3000 },
};
// Filled in once the internal server has a port.
const ATTACK_PAGES: Record<string, (internal: string) => { status: number; body: string; location?: string }> = {
  '/attack': (internal) => ({
    status: 200,
    body: page(
      'Links to an internal service',
      `<a href="${internal}/secret-link">Internal</a> <a href="/attack-redirect">Redirect</a> ` +
        `<a href="http://localhost:${new URL(internal).port}/secret-localhost">Localhost</a>`,
    ),
  }),
  '/attack-redirect': (internal) => ({ status: 302, body: '', location: `${internal}/secret-redirect` }),
};

function page(title: string, links: string): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title} description text"></head><body><h1>${title}</h1><p>${links}</p></body></html>`;
}

let site: Server;
let siteUrl: string;
let internal: Server;
let internalUrl: string;
const internalHits: string[] = [];
let deadUrl: string;
let guard: GuardProxy;
let api: Server;
let apiUrl: string;
let jobs: JobManager;
let dataDir: string;


function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  return callApi(apiUrl, method, path, { ...opts, headers: { ...AUTH, ...opts.headers } });
}

async function waitFor(id: string, done: (j: JobView) => boolean, timeoutMs = 30_000): Promise<JobView> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { json } = await call('GET', `/v1/crawls/${id}`);
    if (done(json)) return json as JobView;
    if (Date.now() > until) throw new Error(`Timed out waiting for crawl ${id}: ${JSON.stringify(json)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  internal = createServer((req, res) => {
    internalHits.push(req.url ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><title>Secret</title></html>');
  });
  internalUrl = await listen(internal);

  const closed = createServer();
  deadUrl = await listen(closed);
  await new Promise((r) => closed.close(r));

  site = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const attack = ATTACK_PAGES[path]?.(internalUrl);
    if (attack) {
      res
        .writeHead(attack.status, {
          'Content-Type': 'text/html; charset=utf-8',
          ...(attack.location ? { Location: attack.location } : {}),
        })
        .end(attack.body);
      return;
    }
    const p = PAGES[path];
    const send = (): void => {
      if (!p) {
        res.writeHead(404, { 'Content-Type': 'text/html' }).end('<html><body>Not found</body></html>');
        return;
      }
      res.writeHead(p.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(p.body);
    };
    if (p?.delayMs) setTimeout(send, p.delayMs);
    else send();
  });
  siteUrl = await listen(site);

  dataDir = mkdtempSync(join(tmpdir(), 'freecrawl-api-test-'));
  const config = loadConfig({
    FREECRAWL_API_KEY: KEY,
    FREECRAWL_API_DATA_DIR: dataDir,
    FREECRAWL_API_MAX_CONCURRENT_CRAWLS: '1',
    FREECRAWL_API_MAX_QUEUED_CRAWLS: '1',
    // The test site and the closed port are on 127.0.0.1, which the guard
    // refuses; allow exactly those two ports, not the internal server's.
    FREECRAWL_API_ALLOWED_HOSTS: `${new URL(siteUrl).host},${new URL(deadUrl).host}`,
    FREECRAWL_API_RATE_LIMIT_PER_MINUTE: '0',
    FREECRAWL_API_CRAWL_LIMIT_PER_HOUR: '0',
  });
  const hostPolicy = new HostPolicy(config.allowedHosts);
  guard = await startGuardProxy(hostPolicy);
  jobs = new JobManager(config.dataDir, config.maxConcurrentCrawls, config.maxQueuedCrawls, {
    guardProxyUrl: guard.url,
  });
  api = createApiServer(config, jobs, { hostPolicy });
  apiUrl = await listen(api);
});

afterAll(async () => {
  await jobs?.shutdown();
  await new Promise((r) => api?.close(r));
  await new Promise((r) => site?.close(r));
  await new Promise((r) => internal?.close(r));
  await guard?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('auth and validation', () => {
  it('answers /health without a key', async () => {
    const res = await call('GET', '/health', { headers: { Authorization: '' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
  });

  it('refuses requests without a valid key', async () => {
    expect((await call('GET', '/v1/crawls', { headers: { Authorization: '' } })).status).toBe(401);
    expect((await call('GET', '/v1/crawls', { headers: { Authorization: 'Bearer wrong-key-0123456789' } })).status).toBe(401);
  });

  it('accepts the key in X-API-Key too', async () => {
    const res = await call('GET', '/v1/crawls', { headers: { Authorization: '', 'X-API-Key': KEY } });
    expect(res.status).toBe(200);
  });

  it('explains a bad crawl request', async () => {
    const res = await call('POST', '/v1/crawls', { body: { url: 'ftp://example.com' } });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatchObject({ code: 'invalid_request', field: 'url' });
  });

  it('refuses a body that is not JSON', async () => {
    const res = await call('POST', '/v1/crawls', { body: undefined, headers: { 'Content-Type': 'text/plain' } });
    expect(res.status).toBe(415);
  });

  it('answers 404 for an unknown crawl and an unknown path', async () => {
    expect((await call('GET', '/v1/crawls/nope')).status).toBe(404);
    expect((await call('GET', '/v1/nothing')).status).toBe(404);
  });
});

describe('a crawl from start to results', () => {
  let id: string;

  it('starts a crawl and returns its id at once', async () => {
    const res = await call('POST', '/v1/crawls', {
      body: { url: `${siteUrl}/`, maxDepth: 3, maxUrls: 50, respectRobotsTxt: false },
    });
    expect(res.status).toBe(202);
    expect(res.json.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(['queued', 'running']).toContain(res.json.status);
    expect(res.headers.get('location')).toBe(`/v1/crawls/${res.json.id}`);
    id = res.json.id;
  });

  it('finishes and reports a summary', async () => {
    const job = await waitFor(id, (j) => j.status !== 'queued' && j.status !== 'running');
    expect(job.status).toBe('completed');
    expect(job.error).toBeNull();
    expect(job.progress?.crawled).toBeGreaterThanOrEqual(5);
    expect(job.summary?.total).toBeGreaterThanOrEqual(5);
    expect(job.startedAt).not.toBeNull();
    expect(job.finishedAt).not.toBeNull();
  });

  it('lists the crawled pages with their SEO fields', async () => {
    const res = await call('GET', `/v1/crawls/${id}/pages?limit=100`);
    expect(res.status).toBe(200);
    const byUrl = new Map<string, Json>(res.json.pages.map((p: Json) => [p.url, p]));
    expect(res.json.total).toBe(res.json.pages.length);
    expect(byUrl.get(`${siteUrl}/about`)).toMatchObject({ statusCode: 200, title: 'About the test site' });
    expect(byUrl.get(`${siteUrl}/missing`)).toMatchObject({ statusCode: 404 });
    expect(byUrl.has(`${siteUrl}/contact`)).toBe(true);
  });

  it('pages through results and filters by category', async () => {
    const first = await call('GET', `/v1/crawls/${id}/pages?limit=2&offset=0&sortBy=url`);
    const second = await call('GET', `/v1/crawls/${id}/pages?limit=2&offset=2&sortBy=url`);
    expect(first.json.pages).toHaveLength(2);
    expect(second.json.pages[0].url).not.toBe(first.json.pages[0].url);

    const errors = await call('GET', `/v1/crawls/${id}/pages?category=status:4xx`);
    expect(errors.json.pages.map((p: Json) => p.url)).toEqual([`${siteUrl}/missing`]);

    const bad = await call('GET', `/v1/crawls/${id}/pages?category=nonsense`);
    expect(bad.status).toBe(400);
  });

  it('reports SEO issues, including the missing title and the 404', async () => {
    const res = await call('GET', `/v1/crawls/${id}/issues`);
    expect(res.status).toBe(200);
    const categories = res.json.issues.map((i: Json) => i.category);
    expect(categories).toContain('issues:title-missing');
    expect(res.json.issues[0]).toHaveProperty('severity');
    expect(res.json.issues[0]).toHaveProperty('advice');

    const missing = await call('GET', `/v1/crawls/${id}/pages?category=issues:title-missing`);
    expect(missing.json.pages.map((p: Json) => p.url)).toContain(`${siteUrl}/no-title`);
  });

  it('lists internal links', async () => {
    const res = await call('GET', `/v1/crawls/${id}/links?scope=internal&limit=1000`);
    expect(res.status).toBe(200);
    expect(res.json.hasMore).toBe(false);
    const pairs = res.json.links.map((l: Json) => `${l.from_url} -> ${l.to_url}`);
    expect(pairs).toContain(`${siteUrl}/ -> ${siteUrl}/about`);
    const toMissing = res.json.links.find((l: Json) => l.to_url === `${siteUrl}/missing`);
    expect(toMissing.to_status).toBe(404);

    const paged = await call('GET', `/v1/crawls/${id}/links?scope=internal&limit=1`);
    expect(paged.json.links).toHaveLength(1);
    expect(paged.json.hasMore).toBe(true);
  });

  it('exports pages and links as CSV', async () => {
    const pages = await call('GET', `/v1/crawls/${id}/export/pages.csv`);
    expect(pages.status).toBe(200);
    expect(pages.headers.get('content-type')).toMatch(/text\/csv/);
    expect(pages.text).toContain(`${siteUrl}/about`);
    expect(pages.text.trim().split('\n').length).toBeGreaterThanOrEqual(6);

    const links = await call('GET', `/v1/crawls/${id}/export/links.csv?scope=internal`);
    expect(links.status).toBe(200);
    expect(links.text.split('\n')[0]).toBe(
      'from_url,to_url,to_status,anchor,rel,type,target,alt_text,link_position,link_path,link_origin',
    );
    expect(links.text).toContain(`${siteUrl}/,${siteUrl}/about,200,About`);
  });

  it('keeps finished crawls after a restart', async () => {
    const reloaded = new JobManager(dataDir, 1, 1);
    expect(reloaded.get(id)?.status).toBe('completed');
    const total = await reloaded.withDb(id, (db) => db.getSummary().total);
    expect(total).toBeGreaterThanOrEqual(5);
  });
});

describe('the crawl limit', () => {
  it('queues past the limit, answers 429 when the queue is full, and stops on request', async () => {
    await jobs.idle();
    const body = { url: `${siteUrl}/slow`, maxDepth: 0, respectRobotsTxt: false };
    const first = await call('POST', '/v1/crawls', { body });
    const second = await call('POST', '/v1/crawls', { body });
    const third = await call('POST', '/v1/crawls', { body });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.json.status).toBe('queued');
    expect(third.status).toBe(429);
    expect(third.json.error.code).toBe('too_many_crawls');
    expect(third.headers.get('retry-after')).toBe('60');

    // A queued crawl has no results yet, and can be cancelled.
    expect((await call('GET', `/v1/crawls/${second.json.id}/pages`)).status).toBe(409);
    const cancelled = await call('POST', `/v1/crawls/${second.json.id}/stop`);
    expect(cancelled.json.status).toBe('cancelled');

    // A running crawl can be stopped; it cannot be deleted while it runs.
    await waitFor(first.json.id, (j) => j.status === 'running');
    expect((await call('DELETE', `/v1/crawls/${first.json.id}`)).status).toBe(409);
    await call('POST', `/v1/crawls/${first.json.id}/stop`);
    const stopped = await waitFor(first.json.id, (j) => j.status !== 'running');
    expect(stopped.status).toBe('stopped');

    // Finished crawls can be deleted.
    expect((await call('DELETE', `/v1/crawls/${first.json.id}`)).status).toBe(204);
    expect((await call('GET', `/v1/crawls/${first.json.id}`)).status).toBe(404);
  });

  it('marks a crawl whose site does not answer as failed', async () => {
    // deadUrl is a port that was free a moment ago, so it refuses connections.
    const res = await call('POST', '/v1/crawls', { body: { url: `${deadUrl}/` } });
    const job = await waitFor(res.json.id, (j) => j.status !== 'queued' && j.status !== 'running', 60_000);
    expect(job.status).toBe('failed');
    expect(job.error).toEqual(expect.any(String));
    expect(job.progress?.crawled).toBe(0);
  }, 70_000);
});

describe('the network guard', () => {
  it('refuses a start URL on a private or internal address', async () => {
    for (const url of [
      `${internalUrl}/`,
      `http://localhost:${new URL(internalUrl).port}/`,
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
    ]) {
      const res = await call('POST', '/v1/crawls', { body: { url } });
      expect(res.status, url).toBe(400);
      expect(res.json.error).toMatchObject({ code: 'blocked_address', field: 'url' });
    }
  });

  it('stops a crawl from reaching an internal service through links or redirects', async () => {
    await jobs.idle();
    const before = guard.blockedCount;
    const res = await call('POST', '/v1/crawls', {
      body: { url: `${siteUrl}/attack`, crawlExternal: true, respectRobotsTxt: false, maxDepth: 3 },
    });
    expect(res.status).toBe(202);
    const job = await waitFor(res.json.id, (j) => j.status !== 'queued' && j.status !== 'running');
    expect(job.status).toBe('completed');

    // The internal server was never contacted, and the guard says why.
    expect(internalHits).toEqual([]);
    expect(guard.blockedCount).toBeGreaterThan(before);

    // The crawl still lists the links, as pages it could not fetch.
    const pages = await call('GET', `/v1/crawls/${job.id}/pages?limit=100`);
    const urls = pages.json.pages.map((p: Json) => p.url);
    expect(urls).toContain(`${siteUrl}/attack`);
  });
});
