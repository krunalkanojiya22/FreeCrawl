import { describe, expect, it } from 'vitest';
import { loadConfig, ConfigError } from '../src/config.js';
import { parseCrawlRequest, RequestError, toCrawlConfig } from '../src/crawl-request.js';

const KEY = 'test-key-0123456789abcdef';
const limits = loadConfig({ FREECRAWL_API_KEY: KEY });

describe('loadConfig', () => {
  it('needs an API key', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  it('refuses short keys', () => {
    expect(() => loadConfig({ FREECRAWL_API_KEY: 'short' })).toThrow(/16 characters/);
  });

  it('reads several keys and the limits', () => {
    const c = loadConfig({
      FREECRAWL_API_KEYS: `${KEY}, another-key-0123456789`,
      FREECRAWL_API_MAX_CONCURRENT_CRAWLS: '4',
      FREECRAWL_API_PORT: '9000',
    });
    expect(c.apiKeys).toEqual([KEY, 'another-key-0123456789']);
    expect(c.maxConcurrentCrawls).toBe(4);
    expect(c.port).toBe(9000);
    expect(c.host).toBe('127.0.0.1');
  });

  it('refuses a limit that is not a whole number', () => {
    expect(() =>
      loadConfig({ FREECRAWL_API_KEY: KEY, FREECRAWL_API_MAX_CONCURRENT_CRAWLS: 'two' }),
    ).toThrow(ConfigError);
  });
});

describe('parseCrawlRequest', () => {
  it('fills defaults from the server limits', () => {
    const r = parseCrawlRequest({ url: 'https://example.com' }, limits);
    expect(r).toMatchObject({
      url: 'https://example.com/',
      maxUrls: limits.defaultMaxUrls,
      maxConcurrency: 5,
      maxRps: 5,
      respectRobotsTxt: true,
      crawlExternal: false,
      scope: 'subdomain',
      includePatterns: [],
      userAgent: null,
    });
  });

  it.each([
    [null, undefined],
    [[], undefined],
    [{}, 'url'],
    [{ url: 'ftp://example.com' }, 'url'],
    [{ url: 'not a url' }, 'url'],
    [{ url: 'https://user:pw@example.com' }, 'url'],
    [{ url: 'https://example.com', maxUrls: 0 }, 'maxUrls'],
    [{ url: 'https://example.com', maxUrls: limits.maxUrlsLimit + 1 }, 'maxUrls'],
    [{ url: 'https://example.com', maxDepth: 1.5 }, 'maxDepth'],
    [{ url: 'https://example.com', maxRps: '5' }, 'maxRps'],
    [{ url: 'https://example.com', respectRobotsTxt: 'no' }, 'respectRobotsTxt'],
    [{ url: 'https://example.com', scope: 'everything' }, 'scope'],
    [{ url: 'https://example.com', includePatterns: ['('] }, 'includePatterns'],
    [{ url: 'https://example.com', excludePatterns: 'blog' }, 'excludePatterns'],
    [{ url: 'https://example.com', userAgent: 'a\nb' }, 'userAgent'],
    [{ url: 'https://example.com', proxyUrl: 'http://x' }, 'proxyUrl'],
  ])('refuses %j', (body, field) => {
    try {
      parseCrawlRequest(body, limits);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(RequestError);
      expect((err as RequestError).field).toBe(field);
    }
  });

  it('turns a request into crawler settings with server-side features off', () => {
    const config = toCrawlConfig(
      parseCrawlRequest(
        { url: 'https://example.com/blog', maxDepth: 2, maxUrls: 50, excludePatterns: ['\\?page='] },
        limits,
      ),
    );
    expect(config).toMatchObject({
      mode: 'spider',
      startUrl: 'https://example.com/blog',
      maxDepth: 2,
      maxUrls: 50,
      excludePatterns: ['\\?page='],
      renderingMode: 'text',
      webhookUrl: '',
      proxyUrl: '',
      pauseOnHostUnresponsive: false,
    });
  });
});
