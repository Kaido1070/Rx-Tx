# Rx-Tx

خدمة مستقلة لربط Rany مع Team-X بتصريح صاحب المصدر. توفر فحص اتصال ووسيط HTML خاصًا متوافقًا مع راني.

## Vercel
Import Git Repository → Rx-Tx → Framework Preset: Other. Use Node.js 22; leave build and output directory overrides unset.

Environment Variables (Production):
- TEAMX_ACCESS_APPROVED: true only once Team-X's administrator authorizes this deployment.
- RX_TX_SHARED_SECRET: a random secret of at least 32 characters, shared with Rany's server only.

GET /api/health: local status, no upstream calls.
GET /api/check: fixed-route public trial diagnostics; no key needed. GET /api/console: mobile test page. Results are cached for two minutes per instance; this is not a global rate limit. Restore authentication before adding real content endpoints.
Returns HTTP status, elapsed time and challenge indicator, not upstream HTML. Stops on first denial or failure. No retries, alternate hosts, challenge bypass or arbitrary URLs.
No secrets in Git. No public image relay. If denied, contact Team-X to authorize the deployment or provide an approved API.

`npm test` runs offline tests without dependencies. Rany's source keys, reader progress and database schema remain unchanged.

## Rany integration (rany-html-v1)

`GET /api/relay?kind=html&url=<encoded Team-X page URL>` accepts `Authorization: Bearer <RX_TX_SHARED_SECRET>`. Optional `referer` must also be a reviewed Team-X page. Successful responses are the original HTML, not chapter JSON; Rany keeps its existing parsers and `tx:<slug>` identities. Only home, series catalogue, search, series detail and numeric chapter routes are accepted. Image/admin URLs and arbitrary destinations are refused.

Configure these variables on Rany's Cloudflare Pages **production** environment, then retry its production deployment:

| Variable | Value |
| --- | --- |
| RX_TX_ORIGIN | Rx-Tx production origin, e.g. `https://rx-tx-ebon.vercel.app` (no `/api` path) |
| RX_TX_SHARED_SECRET | The same secret configured on Rx-Tx; store encrypted |
| RX_TX_PROTECTION_BYPASS | A Vercel automation protection secret for this project; store encrypted |
| RX_TX_ENABLED | `canary` for the admin only initially; `true` after verification |

Keep Vercel Deployment Protection enabled. Rany already sends `x-vercel-protection-bypass` when configured. Never put either secret in browser code or Git.

Verification order: health contract `rany-html-v1`; unauthenticated relay returns 401; authenticated relay returns HTML with a real series/chapter; use Rany's existing `teamx-diagnostic` action; open an existing saved `tx:` story and check resume position before enabling for everyone. Public `/api/check` only tests Vercel-to-source connectivity, not the Rany relay credentials.

The relay only buffers HTML in memory (maximum 3 MB per response), caches successful HTML for two minutes per instance (up to 16 MB/128 entries), and coalesces identical requests. It stores no chapter images. Images retain Rany's existing `/api/source/image` path to the source CDN, outside this Vercel relay. This is not a distributed rate limiter.

Rollback: set `RX_TX_ENABLED=false` on Rany and redeploy. Do not change source keys, chapter identifiers or reading-progress records.

## Connection recovery

Open `/api/console` to see Arabic guidance for challenges, access denials, rate limits, redirects, timeouts and unexpected content types. Technical details include the source Ray ID when available. The reader links to diagnostics and surfaces challenge messages instead of a generic HTTP error.

The check endpoint exposes `nextCheckAt`; the console disables repeat checks until then. Per-instance diagnostic caching honors valid `Retry-After` values (up to 24 hours, with a two-minute minimum). This is not a distributed rate limiter and does not throttle the sample reader endpoints.

No live bypass trials were performed. Recovery is not an automatic challenge solver: opening the source is a fallback for the visitor, not proof that Vercel has been authorized. Challenge pages cannot be embedded in cross-origin iframes, and browser clearance does not automatically transfer to the server. An approved upstream API or a narrowly scoped exception configured by the source administrator is needed when server access remains blocked.

References: [Challenge detection](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/), [Challenge limitations](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/).
