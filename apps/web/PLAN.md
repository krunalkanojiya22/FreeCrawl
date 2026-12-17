# FreeCrawl web: plan to connect the REST API

## Goal and assumptions

Every desktop feature works in `apps/web`, backed by `apps/api-server`.

- Single user on their own computer, server bound to `127.0.0.1`. Confirmed: a personal project. A hosted multi-user version needs accounts, per-user data and a security review, and is not covered here.
- The desktop app keeps working and nothing is removed.
- The existing `/v1/crawls` API and its tests keep behaving as they do now. New features sit behind a "local mode" setting, off by default.

## Where we start

- `apps/api-server` has: start, list, get, stop, delete crawl; pages, links, issues; pages and links CSV.
- The UI calls about 250 functions through `window.freecrawl` (`packages/shared-types/src/ipc.ts`).
- Most of that logic is in `apps/desktop/src/main/index.ts` (about 12,000 lines), tied to Electron. Most helper modules beside it do not import Electron.

## Design

```
React UI -> window.freecrawl (apps/web/src/platform) -> /api (Vite proxy adds the key)
         -> apps/api-server -> @freecrawl/core + @freecrawl/db -> .seoproject files
```

| Topic | Choice |
| :-- | :-- |
| Routes | Resource routes under `/v1/projects/:id/...`. One project is one `.seoproject` file and can be crawled again. |
| Types | Request and response types come from `shared-types`, so the compiler checks both sides. |
| Events | One Server-Sent Events stream, `GET /v1/events`, for all `on...` callbacks. One-way is enough; commands are normal requests. |
| Heavy work | Database queries, parsing and exports run in worker threads so the server stays responsive. |
| Key | Added by the proxy, never stored in the browser. The proxy rejects requests from other origins. |
| Limits | Local mode turns off the rate limit and raises the page limit. |
| Shared code | Electron-free modules move to a new `packages/services` only when a phase needs them. The desktop re-imports them, and its tests run after each move. |

Trade-off: moving code touches the desktop's imports. Copying would avoid that but leaves two versions to fix.

## Rules for every phase

1. Add the route, with a test in `apps/api-server/test`.
2. Replace the matching sample functions in the web bridge.
3. Run type check, tests and build, then try the feature in a browser.
4. Features not yet connected keep saying "not available". Sample data goes once phase 2 is done.

## Phase 0: groundwork

- Full `npm install`; run the existing tests.
- SQLite is `node:sqlite`, built into Node, so server and desktop need no separate native builds.
- Add the `/api` proxy, a single command that starts server and web, and local mode.
- Add a small typed request helper. The web bridge is split by area as each area gets connected.
- **Done when:** the web page reaches `/health` and the existing tests pass.

Status: done (2026-12-17). Start with `npm run web`.

## Phase 1: real crawling

- Functions: `crawlStart`, `crawlStop`, `crawlPause`, `crawlResume`, `crawlClear`, `crawlAddUrl`, `crawlSetAdaptiveSpeed`, `onProgress`, `onDone`, `onError`, `onDataChanged`.
- Server: projects, event stream, pause and resume, the full crawl settings instead of today's short list, crash recovery (`crashRecoveryStatus`, `crashRecoveryResume`, `crashRecoveryDiscard`).
- **Done when:** you crawl a local test site, watch progress, pause, resume, stop and see the rows.

## Phase 2: projects, tables and details

- Projects: `projectSave`, `projectSaveAs`, `projectOpen`, `projectSaveEncrypted`, `projectOpenEncrypted`, `projectCurrentPath`, `projectConfigGet`, `projectConfigSet`, `onProjectConfigChanged`, `onProjectOpenProgress`, `projectOpenProgressGet`, the `recentProject...` functions, `dataDeleteByDomain`.
- Tables: `urlsQuery`, `overviewGet`, `summaryGet`, `imagesQuery`, `brokenLinksQuery`.
- URL details: `urlDetailGet`, `urlSourceGet`, `urlMarkdownGet`, `urlPageImages`, `urlCertInfo`, `readScreenshot`, `urlMarkSet`, `urlNoteSet`, `onUrlAnnotationsChanged`.
- Right-click menus: rebuilt in React (`urlContextMenu`, `urlBulkContextMenu`, `urlGridContextMenu`, `onUrlGridCopy`, `onUrlNoteEdit`).
- Preferences: `prefs...`, stored on the server.
- **Done when:** a project made on desktop opens on the web with the same counts in every tab, and the reverse.

## Phase 3: reports, analysis and exports

- All `reports...` functions, `duplicateClusters...`, `urlClusterMembers`, `graphSnapshot`, `crawlPath`, `topAnchorTexts`, `compareLoad`, `compareWithPrevious`.
- All `export...` functions for files (CSV, JSON, XML, HTML, PDF, images, bulk, SEO audit, Markdown) as downloads; `sitemapGenerate`.
- Tools: `robotsTest`, `robotsValidate`, `sitemapValidate`, `urlRewritePreview`, `extraction...`.
- **Done when:** exports from the same project match the desktop's.

## Phase 4: settings and advanced crawling

- JavaScript rendering and browser install (`browserInstall...`), logins, cookies, proxies, custom headers, webhooks (`webhookTest`), custom extraction.
- Schedules (`schedule...`): run only while the server is running.
- Stored passwords and tokens: encrypted on the server with a key file, replacing Electron's secure storage.
- These stay off outside local mode. Crawling private addresses remains a separate opt-in.
- **Done when:** each setting changes a test crawl as it does on desktop.

## Phase 5: integrations

Order: easiest first. Each needs your own account or API key to test.

1. PageSpeed, CrUX, spelling, SEO providers, Metrica.
2. AI (`ai...`) and the assistant.
3. Google: sign-in rewritten as a browser redirect, then Search Console, GA4, Sheets, BigQuery.
4. Log analyzer (`log...`): file upload instead of a file picker.
5. MCP servers and agent sessions (`mcp...`, `agents...`).

- **Done when:** each one fetches real data, or is marked untested for lack of an account.

## Phase 6: parity and finish

- Script that fails if any `FreeCrawlApi` function is still a stub.
- Full web menu with all desktop items and translations.
- Desktop-only items get web equivalents: folder pickers (`pickDirectory`, `pickImageFile`, `defaultProjectDir`), clipboard, logs, system and memory info, popup windows, theme.
- Large crawl test (100,000 URLs), then README.

## Risks

| Risk | Handling |
| :-- | :-- |
| Logic buried in the 12,000-line file behaves differently when moved | Compare results with desktop on the same project |
| Two programs writing one project file | Lock the project while it is open |
| Server can read and write local files | Restrict to its data folder; imports go through upload |
| Scope is large | Phases 1 to 3 already give a usable product |
