# Rx-Tx

خدمة مستقلة لربط Rany مع Team-X بتصريح صاحب المصدر. المرحلة الأولى: اختبار الاتصال فقط، وليست Proxy مفتوحة.

## Vercel
Import Git Repository → Rx-Tx → Framework Preset: Other. Use Node.js 22; leave build and output directory overrides unset.

Environment Variables (Production):
- TEAMX_ACCESS_APPROVED: true only once Team-X's administrator authorizes this deployment.

GET /api/health: local status, no upstream calls.
GET /api/check: fixed-route public trial diagnostics; no key needed. GET /api/console: mobile test page. Results are cached for two minutes per instance; this is not a global rate limit. Restore authentication before adding real content endpoints.
Returns HTTP status, elapsed time and challenge indicator, not upstream HTML. Stops on first denial or failure. No retries, alternate hosts, challenge bypass or arbitrary URLs.
No secrets in Git. No public image relay. If denied, contact Team-X to authorize the deployment or provide an approved API.

`npm test` runs offline tests without dependencies. Rany's main repository remains unchanged. Add the series/chapter integration only after approved connectivity succeeds.

## Connection recovery

Open `/api/console` to see Arabic guidance for challenges, access denials, rate limits, redirects, timeouts and unexpected content types. Technical details include the source Ray ID when available. The reader links to diagnostics and surfaces challenge messages instead of a generic HTTP error.

The check endpoint exposes `nextCheckAt`; the console disables repeat checks until then. Per-instance diagnostic caching honors valid `Retry-After` values (up to 24 hours, with a two-minute minimum). This is not a distributed rate limiter and does not throttle the sample reader endpoints.

No live bypass trials were performed. Recovery is not an automatic challenge solver: opening the source is a fallback for the visitor, not proof that Vercel has been authorized. Challenge pages cannot be embedded in cross-origin iframes, and browser clearance does not automatically transfer to the server. An approved upstream API or a narrowly scoped exception configured by the source administrator is needed when server access remains blocked.

References: [Challenge detection](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/), [Challenge limitations](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/).
