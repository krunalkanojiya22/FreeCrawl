import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Crawler } from '@freecrawl/core';
import { ProjectDb } from '@freecrawl/db';
import type { CrawlProgress, CrawlSummary } from '@freecrawl/shared-types';
import { toCrawlConfig, type CrawlRequest } from './crawl-request.js';

export type JobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'cancelled'
  | 'interrupted';

/** What a client sees about a crawl. */
export interface JobView {
  id: string;
  status: JobStatus;
  request: CrawlRequest;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: JobProgress | null;
  summary: CrawlSummary | null;
  /** Why the crawl failed or was interrupted; null otherwise. */
  error: string | null;
  /** Problems the crawler reported that did not stop it (first 20). */
  warnings: string[];
}

export interface JobProgress {
  crawled: number;
  discovered: number;
  pending: number;
  failed: number;
  urlsPerSecond: number;
  avgResponseTimeMs: number;
  elapsedMs: number;
  phase: string | null;
}

interface Job extends JobView {
  dbPath: string;
  crawler: Crawler | null;
  /** The crawl's own connection while it runs; reads share it. */
  db: ProjectDb | null;
  stopRequested: boolean;
  done: Promise<void> | null;
}

export class JobLimitError extends Error {}
export class JobStateError extends Error {}

const FINISHED: ReadonlySet<JobStatus> = new Set([
  'completed',
  'failed',
  'stopped',
  'cancelled',
  'interrupted',
]);

export function isFinished(status: JobStatus): boolean {
  return FINISHED.has(status);
}

/**
 * Runs crawls as background jobs: at most `maxConcurrent` at once, the
 * rest queued in arrival order. Each crawl gets its own SQLite project
 * file in `<dataDir>/crawls/<id>.seoproject`; the list of jobs is kept in
 * `<dataDir>/jobs.json` so finished results survive a restart. Crawls
 * that were running or queued when the server stopped come back as
 * `interrupted`.
 */
export class JobManager {
  private readonly jobs = new Map<string, Job>();
  private readonly crawlDir: string;
  private readonly indexPath: string;

  constructor(
    dataDir: string,
    private readonly maxConcurrent: number,
    private readonly maxQueued: number,
    private readonly opts: {
      /** Network guard proxy every crawl connects through (see network-guard.ts). */
      guardProxyUrl?: string;
    } = {},
  ) {
    this.crawlDir = join(dataDir, 'crawls');
    this.indexPath = join(dataDir, 'jobs.json');
    mkdirSync(this.crawlDir, { recursive: true });
    this.load();
  }

  create(request: CrawlRequest): JobView {
    if (this.count('queued') >= this.maxQueued && this.count('running') >= this.maxConcurrent) {
      throw new JobLimitError(
        `The server is running ${this.maxConcurrent} crawl(s) and has ${this.maxQueued} waiting. Try again later.`,
      );
    }
    const id = randomUUID();
    const job: Job = {
      id,
      status: 'queued',
      request,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      progress: null,
      summary: null,
      error: null,
      warnings: [],
      dbPath: join(this.crawlDir, `${id}.seoproject`),
      crawler: null,
      db: null,
      stopRequested: false,
      done: null,
    };
    this.jobs.set(id, job);
    this.save();
    this.dispatch();
    return view(job);
  }

  get(id: string): JobView | null {
    const job = this.jobs.get(id);
    return job ? view(job) : null;
  }

