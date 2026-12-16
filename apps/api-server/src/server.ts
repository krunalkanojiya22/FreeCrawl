import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { exportUrlsToCsv, summarizeIssues } from '@freecrawl/core';
import { resolveUrlCategory, type ProjectDb } from '@freecrawl/db';
import type { ApiServerConfig } from './config.js';
import { parseCrawlRequest, RequestError } from './crawl-request.js';
import { JobLimitError, JobNotFoundError, JobStateError, type JobManager } from './jobs.js';
import { BlockedAddressError, type HostPolicy } from './network-guard.js';
import { RateLimiter } from './rate-limit.js';

const MAX_BODY_BYTES = 64 * 1024;
const LINK_COLUMNS = [
  'from_url',
  'to_url',
  'to_status',
  'anchor',
  'rel',
  'type',
  'target',
  'alt_text',
  'link_position',
  'link_path',
  'link_origin',
] as const;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

type Handler = (ctx: Ctx) => Promise<void>;
interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  /** Which API key made the request (its position in the key list). */
  keyId: string;
}
interface Route {
  method: string;
  pattern: RegExp;
  auth: boolean;
  handler: Handler;
}

/**
 * The REST API on top of the crawl engine. Every route but /health needs
 * an API key. Crawls run in the background (see JobManager); clients start
 * one, poll its status, then read pages, links and issues as JSON or CSV.
 */
