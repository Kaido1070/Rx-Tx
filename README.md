# Rx-Tx

خدمة مستقلة لربط Rany مع Team-X بتصريح صاحب المصدر. المرحلة الأولى: اختبار الاتصال فقط، وليست Proxy مفتوحة.

## Vercel
Import Git Repository → Rx-Tx → Framework Preset: Other. Use Node.js 22; leave build and output directory overrides unset.

Environment Variables (Production):
- RX_TX_KEY: random secret, at least 32 characters. Keep server-side only.
- TEAMX_ACCESS_APPROVED: true only once Team-X's administrator authorizes this deployment.

GET /api/health: local status, no upstream calls.
GET /api/check: authenticated fixed-route diagnostics. Send Authorization: Bearer <RX_TX_KEY>.
Returns HTTP status, elapsed time and challenge indicator, not upstream HTML. Stops on first denial or failure. No retries, alternate hosts, challenge bypass or arbitrary URLs.
No secrets in Git. No public image relay. If denied, contact Team-X to authorize the deployment or provide an approved API.

`npm test` runs offline tests without dependencies. Rany's main repository remains unchanged. Add the series/chapter integration only after approved connectivity succeeds.
