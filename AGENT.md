# Agent guidance

## Project

FreeCrawl is a TypeScript npm-workspaces monorepo for SEO crawling. Consult `README.md` and the relevant workspace before making changes.

- `apps/desktop`: Electron and React application.
- `apps/cli`: command-line interface.
- `apps/mcp-server`: MCP server.
- `apps/api-server`: REST API server.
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
