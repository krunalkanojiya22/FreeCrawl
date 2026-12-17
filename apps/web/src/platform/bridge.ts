// Browser implementation of the API that apps/desktop/src/preload/index.ts
// provides over Electron IPC. There is no backend: reads return sample data,
// preferences live in localStorage, and anything that needs a crawler or the
// file system reports that it is unavailable.
import type { FreeCrawlApi, MenuEvent, UiTheme, UrlsQueryInput } from '@freecrawl/shared-types';
import { inCategory, overview, rows, summary } from './sample.js';

const UNAVAILABLE = 'Not available in the web preview: no backend is connected yet.';

/** For actions the UI awaits: tell the user once, then reject. */
function unavailable(): Promise<never> {
  window.alert(UNAVAILABLE);
  return Promise.reject(new Error(UNAVAILABLE));
}
const value = <T>(v: T) => () => Promise.resolve(v);
const nothing = () => Promise.resolve();
const list = () => Promise.resolve([]);
const page = () => Promise.resolve({ rows: [], total: 0 });
const never = () => () => undefined;

function channel<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    on(cb: (payload: T) => void) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    emit(payload: T) {
      for (const cb of listeners) cb(payload);
    },
  };
}
const menu = channel<MenuEvent>();
const theme = channel<UiTheme>();
const errors = channel<string>();

export const emitMenu = (event: MenuEvent) => menu.emit(event);
export const openView = (view: 'logs' | 'visualization' | 'loganalyzer') =>
  void window.open(`?${view}=1`, `freecrawl-${view}`);
export const setTheme = (next: UiTheme) => {
  bridge.prefsSet('theme', next);
  theme.emit(next);
};

const PREFS_KEY = 'freecrawl-web-prefs';
function loadPrefs(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}
const prefs = loadPrefs();
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

function queryRows(input: UrlsQueryInput) {
  const needle = input.search?.toLowerCase();
  const found = rows.filter(
    (r) =>
      inCategory(r, input.category ?? 'all') &&
      (!needle || r.url.toLowerCase().includes(needle) || (r.title ?? '').toLowerCase().includes(needle)),
  );
  const key = input.sortBy;
  if (key) {
    const dir = input.sortDir === 'desc' ? -1 : 1;
    found.sort((a, b) => dir * String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }));
  }
  return { rows: found.slice(input.offset, input.offset + input.limit), total: found.length };
}

function download(name: string, type: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0);
  return { filePath: name, rowsWritten: rows.length };
}

const googleState = { connected: false, email: null, connectedAt: null, accounts: [] };
const aiSettings = () =>
  Promise.resolve({
    settings: {
      openai: { model: '', systemPrompt: '', timeoutSeconds: null },
      anthropic: { model: '', systemPrompt: '', timeoutSeconds: null },
      ollama: { model: '', systemPrompt: '', timeoutSeconds: null },
    },
    usage: {},
    defaultModels: { openai: '', anthropic: '', ollama: '' },
  });
const mcpStatus = (id: string) =>
  Promise.resolve({ id, connected: false, connecting: false, error: UNAVAILABLE, toolCount: 0, serverName: null, serverVersion: null, protocolVersion: null });

