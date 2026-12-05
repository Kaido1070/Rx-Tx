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
