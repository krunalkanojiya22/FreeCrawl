# FreeCrawl web (in progress)

The desktop UI running in a browser. The web page is connected to the local
API server, but still shows made-up sample data. See `PLAN.md`.

```sh
npm install
npm run web     # API server + web app, http://localhost:5173
```

`npm run web` starts the server in local mode on 127.0.0.1 with a new key each
run. The `/api` proxy adds the key; the browser never sees it. Crawl files go
in `~/.freecrawl-web` (`FREECRAWL_API_DATA_DIR` changes that).

- `src/ui/` is a copy of `apps/desktop/src/renderer/src` (unchanged). Desktop UI
  changes do not reach it automatically.
- `src/platform/bridge.ts` replaces the Electron preload.
- `src/platform/MenuBar.tsx` replaces the native menu.
