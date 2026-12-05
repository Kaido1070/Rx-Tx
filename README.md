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

## Proposed Rany integration (disabled until approved and configured)
The private GET /api/relay endpoint is for Rany's server only. It accepts kind=html or image, an exact Team-X URL, and an optional approved source referer. It requires TEAMX_ACCESS_APPROVED=true and RX_TX_SHARED_SECRET (at least 32 characters; same secret on Rany). Do not put the secret in client code. No automatic fallback around upstream denials, no cookies or arbitrary hosts, no shared public cache. Images are original JPEG/PNG/WebP bytes; files above 4.2 MB return a bounded error, not a lower-quality image. HTML is limited to 2.5 MB. Verify with an approved source deployment and a Rany preview before production.
