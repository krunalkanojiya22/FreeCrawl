#!/usr/bin/env node
/**
 * FreeCrawl SEO — REST API server.
 *
 * Runs crawls as background jobs and serves their results over HTTP:
 *
 *   POST   /v1/crawls                        start a crawl → 202 + job
 *   GET    /v1/crawls                        list crawls
 *   GET    /v1/crawls/:id                    status, progress, summary
 *   POST   /v1/crawls/:id/stop               stop a running or queued crawl
 *   DELETE /v1/crawls/:id                    delete a finished crawl
 *   GET    /v1/crawls/:id/pages              crawled pages (JSON, paged)
 *   GET    /v1/crawls/:id/links              links (JSON, paged)
 *   GET    /v1/crawls/:id/issues             SEO issues, most serious first
 *   GET    /v1/crawls/:id/export/pages.csv   pages as CSV
 *   GET    /v1/crawls/:id/export/links.csv   links as CSV
 *   GET    /health                           liveness (no key needed)
 *
 * Settings come from FREECRAWL_API_* environment variables (see config.ts
 * and the README).
 */
import { ConfigError, loadConfig } from './config.js';
import { JobManager } from './jobs.js';
import { createApiServer } from './server.js';

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[api-server] ${err.message}`);
      process.exit(2);
    }
    throw err;
  }

  const jobs = new JobManager(config.dataDir, config.maxConcurrentCrawls, config.maxQueuedCrawls);
  const server = createApiServer(config, jobs);
  server.listen(config.port, config.host, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : config.port;
    console.log(
      `[api-server] listening on http://${config.host}:${port} (data: ${config.dataDir})`,
    );
  });

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`[api-server] ${signal} received — stopping crawls and saving…`);
    server.close();
    void jobs.shutdown().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
