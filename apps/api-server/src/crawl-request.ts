import { DEFAULT_CRAWL_CONFIG, type CrawlConfig, type CrawlScope } from '@freecrawl/shared-types';
import type { ApiServerConfig } from './config.js';

/** A client's crawl request, checked and filled with defaults. */
export interface CrawlRequest {
  url: string;
  maxDepth: number;
  maxUrls: number;
  maxConcurrency: number;
  maxRps: number;
  respectRobotsTxt: boolean;
  crawlExternal: boolean;
  scope: CrawlScope;
  includePatterns: string[];
  excludePatterns: string[];
  userAgent: string | null;
}

/** A 400 answer: `field` names the part of the body that is wrong. */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

const SCOPES: readonly CrawlScope[] = ['subdomain', 'subfolder', 'all-subdomains', 'exact-url'];
const ALLOWED_FIELDS = new Set([
  'url',
  'maxDepth',
  'maxUrls',
  'maxConcurrency',
  'maxRps',
  'respectRobotsTxt',
  'crawlExternal',
  'scope',
  'includePatterns',
  'excludePatterns',
  'userAgent',
]);
const MAX_PATTERNS = 50;
const MAX_PATTERN_LENGTH = 500;

function intField(
  body: Record<string, unknown>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const v = body[name];
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new RequestError(`${name} must be a whole number from ${min} to ${max}.`, name);
  }
  return v;
}

function boolField(body: Record<string, unknown>, name: string, fallback: boolean): boolean {
  const v = body[name];
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw new RequestError(`${name} must be true or false.`, name);
  return v;
}

function patternsField(body: Record<string, unknown>, name: string): string[] {
  const v = body[name];
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_PATTERNS) {
    throw new RequestError(
      `${name} must be a list of at most ${MAX_PATTERNS} regular expressions.`,
      name,
    );
  }
  return v.map((p, i) => {
    if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATTERN_LENGTH) {
      throw new RequestError(
        `${name}[${i}] must be a regular expression of 1 to ${MAX_PATTERN_LENGTH} characters.`,
        name,
      );
    }
    try {
      new RegExp(p);
    } catch {
      throw new RequestError(`${name}[${i}] is not a valid regular expression.`, name);
    }
    return p;
  });
}

/** Checks a POST /v1/crawls body against the server's limits. */
export function parseCrawlRequest(body: unknown, limits: ApiServerConfig): CrawlRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError('The request body must be a JSON object.');
  }
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!ALLOWED_FIELDS.has(key)) throw new RequestError(`Unknown field "${key}".`, key);
  }

  if (typeof b.url !== 'string' || b.url.trim() === '') {
    throw new RequestError('url is required.', 'url');
  }
  let parsed: URL;
  try {
    parsed = new URL(b.url.trim());
  } catch {
    throw new RequestError('url must be an absolute http or https URL.', 'url');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RequestError('url must be an absolute http or https URL.', 'url');
  }
  if (parsed.username || parsed.password) {
    throw new RequestError('url must not contain a user name or password.', 'url');
  }

  const scope = b.scope === undefined ? DEFAULT_CRAWL_CONFIG.scope : b.scope;
  if (typeof scope !== 'string' || !SCOPES.includes(scope as CrawlScope)) {
    throw new RequestError(`scope must be one of: ${SCOPES.join(', ')}.`, 'scope');
  }

  let userAgent: string | null = null;
  if (b.userAgent !== undefined) {
    if (
      typeof b.userAgent !== 'string' ||
      b.userAgent.trim() === '' ||
      b.userAgent.length > 300 ||
      /[\r\n]/.test(b.userAgent)
    ) {
      throw new RequestError('userAgent must be one line of 1 to 300 characters.', 'userAgent');
    }
    userAgent = b.userAgent.trim();
  }

  return {
    url: parsed.toString(),
    maxDepth: intField(b, 'maxDepth', DEFAULT_CRAWL_CONFIG.maxDepth, 0, 100),
    maxUrls: intField(b, 'maxUrls', limits.defaultMaxUrls, 1, limits.maxUrlsLimit),
    maxConcurrency: intField(
      b,
      'maxConcurrency',
      Math.min(5, limits.maxConcurrencyLimit),
      1,
      limits.maxConcurrencyLimit,
    ),
    maxRps: intField(b, 'maxRps', Math.min(5, limits.maxRpsLimit), 1, limits.maxRpsLimit),
    respectRobotsTxt: boolField(b, 'respectRobotsTxt', true),
    crawlExternal: boolField(b, 'crawlExternal', false),
    scope: scope as CrawlScope,
    includePatterns: patternsField(b, 'includePatterns'),
    excludePatterns: patternsField(b, 'excludePatterns'),
    userAgent,
  };
}

/**
 * The crawler settings for a request: FreeCrawl's defaults with the
 * request's values on top. Things a shared server should not do on a
 * client's behalf stay off — JS rendering (needs a local browser), page
 * body snapshots beyond the default, proxies, logins and webhooks.
 * With `guardProxyUrl`, the crawl's connections all go through the
 * network guard (see network-guard.ts).
 */
export function toCrawlConfig(
  req: CrawlRequest,
  opts: {
    /** The network guard's proxy; every crawl connection goes through it. */
    guardProxyUrl?: string;
  } = {},
): CrawlConfig {
  const guarded = Boolean(opts.guardProxyUrl);
  return {
    ...DEFAULT_CRAWL_CONFIG,
    mode: 'spider',
    urlList: [],
    startUrl: req.url,
    scope: req.scope,
    maxDepth: req.maxDepth,
    maxUrls: req.maxUrls,
    maxConcurrency: req.maxConcurrency,
    maxRps: req.maxRps,
    respectRobotsTxt: req.respectRobotsTxt,
    crawlExternal: req.crawlExternal,
    includePatterns: req.includePatterns,
    excludePatterns: req.excludePatterns,
    userAgent: req.userAgent ?? DEFAULT_CRAWL_CONFIG.userAgent,
    renderingMode: 'text',
    proxyProfiles: [],
    proxyProfileActive: '',
    webhookUrl: '',
    proxyUrl: opts.guardProxyUrl ?? '',
    // The certificate probe opens its own TLS connections outside the
    // proxy, so it would get past the network guard.
    ...(guarded ? { probeTlsCerts: false } : {}),
    // A server has nobody to press Resume, so when a site stops answering
    // its remaining pages are marked failed and the crawl finishes,
    // instead of pausing and holding a crawl slot forever.
    pauseOnHostUnresponsive: false,
  };
}