export function createApiServer(
  config: ApiServerConfig,
  jobs: JobManager,
  opts: {
    /** Checks start URLs up front so a private address gets a clear 400.
     *  The network guard enforces the same rule on every connection. */
    hostPolicy?: HostPolicy | null;
    /** Clock for the rate limits (tests). */
    now?: () => number;
  } = {},
): Server {
  const keyDigests = config.apiKeys.map(digest);
  const requestLimit = new RateLimiter(config.rateLimitPerMinute, 60_000, opts.now);
  const crawlLimit = new RateLimiter(config.crawlLimitPerHour, 3_600_000, opts.now);

  const routes: Route[] = [
    route('GET', /^\/health$/, false, async ({ res }) => {
      sendJson(res, 200, { ok: true });
    }),

    route('POST', /^\/v1\/crawls$/, true, async ({ req, res, keyId }) => {
      const body = await readJson(req);
      const request = parseCrawlRequest(body, config);
      if (opts.hostPolicy) {
        const target = new URL(request.url);
        const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
        try {
          await opts.hostPolicy.resolve(target.hostname, port);
        } catch (err) {
          if (err instanceof BlockedAddressError) {
            throw new HttpError(400, 'blocked_address', err.message, 'url');
          }
          // A name that does not resolve now is left to the crawl, which
          // reports it as failed; the guard still checks it if it does.
        }
      }
      const allowance = crawlLimit.take(keyId);
      if (!allowance.ok) {
        res.setHeader('Retry-After', String(allowance.retryAfterSec));
        throw new HttpError(
          429,
          'crawl_limit_exceeded',
          `This API key may start ${config.crawlLimitPerHour} crawls per hour. Try again in ${allowance.retryAfterSec} s.`,
        );
      }
      const job = jobs.create(request);
      res.setHeader('Location', `/v1/crawls/${job.id}`);
      sendJson(res, 202, job);
    }),

    route('GET', /^\/v1\/crawls$/, true, async ({ res }) => {
      sendJson(res, 200, { crawls: jobs.list() });
    }),

    route('GET', /^\/v1\/crawls\/([^/]+)$/, true, async ({ res, params }) => {
      const job = jobs.get(params[0]!);
      if (!job) throw notFound(params[0]!);
      sendJson(res, 200, job);
    }),

    route('POST', /^\/v1\/crawls\/([^/]+)\/stop$/, true, async ({ res, params }) => {
      sendJson(res, 202, jobs.stop(params[0]!));
    }),

    route('DELETE', /^\/v1\/crawls\/([^/]+)$/, true, async ({ res, params }) => {
      jobs.delete(params[0]!);
      res.writeHead(204).end();
    }),

    route('GET', /^\/v1\/crawls\/([^/]+)\/pages$/, true, async ({ res, url, params }) => {
      const limit = intParam(url, 'limit', 50, 1, 1000);
      const offset = intParam(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
      let category;
      try {
        category = resolveUrlCategory(url.searchParams.get('category') ?? undefined);
      } catch (err) {
        throw new HttpError(400, 'invalid_request', (err as Error).message, 'category');
      }
      const sortDir = url.searchParams.get('sortDir') === 'desc' ? 'desc' : 'asc';
      const result = await jobs.withDb(params[0]!, (db) =>
        db.queryUrls({
          category,
          search: url.searchParams.get('search') ?? undefined,
          sortBy: url.searchParams.get('sortBy') ?? undefined,
          sortDir,
          limit,
          offset,
        }),
      );
      sendJson(res, 200, { pages: result.rows, total: result.total, limit, offset });
    }),

    route('GET', /^\/v1\/crawls\/([^/]+)\/links$/, true, async ({ res, url, params }) => {
      const scope = scopeParam(url);
      const limit = intParam(url, 'limit', 100, 1, 1000);
      const offset = intParam(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
      const result = await jobs.withDb(params[0]!, (db) => {
        const links: unknown[] = [];
        let index = 0;
        let more = false;
        for (const link of db.iterateLinks(scope)) {
          if (index++ < offset) continue;
          if (links.length === limit) {
            more = true;
            break;
          }
          links.push(link);
        }
        return { links, more };
      });
      sendJson(res, 200, { links: result.links, scope, limit, offset, hasMore: result.more });
    }),

    route('GET', /^\/v1\/crawls\/([^/]+)\/issues$/, true, async ({ res, params }) => {
      const issues = await jobs.withDb(params[0]!, (db) =>
        summarizeIssues(db.getOverviewCounts(), db.getIssueSeverityOverrides()),
      );
      sendJson(res, 200, { issues });
    }),

    route(
      'GET',
      /^\/v1\/crawls\/([^/]+)\/export\/pages\.csv$/,
      true,
      async ({ res, url, params }) => {
        let category;
        try {
          category = resolveUrlCategory(url.searchParams.get('category') ?? undefined);
        } catch (err) {
          throw new HttpError(400, 'invalid_request', (err as Error).message, 'category');
        }
        const dir = await mkdtemp(join(tmpdir(), 'freecrawl-api-'));
        const file = join(dir, 'pages.csv');
        try {
          await jobs.withDb(params[0]!, (db) => exportUrlsToCsv(db, file, { category }));
          res.writeHead(200, csvHeaders(`crawl-${params[0]}-pages.csv`));
          await pipeline(createReadStream(file), res);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ),

    route(
      'GET',
      /^\/v1\/crawls\/([^/]+)\/export\/links\.csv$/,
      true,
      async ({ res, url, params }) => {
        const scope = scopeParam(url);
        await jobs.withDb(params[0]!, async (db: ProjectDb) => {
          res.writeHead(200, csvHeaders(`crawl-${params[0]}-links-${scope}.csv`));
          res.write(LINK_COLUMNS.join(',') + '\n');
          for (const link of db.iterateLinks(scope)) {
            const row = link as unknown as Record<string, unknown>;
            // Wait for the client to take the data, so a large export is
            // not buffered whole in memory.
            if (!res.write(LINK_COLUMNS.map((c) => csvCell(row[c])).join(',') + '\n')) {
              await Promise.race([once(res, 'drain'), once(res, 'close')]);
              if (res.destroyed) return;
            }
          }
          res.end();
        });
      },
    ),
  ];

  return createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy(err instanceof Error ? err : undefined);
        return;
      }
      if (err instanceof HttpError) {
        sendError(res, err.status, err.code, err.message, err.field);
      } else if (err instanceof RequestError) {
        sendError(res, 400, 'invalid_request', err.message, err.field);
      } else if (err instanceof JobNotFoundError) {
        sendError(res, 404, 'not_found', err.message);
      } else if (err instanceof JobStateError) {
        sendError(res, 409, 'conflict', err.message);
      } else if (err instanceof JobLimitError) {
        res.setHeader('Retry-After', '60');
        sendError(res, 429, 'too_many_crawls', err.message);
      } else {
        console.error('[api-server] unexpected error', err);
        sendError(res, 500, 'internal_error', 'Something went wrong on the server.');
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let pathMatched = false;
    for (const r of routes) {
      const m = r.pattern.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      const keyId = r.auth ? authorizedKey(req) : '';
      if (keyId === null) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        throw new HttpError(401, 'unauthorized', 'A valid API key is required.');
      }
      if (r.auth && requestLimit.enabled) {
        const allowance = requestLimit.take(keyId);
        res.setHeader('X-RateLimit-Limit', String(requestLimit.limit));
        res.setHeader('X-RateLimit-Remaining', String(allowance.remaining));
        if (!allowance.ok) {
          res.setHeader('Retry-After', String(allowance.retryAfterSec));
          throw new HttpError(
            429,
            'rate_limited',
            `This API key may make ${requestLimit.limit} requests per minute. Try again in ${allowance.retryAfterSec} s.`,
          );
        }
      }
      let params: string[];
      try {
        params = m.slice(1).map((p) => decodeURIComponent(p));
      } catch {
        throw new HttpError(400, 'invalid_request', 'The address is not valid.');
      }
      await r.handler({ req, res, url, params, keyId });
      return;
    }
    if (pathMatched)
      throw new HttpError(405, 'method_not_allowed', 'This method is not allowed here.');
    throw new HttpError(404, 'not_found', 'No such endpoint.');
  }

  /** The id of the request's API key, or null when it has none that is valid. */
  function authorizedKey(req: IncomingMessage): string | null {
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const raw = req.headers['x-api-key'];
    const key = bearer || (typeof raw === 'string' ? raw.trim() : undefined);
    if (!key) return null;
    // Compare fixed-length digests so the check takes the same time
    // whatever the key's length or how much of it matches.
    const d = digest(key);
    let match: string | null = null;
    keyDigests.forEach((k, i) => {
      if (timingSafeEqual(k, d)) match = `key-${i}`;
    });
    return match;
  }
}

function route(method: string, pattern: RegExp, auth: boolean, handler: Handler): Route {
  return { method, pattern, auth, handler };
}

function digest(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

function notFound(id: string): HttpError {
  return new HttpError(404, 'not_found', `No crawl with id ${id}.`);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'Send the body as application/json.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(
        413,
        'payload_too_large',
        `The body must be under ${MAX_BODY_BYTES} bytes.`,
      );
    }
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'The body is not valid JSON.');
  }
}

function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(
      400,
      'invalid_request',
      `${name} must be a whole number from ${min} to ${max}.`,
      name,
    );
  }
  return n;
}

function scopeParam(url: URL): 'internal' | 'external' {
  const raw = url.searchParams.get('scope') ?? 'internal';
  if (raw !== 'internal' && raw !== 'external') {
    throw new HttpError(400, 'invalid_request', 'scope must be "internal" or "external".', 'scope');
  }
  return raw;
}

function csvHeaders(filename: string): Record<string, string> {
  return {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
  };
}

/** One CSV cell; cells that a spreadsheet would run as a formula are prefixed with '. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  field?: string,
): void {
  sendJson(res, status, { error: { code, message, ...(field ? { field } : {}) } });
}