export const bridge: FreeCrawlApi = {
  // Crawl control
  crawlStart: async () => errors.emit(UNAVAILABLE),
  crawlStop: nothing,
  crawlPause: nothing,
  crawlResume: nothing,
  crawlSetAdaptiveSpeed: nothing,
  crawlClear: unavailable,
  crawlAddUrl: value({ accepted: false }),
  crashRecoveryStatus: value({ pendingCount: 0, seedUrl: '', mode: 'spider' }),
  crashRecoveryResume: value({ accepted: false, config: null }),
  crashRecoveryDiscard: nothing,
  onProgress: never,
  onDone: never,
  onError: errors.on,
  onDataChanged: never,

  // Projects
  projectSaveAs: unavailable,
  projectSave: unavailable,
  projectOpen: unavailable,
  projectCurrentPath: value(null),
  projectConfigGet: value(null),
  projectConfigSet: nothing,
  onProjectConfigChanged: never,
  onProjectOpenProgress: never,
  projectOpenProgressGet: value(null),
  projectSaveEncrypted: unavailable,
  projectOpenEncrypted: unavailable,
  recentProjectsList: list,
  recentProjectSetArchived: nothing,
  recentProjectSetTags: nothing,
  recentProjectRemove: nothing,
  defaultProjectDir: value(''),
  pickDirectory: value(null),
  storageModeActive: value('disk'),
  dataDeleteByDomain: unavailable,

  // Crawl data (sample)
  urlsQuery: async (input) => queryRows(input),
  urlDetailGet: async ({ id }) => {
    const row = rows.find((r) => r.id === id);
    return row ? { row, inlinks: [], inlinksTotal: 0, outlinks: [], outlinksTotal: 0, headers: [] } : null;
  },
  overviewGet: value(overview),
  summaryGet: value(summary),
  urlSourceGet: value({ body: null, bodyLength: 0, truncated: false, capturedAt: null, renderedBody: null, renderedBodyLength: null, renderMs: null, screenshotFullpagePath: null, screenshotFoldPath: null, screenshotMobilePath: null }),
  urlMarkdownGet: value({ markdown: null }),
  urlPageImages: value({ rows: [] }),
  urlCertInfo: value({ host: null, validFrom: null, validTo: null, daysUntilExpiry: null, issuer: null, subject: null, signatureAlgorithm: null, protocol: null, chainLength: null, chainSubjects: null, probeStatus: 0, probeError: null, probedAt: null }),
  urlAnalyticsGet: value(null),
  imagesQuery: page,
  brokenLinksQuery: value({ rows: [], total: 0, uniqueTargets: 0 }),
  urlClusterMembers: list,
  duplicateClustersList: list,
  duplicateClustersCount: value(0),
  graphSnapshot: value({ nodes: [], edges: [], totalUrls: 0 }),
  crawlPath: value({ path: [], reachedRoot: false }),
  topAnchorTexts: list,
  compareLoad: unavailable,
  compareWithPrevious: value(null),
  readScreenshot: value(null),

  // Reports
  reportsPagesPerDirectory: list,
  reportsStatusCodeHistogram: async () =>
    Object.entries(summary.byStatus).map(([status, count]) => ({ status: Number(status), count })),
  reportsIndexabilityDistribution: async () =>
    Object.entries(summary.byIndexability).map(([indexability, count]) => ({ indexability, count })),
  reportsContentKindDistribution: async () =>
    Object.entries(summary.byContentKind).map(([contentKind, count]) => ({ contentKind, count })),
  reportsDepthHistogram: list,
  reportsResponseTimeHistogram: list,
  reportsTopUrls: list,
  reportsPagesOverLinkLimit: list,
  reportsMobileParity: list,
  reportsExternalDomainHealth: list,
  reportsAnalyticsCoverage: list,
  reportsLinkPositions: list,
  reportsImageWeightPerPage: list,
  reportsInlinksHistogram: list,
  reportsWordCountHistogram: list,
  reportsUrlLengthHistogram: list,
  reportsWordCountPerDirectory: list,
  reportsSitemapOrphans: list,
  reportsOrphanCrossSource: list,
  reportsServerHeaders: list,
  reportsTopWords: list,

  // Exports
  exportCsv: async () => {
    const columns = ['url', 'statusCode', 'indexability', 'title', 'metaDescription', 'h1'] as const;
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))];
    return download('freecrawl-sample.csv', 'text/csv', lines.join('\n'));
  },
  exportJson: async () => download('freecrawl-sample.json', 'application/json', JSON.stringify(rows, null, 2)),
  exportXml: unavailable,
  exportBrokenLinks: unavailable,
  exportImages: unavailable,
  exportTabular: unavailable,
  exportGrid: unavailable,
  exportHtmlReport: unavailable,
  exportPdfReport: unavailable,
  exportIssues: unavailable,
  exportSeoAudit: unavailable,
  exportBulk: unavailable,
  exportMarkdown: unavailable,
  exportSheets: unavailable,
  exportBigquery: unavailable,
  sitemapGenerate: unavailable,
  pickImageFile: value(null),

  // Tools
  robotsTest: unavailable,
  robotsValidate: list,
  sitemapValidate: unavailable,
  urlRewritePreview: unavailable,
  extractionPreview: unavailable,
  extractionRulesExport: unavailable,
  extractionRulesImport: unavailable,
  webhookTest: unavailable,
  prefsExportSettings: unavailable,
  prefsImportSettings: unavailable,

  // Preferences and browser shell
  prefsGetAll: () => ({ ...prefs }),
  prefsGet: (key) => prefs[key],
  prefsSet: (key, v) => {
    prefs[key] = v;
    savePrefs();
  },
  prefsDelete: (key) => {
    delete prefs[key];
    savePrefs();
  },
  systemLanguages: () => navigator.languages,
  onThemeChanged: theme.on,
  onMenuEvent: menu.on,
  clipboardWriteText: async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },
  editCopyNative: async () => void document.execCommand('copy'),
  confirmClear: async () => ({ confirmed: window.confirm('Clear crawl data?'), skipNext: false }),
  openVisualizationWindow: async () => openView('visualization'),
  logsOpenWindow: async () => openView('logs'),
  logAnalyzerOpenWindow: async () => openView('loganalyzer'),
  appVersion: value('1.1.8-web'),
  memoryStats: value({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0, systemTotal: 0, systemFree: 0, urlsCrawled: rows.length }),
  systemInfo: value({ appVersion: '1.1.8-web', electron: '', chromium: '', node: '', platform: 'web', cpuCount: navigator.hardwareConcurrency, uptimeSec: 0, userDataPath: '', logsPath: '', storageModeActive: 'disk' }),
  reportRendererLag: () => undefined,
  browserInstallGet: value({ state: 'ready', percent: null }),
  browserInstallStart: value({ state: 'ready', percent: null }),
  onBrowserInstallState: never,
  agentsList: list,
  agentsClose: value({ ok: false }),
  onAgentsChanged: never,

  // Native context menus, marks and notes: desktop only for now.
  urlContextMenu: nothing,
  urlBulkContextMenu: nothing,
  urlGridContextMenu: nothing,
  onUrlGridCopy: never,
  urlMarkSet: nothing,
  urlNoteSet: nothing,
  onUrlNoteEdit: never,
  onUrlAnnotationsChanged: never,

  // Schedule
  scheduleGet: value(null),
  scheduleSet: unavailable,
  scheduleRunNow: value({ ok: false, reason: 'no-project' }),

  // Integrations
  integrationsGetAll: value({}),
  integrationsSet: unavailable,
  integrationsClear: unavailable,
  integrationSettingsGet: value(null),
  integrationSettingsSet: unavailable,
  googleAuthStart: unavailable,
  googleAuthStatus: value(googleState),
  googleAuthRevoke: value(googleState),
  googleAccountsList: list,
  gscListSites: value({ ok: false, error: UNAVAILABLE, sites: [] }),
  gscFetch: unavailable,
  gscQuery: value({ rows: [], total: 0, meta: null }),
  gscCrawlNewUrls: unavailable,
  gscInspectRun: unavailable,
  gscInspectCancel: nothing,
  onGscInspectProgress: never,
  ga4ListProperties: value({ ok: false, error: UNAVAILABLE, properties: [] }),
  ga4Fetch: unavailable,
  ga4Query: value({ rows: [], total: 0, meta: null }),
  metricaListCounters: value({ ok: false, error: UNAVAILABLE, errorCode: null, counters: [] }),
  metricaFetch: unavailable,
  metricaQuery: value({ rows: [], total: 0, meta: null, notice: null }),
  metricaCancel: nothing,
  onMetricaProgress: never,
  pagespeedQuery: page,
  pagespeedRun: unavailable,
  pagespeedCancel: nothing,
  onPagespeedProgress: never,
  cruxQuery: page,
  cruxRun: unavailable,
  cruxCancel: nothing,
  onCruxProgress: never,
  spellingQuery: page,
  spellingRun: unavailable,
  spellingCancel: nothing,
  onSpellingProgress: never,
  spellingMatches: value(null),
  spellingLanguages: list,
  aiSettingsGet: aiSettings,
  aiSettingsSet: unavailable,
  aiUsageReset: aiSettings,
  aiModels: async (_provider, model) => ({ ok: false, model: model ?? '', error: UNAVAILABLE }),
  aiRun: unavailable,
  aiCancel: nothing,
  aiQuery: page,
  onAiProgress: never,
  seoRun: unavailable,
  seoCancel: nothing,
  seoQuery: page,
  onSeoProgress: never,

  // MCP and assistant
  mcpServersList: list,
  mcpServersSave: unavailable,
  mcpServerConnect: mcpStatus,
  mcpServerDisconnect: mcpStatus,
  mcpServerStatuses: list,
  mcpToolsList: value({ tools: [], errors: [] }),
  mcpPolicySet: nothing,
  mcpPolicyList: value({}),
  assistantSend: unavailable,
  assistantCancel: nothing,
  assistantApprove: nothing,
  onAssistantEvent: never,

  // Logs
  logsGetAll: list,
  logsClear: nothing,
  onLogEntry: never,
  onLogsBatch: never,
  onLogsBusy: never,

  // Log analyzer
  logAnalyze: unavailable,
  logOverview: value({ hasData: false, files: [], totalHits: 0, botHits: 0, humanHits: 0, verifiedBotHits: 0, distinctUrls: 0, minTs: null, maxTs: null, threatHits: 0, threatIps: 0 }),
  logUrlStats: page,
  logBots: list,
  logStatus: list,
  logTrend: list,
  logCrawlBudget: list,
  logOrphans: page,
  logDiscovery: list,
  logSeedDiscovery: unavailable,
  logExport: unavailable,
  logClear: nothing,
  logThreats: page,
  logThreatSummary: value({ totalHits: 0, distinctIps: 0, servedHits: 0, byCategory: [], topIps: [], capHit: false }),
  logThreatIps: list,
};
