# Agent guidance

## Project

FreeCrawl is a TypeScript npm-workspaces monorepo for SEO crawling. Consult `README.md` and the relevant workspace before making changes.

- `apps/desktop`: Electron and React application.
- `apps/cli`: command-line interface.
- `apps/mcp-server`: MCP server.
- `apps/api-server`: REST API server.
- `apps/web`: browser version of the desktop UI (in progress).
- `packages/core`: shared crawling engine.
- `packages/db`: SQLite persistence and migrations.
- `packages/shared-types`: shared domain and IPC types.

## Working practices

1. Follow existing conventions and keep changes focused on the request.
2. Prefer shared core functionality over duplicating crawler logic in application interfaces.
3. Preserve existing data and compatibility; review migrations and security implications when changing storage, networking, authentication, or IPC.
4. Add or update tests for changed behaviour. Run the smallest relevant tests first, then broader checks as appropriate. Report what was run and any failures or skipped checks; do not claim untested behaviour works.
5. Never commit credentials or tokens. Do not push, publish, or deploy unless explicitly requested.

## Common commands

Run from the repository root; Node.js 22.13 or newer and npm are required.

```sh
npm install
npm run dev
npm test
npm run typecheck
npm run lint
npm run build
```

`npm install` runs a Playwright browser installation script. Individual workspaces may provide more targeted commands; inspect their `package.json` files. See the root `README.md` for setup and platform-specific details.

## Web version: status

Goal: every desktop feature works in `apps/web`, backed by `apps/api-server`. Single user, own computer; the desktop app stays. Read `apps/web/PLAN.md` for the design and each phase in detail.

Last updated 2026-12-17. Work is on branch `web-version` (not merged into `main`).

### Done

- Desktop renderer copied to `apps/web/src/ui`; `apps/web/src/platform` supplies `window.freecrawl` with sample data.
- Phase 0: `npm run web` starts the API server and the web page (http://localhost:5173). The `/api` proxy adds the key; the server has a loopback-only local mode (`FREECRAWL_API_LOCAL_MODE`). Type check, build and 82 tests passed.

### Remaining

- [ ] Phase 1: real crawling (start, pause, resume, stop, live progress). Next.
- [ ] Phase 2: projects, tables, URL details.
- [ ] Phase 3: reports, analysis, exports.
- [ ] Phase 4: settings and advanced crawling.
- [ ] Phase 5: integrations (SEO providers, AI, Google, logs, MCP).
- [ ] Phase 6: desktop parity, large crawl test, README.

The page still shows sample data and nothing crawls from it yet. The desktop app has not been launched and checked.

When you finish a phase, update this section and the phase status in `apps/web/PLAN.md`.