  list(): JobView[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view);
  }

  /** Stops a running crawl (it keeps what it fetched) or drops a queued one. */
  stop(id: string): JobView {
    const job = this.require(id);
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      this.save();
    } else if (job.status === 'running') {
      job.stopRequested = true;
      job.crawler?.stop();
    } else {
      throw new JobStateError(`This crawl has already finished (${job.status}).`);
    }
    return view(job);
  }

  /** Removes a finished crawl and its project file. */
  delete(id: string): void {
    const job = this.require(id);
    if (!isFinished(job.status)) {
      throw new JobStateError('Stop the crawl before deleting it.');
    }
    this.jobs.delete(id);
    for (const suffix of ['', '-wal', '-shm']) rmSync(job.dbPath + suffix, { force: true });
    this.save();
  }

  /**
   * Runs `fn` against the crawl's project database: the live connection
   * while it runs, otherwise a read-only one opened for this call.
   */
  async withDb<T>(id: string, fn: (db: ProjectDb) => T | Promise<T>): Promise<T> {
    const job = this.require(id);
    if (job.status === 'queued' || job.status === 'cancelled') {
      throw new JobStateError('This crawl has no results because it never started.');
    }
    if (job.db) return await fn(job.db);
    if (!existsSync(job.dbPath)) {
      throw new JobStateError('The results of this crawl are no longer on the server.');
    }
    const db = new ProjectDb(job.dbPath, { readOnly: true });
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }

  /** Stops every running crawl and waits for them to save. */
  async shutdown(): Promise<void> {
    const running = [...this.jobs.values()].filter((j) => j.status === 'running');
    for (const job of running) {
      job.stopRequested = true;
      job.crawler?.stop();
    }
    await Promise.all(running.map((j) => j.done));
  }

  /** Resolves once no crawl is running or queued (used by tests). */
  async idle(): Promise<void> {
    for (;;) {
      const active = [...this.jobs.values()].filter((j) => j.done !== null);
      if (active.length === 0 && this.count('queued') === 0) return;
      await Promise.all(active.map((j) => j.done));
    }
  }

  private require(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new JobNotFoundError(`No crawl with id ${id}.`);
    return job;
  }

  private count(status: JobStatus): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.status === status) n++;
    return n;
  }

  private dispatch(): void {
    while (this.count('running') < this.maxConcurrent) {
      const next = [...this.jobs.values()]
        .filter((j) => j.status === 'queued')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!next) return;
      next.status = 'running';
      next.startedAt = new Date().toISOString();
      next.done = this.run(next).finally(() => {
        next.done = null;
        this.dispatch();
      });
    }
  }

  private async run(job: Job): Promise<void> {
    this.save();
    let db: ProjectDb | null = null;
    try {
      db = new ProjectDb(job.dbPath);
      job.db = db;
      const crawler = new Crawler(
        toCrawlConfig(job.request, { guardProxyUrl: this.opts.guardProxyUrl }),
        db,
      );
      job.crawler = crawler;
      crawler.on('progress', (p: CrawlProgress) => {
        job.progress = toProgress(p);
      });
      // The crawler reports both problems that end the crawl (an
      // unreachable start URL) and ones it carries on after (one page's
      // fetch failed). Whether any page answered tells them apart.
      crawler.on('error', (msg: unknown) => {
        if (job.warnings.length < 20) job.warnings.push(String(msg));
      });
      if (job.stopRequested) crawler.stop();
      await crawler.start();
      await crawler.webhookSettled();
      job.summary = db.getSummary();
      if (job.stopRequested) {
        job.status = 'stopped';
      } else if ((job.progress?.crawled ?? 0) === 0) {
        job.status = 'failed';
        job.error = job.warnings[0] ?? 'No page of the site could be fetched.';
      } else {
        job.status = 'completed';
      }
    } catch (err) {
      job.error ??= err instanceof Error ? err.message : String(err);
      job.status = 'failed';
    } finally {
      job.crawler = null;
      job.db = null;
      db?.close();
      job.finishedAt = new Date().toISOString();
      this.save();
    }
  }

  private load(): void {
    if (!existsSync(this.indexPath)) return;
    const saved = JSON.parse(readFileSync(this.indexPath, 'utf8')) as {
      jobs?: Array<JobView & { dbPath: string }>;
    };
    for (const s of saved.jobs ?? []) {
      const wasActive = !isFinished(s.status);
      this.jobs.set(s.id, {
        ...s,
        status: wasActive ? 'interrupted' : s.status,
        finishedAt: wasActive ? new Date().toISOString() : s.finishedAt,
        error: wasActive ? 'The server stopped before this crawl finished.' : s.error,
        warnings: s.warnings ?? [],
        crawler: null,
        db: null,
        stopRequested: false,
        done: null,
      });
    }
    this.save();
  }

  private save(): void {
    const jobs = [...this.jobs.values()].map((j) => ({ ...view(j), dbPath: j.dbPath }));
    const tmp = `${this.indexPath}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, jobs }, null, 2));
    renameSync(tmp, this.indexPath);
  }
}

export class JobNotFoundError extends Error {}

function view(job: Job): JobView {
  return {
    id: job.id,
    status: job.status,
    request: job.request,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    progress: job.progress,
    summary: job.summary,
    error: job.error,
    warnings: job.warnings,
  };
}

function toProgress(p: CrawlProgress): JobProgress {
  return {
    crawled: p.crawled,
    discovered: p.discovered,
    pending: p.pending,
    failed: p.failed,
    urlsPerSecond: Math.round(p.urlsPerSecond * 10) / 10,
    avgResponseTimeMs: p.avgResponseTimeMs,
    elapsedMs: p.elapsedMs,
    phase: p.phase ?? null,
  };
}
