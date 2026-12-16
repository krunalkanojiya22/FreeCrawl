# FreeCrawl REST API server

Runs FreeCrawl crawls as background jobs and serves their results over HTTP. It uses the same crawl engine (`@freecrawl/core`) and project storage (`@freecrawl/db`) as the desktop app, the CLI and the MCP server. Each crawl is written to its own `.seoproject` SQLite file, so a finished crawl can also be opened in the desktop app.

## Running it

```bash
npm install
npm run build                     # builds every package, including this one
FREECRAWL_API_KEY=change-me-to-a-long-secret npm run api
```

The server refuses to start without an API key.

| Variable                              | Default                | Meaning                                                                                                 |
| :------------------------------------ | :--------------------- | :------------------------------------------------------------------------------------------------------ |
| `FREECRAWL_API_KEY`                   | required               | The key clients send. `FREECRAWL_API_KEYS` takes several, comma-separated. At least 16 characters each. |
| `FREECRAWL_API_HOST`                  | `127.0.0.1`            | Interface to listen on. Use `0.0.0.0` to accept outside connections (put TLS in front).                 |
| `FREECRAWL_API_PORT`                  | `8787`                 | Port.                                                                                                   |
| `FREECRAWL_API_DATA_DIR`              | `./freecrawl-api-data` | Holds `crawls/<id>.seoproject` and `jobs.json`.                                                         |
| `FREECRAWL_API_MAX_CONCURRENT_CRAWLS` | `2`                    | Crawls that run at the same time. More wait in a queue.                                                 |
| `FREECRAWL_API_MAX_QUEUED_CRAWLS`     | `20`                   | Crawls that may wait. Past this, `POST /v1/crawls` answers `429`.                                       |
| `FREECRAWL_API_DEFAULT_MAX_URLS`      | `500`                  | Page limit when a request sets none.                                                                    |
| `FREECRAWL_API_MAX_URLS_LIMIT`        | `10000`                | Highest `maxUrls` a request may ask for.                                                                |
| `FREECRAWL_API_MAX_CONCURRENCY_LIMIT` | `20`                   | Highest `maxConcurrency` a request may ask for.                                                         |
| `FREECRAWL_API_MAX_RPS_LIMIT`         | `20`                   | Highest `maxRps` a request may ask for.                                                                 |

Finished crawls survive a restart. Crawls that were running or queued when the server stopped come back as `interrupted`. On `SIGINT` / `SIGTERM` the server stops running crawls and saves what they fetched.

## Calling it

Every endpoint except `/health` needs the key, as `Authorization: Bearer <key>` or `X-API-Key: <key>`. Errors come back as `{"error": {"code", "message", "field"?}}`.

### Start a crawl: `POST /v1/crawls`

```json
{
  "url": "https://example.com",
  "maxDepth": 3,
  "maxUrls": 200,
  "maxConcurrency": 5,
  "maxRps": 5,
  "respectRobotsTxt": true,
  "crawlExternal": false,
  "scope": "subdomain",
  "includePatterns": ["/blog/"],
  "excludePatterns": ["\\?page="],
  "userAgent": "MyAuditBot/1.0"
}
```

Only `url` is required. `scope` is one of `subdomain`, `subfolder`, `all-subdomains`, `exact-url`. Patterns are regular expressions tested against the full URL. Unknown fields are refused.

The answer is `202` with the job and a `Location` header. The job's `status` is `queued`, `running`, `completed`, `failed` (no page answered), `stopped`, `cancelled` or `interrupted`.

### Follow it: `GET /v1/crawls/:id`

Returns `progress` (`crawled`, `discovered`, `pending`, `failed`, `urlsPerSecond`, `phase`…) while it runs, and `summary` (totals by status code, content kind and indexability) once it finishes. `warnings` lists problems the crawler reported along the way.

### Results

| Endpoint                              | Query parameters                                                                                                                                                                                                              |
| :------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/crawls/:id/pages`            | `limit` (1–1000, default 50), `offset`, `category` (e.g. `status:4xx`, `issues:title-missing`, any category from `/issues`), `search`, `sortBy` (a column such as `url`, `depth`, `responseTimeMs`), `sortDir` (`asc`/`desc`) |
| `GET /v1/crawls/:id/links`            | `scope` (`internal`/`external`), `limit` (1–1000, default 100), `offset`. Answers `hasMore`.                                                                                                                                  |
| `GET /v1/crawls/:id/issues`           | none. Each issue has `category`, `title`, `severity`, `count` and `advice`.                                                                                                                                                   |
| `GET /v1/crawls/:id/export/pages.csv` | `category`                                                                                                                                                                                                                    |
| `GET /v1/crawls/:id/export/links.csv` | `scope`                                                                                                                                                                                                                       |

Results can be read while the crawl runs. A queued or cancelled crawl answers `409`.

### Manage crawls

- `GET /v1/crawls` lists every crawl, newest first.
- `POST /v1/crawls/:id/stop` stops a running crawl (what it fetched is kept) or cancels a queued one.
- `DELETE /v1/crawls/:id` deletes a finished crawl and its file.

## What it leaves out on purpose

JavaScript rendering, proxies, logins, custom headers and webhooks are not exposed, because a shared server should not run a browser or send credentials on a client's behalf. A crawl whose site stops answering finishes with the remaining pages marked failed, instead of pausing.

Before exposing the server to the internet, consider that it fetches any URL a key holder sends, including addresses on your own network. Run it where it cannot reach internal services, or put a filtering proxy in front of its outbound traffic.

## Tests

```bash
npm run build && npx vitest run apps/api-server
```

The tests crawl a small site served from the test process, so they need no network access.
