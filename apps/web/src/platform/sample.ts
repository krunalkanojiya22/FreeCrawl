// Made-up crawl of example.com so the UI has something to show.
import type { CrawlSummary, CrawlUrlRow, OverviewCounts, UrlCategory } from '@freecrawl/shared-types';
import { blankOverview, blankRow } from './blank.js';

const ORIGIN = 'https://example.com';
const CRAWLED_AT = '2026-01-15T10:00:00.000Z';

function page(path: string, depth: number, extra: Partial<CrawlUrlRow> = {}): Partial<CrawlUrlRow> {
  const title = `${path === '/' ? 'Home' : path.split('/').filter(Boolean).join(' ')} | Example`;
  const description = `Sample description for ${path}`;
  const h1 = title.split(' | ')[0]!;
  return {
    url: ORIGIN + path,
    depth,
    title,
    titleLength: title.length,
    metaDescription: description,
    metaDescriptionLength: description.length,
    h1,
    h1Length: h1.length,
    h1Count: 1,
    wordCount: 300 + path.length * 17,
    ...extra,
  };
}

const SEED: Partial<CrawlUrlRow>[] = [
  page('/', 0, { inlinks: 9, outlinks: 8 }),
  page('/products', 1, { inlinks: 6, outlinks: 5 }),
  page('/products/widget', 2, { inlinks: 3, outlinks: 2 }),
  page('/products/gadget', 2, { metaDescription: null, metaDescriptionLength: null, inlinks: 2 }),
  page('/blog', 1, { inlinks: 5, outlinks: 4 }),
  page('/blog/first-post', 2, { title: null, titleLength: null, inlinks: 1 }),
  page('/blog/second-post', 2, { h1: null, h1Length: null, h1Count: 0, inlinks: 1 }),
  page('/about', 1, { inlinks: 4 }),
  page('/contact', 1, { inlinks: 4, responseTimeMs: 1800 }),
  { url: `${ORIGIN}/old-page`, depth: 2, statusCode: 301, redirectTarget: `${ORIGIN}/about`, indexability: 'non-indexable:redirect' },
  { url: `${ORIGIN}/missing`, depth: 2, statusCode: 404, indexability: 'non-indexable:client-error' },
  { url: `${ORIGIN}/api/report`, depth: 3, statusCode: 500, indexability: 'non-indexable:server-error' },
  { url: `${ORIGIN}/app.js`, depth: 1, contentKind: 'js', contentType: 'application/javascript' },
  { url: `${ORIGIN}/styles.css`, depth: 1, contentKind: 'css', contentType: 'text/css' },
  { url: `${ORIGIN}/logo.png`, depth: 1, contentKind: 'image', contentType: 'image/png' },
];

export const rows: CrawlUrlRow[] = SEED.map((seed, i) => ({
  ...blankRow,
  id: i + 1,
  statusCode: 200,
  statusText: seed.statusCode === 404 ? 'Not Found' : seed.statusCode === 500 ? 'Server Error' : seed.statusCode === 301 ? 'Moved Permanently' : 'OK',
  contentType: 'text/html; charset=utf-8',
  contentLength: 4_000 + i * 1_300,
  responseTimeMs: 90 + i * 23,
  crawledAt: CRAWLED_AT,
  ...seed,
}));

const is2xxHtml = (r: CrawlUrlRow) => r.contentKind === 'html' && r.statusCode === 200;
const inClass = (r: CrawlUrlRow, hundreds: number) => Math.floor((r.statusCode ?? 0) / 100) === hundreds;

/** Categories the sample data supports; anything else matches no rows. */
export function inCategory(r: CrawlUrlRow, category: UrlCategory): boolean {
  if (category === 'all' || category === 'internal:all') return true;
  if (category.startsWith('internal:')) return r.contentKind === category.slice('internal:'.length);
  switch (category) {
    case 'issues:title-missing': return is2xxHtml(r) && !r.title;
    case 'issues:meta-missing': return is2xxHtml(r) && !r.metaDescription;
    case 'issues:h1-missing': return is2xxHtml(r) && !r.h1;
    case 'issues:response-slow': return (r.responseTimeMs ?? 0) > 1000;
    case 'status:2xx': return inClass(r, 2);
    case 'status:3xx': return inClass(r, 3);
    case 'status:4xx': return inClass(r, 4);
    case 'status:5xx': return inClass(r, 5);
    default: return false;
  }
}

const count = (category: UrlCategory) => rows.filter((r) => inCategory(r, category)).length;
const indexable = rows.filter((r) => r.indexability === 'indexable').length;
const tally = (key: (r: CrawlUrlRow) => string) => {
  const out: Record<string, number> = {};
  for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1;
  return out;
};

export const overview: OverviewCounts = {
  ...blankOverview,
  summary: {
    ...blankOverview.summary,
    totalInternalUrls: rows.length,
    totalIndexable: indexable,
    totalNonIndexable: rows.length - indexable,
    totalImages: count('internal:image'),
  },
  internal: { all: rows.length, ...tally((r) => r.contentKind) },
  responseCodes: {
    ...blankOverview.responseCodes,
    all: rows.length,
    success2xx: count('status:2xx'),
    redirect3xx: count('status:3xx'),
    clientError4xx: count('status:4xx'),
    serverError5xx: count('status:5xx'),
  },
  security: { https: rows.length, http: 0 },
  indexability: { ...blankOverview.indexability, indexable, nonIndexable: rows.length - indexable },
  issues: {
    ...blankOverview.issues,
    titleMissing: count('issues:title-missing'),
    metaMissing: count('issues:meta-missing'),
    h1Missing: count('issues:h1-missing'),
    responseSlow: count('issues:response-slow'),
  },
};

export const summary: CrawlSummary = {
  total: rows.length,
  byStatus: tally((r) => String(r.statusCode)),
  byContentKind: { html: 0, css: 0, js: 0, image: 0, pdf: 0, font: 0, other: 0, ...tally((r) => r.contentKind) },
  byIndexability: tally((r) => r.indexability),
  avgResponseTimeMs: Math.round(rows.reduce((s, r) => s + (r.responseTimeMs ?? 0), 0) / rows.length),
  totalBytes: rows.reduce((s, r) => s + (r.contentLength ?? 0), 0),
};
