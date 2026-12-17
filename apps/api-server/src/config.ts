import { resolve } from 'node:path';

/**
 * Server settings, read from environment variables so the server can run
 * in a container or behind a process manager without a config file.
 */
export interface ApiServerConfig {
  /** Interface to listen on. Default 127.0.0.1 (local only). */
  host: string;
  port: number;
  /** Required. Clients send it as `Authorization: Bearer <key>` or `X-API-Key`. */
  apiKeys: string[];
  /** Holds one `.seoproject` SQLite file per crawl plus the job index. */
  dataDir: string;
  /** Crawls that may run at the same time; the rest wait in the queue. */
  maxConcurrentCrawls: number;
  /** Crawls that may wait in the queue; past this, POST /v1/crawls answers 429. */
  maxQueuedCrawls: number;
  /** Upper bound a client may ask for as `maxUrls`. */
  maxUrlsLimit: number;
  /** `maxUrls` used when the client sends none. */
  defaultMaxUrls: number;
  /** Upper bound a client may ask for as `maxConcurrency`. */
  maxConcurrencyLimit: number;
  /** Upper bound a client may ask for as `maxRps`. */
  maxRpsLimit: number;
  /**
   * Let crawls reach private, loopback and other non-public addresses.
   * Off by default: every crawl connection goes through the network guard.
   */
  allowPrivateNetworks: boolean;
  /** Hosts (`host` or `host:port`) the guard lets through even if private. */
  allowedHosts: string[];
  /** Requests each API key may make per minute; 0 = no limit. */
  rateLimitPerMinute: number;
  /** Crawls each API key may start per hour; 0 = no limit. */
  crawlLimitPerHour: number;
}

export class ConfigError extends Error {}

function bool(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false' || raw === 'no')
    return false;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  throw new ConfigError(`${name} must be true or false (got "${env[name]}").`);
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new ConfigError(`${name} must be a whole number of at least ${min} (got "${raw}").`);
  }
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiServerConfig {
  const apiKeys = (env.FREECRAWL_API_KEYS ?? env.FREECRAWL_API_KEY ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
  if (apiKeys.length === 0) {
    throw new ConfigError(
      'Set FREECRAWL_API_KEY (or a comma-separated FREECRAWL_API_KEYS) before starting the API server.',
    );
  }
  const short = apiKeys.find((k) => k.length < 16);
  if (short !== undefined) {
    throw new ConfigError('Each API key must be at least 16 characters long.');
  }

  // Local mode is for one person on their own computer (the web app): no
  // request limits and a much higher page limit. Loopback only.
  const local = bool(env, 'FREECRAWL_API_LOCAL_MODE');
  const host = env.FREECRAWL_API_HOST?.trim() || '127.0.0.1';
  if (local && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new ConfigError('FREECRAWL_API_LOCAL_MODE only works on a loopback address.');
  }

  const maxUrlsLimit = int(env, 'FREECRAWL_API_MAX_URLS_LIMIT', local ? 1_000_000 : 10_000, 1);
  const defaultMaxUrls = Math.min(int(env, 'FREECRAWL_API_DEFAULT_MAX_URLS', 500, 1), maxUrlsLimit);

  return {
    host,
    port: int(env, 'FREECRAWL_API_PORT', 8787, 0),
    apiKeys,
    dataDir: resolve(env.FREECRAWL_API_DATA_DIR?.trim() || './freecrawl-api-data'),
    maxConcurrentCrawls: int(env, 'FREECRAWL_API_MAX_CONCURRENT_CRAWLS', 2, 1),
    maxQueuedCrawls: int(env, 'FREECRAWL_API_MAX_QUEUED_CRAWLS', 20, 0),
    maxUrlsLimit,
    defaultMaxUrls,
    maxConcurrencyLimit: int(env, 'FREECRAWL_API_MAX_CONCURRENCY_LIMIT', 20, 1),
    maxRpsLimit: int(env, 'FREECRAWL_API_MAX_RPS_LIMIT', 20, 1),
    allowPrivateNetworks: bool(env, 'FREECRAWL_API_ALLOW_PRIVATE_NETWORKS'),
    allowedHosts: (env.FREECRAWL_API_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
    rateLimitPerMinute: int(env, 'FREECRAWL_API_RATE_LIMIT_PER_MINUTE', local ? 0 : 120, 0),
    crawlLimitPerHour: int(env, 'FREECRAWL_API_CRAWL_LIMIT_PER_HOUR', local ? 0 : 30, 0),
  };
}
