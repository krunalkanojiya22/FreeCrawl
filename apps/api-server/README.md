# FreeCrawl REST API server

Runs FreeCrawl crawls as background jobs and serves their results over HTTP. It uses the same crawl engine (`@freecrawl/core`) and project storage (`@freecrawl/db`) as the desktop app, the CLI and the MCP server. Each crawl is written to its own `.seoproject` SQLite file, so a finished crawl can also be opened in the desktop app.

## Running it

```bash
npm install
npm run build                     # builds every package, including this one
FREECRAWL_API_KEY=change-me-to-a-long-secret npm run api
```

The server refuses to start without an API key.

| Variable                               | Default                | Meaning                                                                                                                         |
| :------------------------------------- | :--------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| `FREECRAWL_API_KEY`                    | required               | The key clients send. `FREECRAWL_API_KEYS` takes several, comma-separated. At least 16 characters each.                         |
| `FREECRAWL_API_HOST`                   | `127.0.0.1`            | Interface to listen on. Use `0.0.0.0` to accept outside connections (put TLS in front).                                         |
| `FREECRAWL_API_PORT`                   | `8787`                 | Port.                                                                                                                           |
| `FREECRAWL_API_DATA_DIR`               | `./freecrawl-api-data` | Holds `crawls/<id>.seoproject` and `jobs.json`.                                                                                 |
| `FREECRAWL_API_MAX_CONCURRENT_CRAWLS`  | `2`                    | Crawls that run at the same time. More wait in a queue.                                                                         |
| `FREECRAWL_API_MAX_QUEUED_CRAWLS`      | `20`                   | Crawls that may wait. Past this, `POST /v1/crawls` answers `429`.                                                               |
| `FREECRAWL_API_DEFAULT_MAX_URLS`       | `500`                  | Page limit when a request sets none.                                                                                            |
| `FREECRAWL_API_MAX_URLS_LIMIT`         | `10000`                | Highest `maxUrls` a request may ask for.                                                                                        |
| `FREECRAWL_API_MAX_CONCURRENCY_LIMIT`  | `20`                   | Highest `maxConcurrency` a request may ask for.                                                                                 |
| `FREECRAWL_API_MAX_RPS_LIMIT`          | `20`                   | Highest `maxRps` a request may ask for.                                                                                         |
| `FREECRAWL_API_RATE_LIMIT_PER_MINUTE`  | `120`                  | Requests each key may make per minute. `0` turns the limit off.                                                                 |
| `FREECRAWL_API_CRAWL_LIMIT_PER_HOUR`   | `30`                   | Crawls each key may start per hour. `0` turns the limit off.                                                                    |
| `FREECRAWL_API_ALLOWED_HOSTS`          | empty                  | Internal hosts crawls may reach anyway, comma-separated, as `host` or `host:port` (for example `intranet.local,10.0.0.5:8080`). |
| `FREECRAWL_API_ALLOW_PRIVATE_NETWORKS` | `false`                | `true` turns the network guard off, so crawls may reach any address. Only for a server that can reach nothing private.          |

`FREECRAWL_API_LOCAL_MODE=true` is for one person on their own computer (the web app): it turns both rate limits off and raises the page limit to 1,000,000. The server then only accepts a loopback host.

Finished crawls survive a restart. Crawls that were running or queued when the server stopped come back as `interrupted`. On `SIGINT` / `SIGTERM` the server stops running crawls and saves what they fetched.

## Calling it

Every endpoint except `/health` needs the key, as `Authorization: Bearer <key>` or `X-API-Key: <key>`. Errors come back as `{"error": {"code", "message", "field"?}}`.

Each answer to a keyed request carries `X-RateLimit-Limit` and `X-RateLimit-Remaining`. The allowance refills smoothly over the minute rather than all at once. Past it, the answer is `429` with code `rate_limited` and a `Retry-After` header in seconds. Starting crawls has its own hourly allowance per key: past it, `POST /v1/crawls` answers `429` with code `crawl_limit_exceeded` and `Retry-After`. A request refused for another reason, such as a bad field, does not use up a crawl.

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

Only `url` is required. `scope` is one of `subdomain`, `subfolder`, `all-subdomains`, `exact-url`. Patterns are regular expressions tested against the full URL. Unknown fields are refused. A `url` whose host is or resolves to a private address is refused with `400` and code `blocked_address` (see below).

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

## Internal addresses are blocked

By default, crawls cannot reach your own network or the machine the server runs on. Every connection a crawl makes goes through a small proxy inside the server, on `127.0.0.1`, which looks the host up itself and refuses it when any address the name resolves to is private or reserved:

- IPv4 loopback, private ranges (`10/8`, `172.16/12`, `192.168/16`), carrier NAT (`100.64/10`), link-local including cloud metadata at `169.254.169.254`, `0/8`, documentation, benchmark, multicast and reserved ranges.
- IPv6 loopback and unspecified, unique local (`fc00::/7`), link-local, site-local, multicast, documentation, and IPv4 addresses wrapped in IPv6 (`::ffff:…`, NAT64, 6to4, Teredo), which are judged by the IPv4 address inside.

Because the check runs on every connection, a redirect to an internal address and a link to one are refused just like a start URL. The proxy then connects to the exact address it checked, so a DNS answer that changes between the check and the connection cannot slip through. A refused page shows up in the crawl as failed, and the server logs the refusal.

Two side effects: the TLS certificate check that the desktop app runs is off for API crawls, because it opens its own connections outside the proxy, and crawls ignore `HTTPS_PROXY` and connect straight out. To crawl a chosen internal site on purpose, list it in `FREECRAWL_API_ALLOWED_HOSTS`.

## Not there yet

Every key sees and can manage every crawl. Keys are separate for the rate limits only, so give keys only to people you would let see each other's crawls.

## Tests

```bash
npm run build && npx vitest run apps/api-server
```

The tests crawl a small site served from the test process, so they need no network access. A second local server plays an internal service, and the tests check that crawls cannot reach it by link, redirect or name.
