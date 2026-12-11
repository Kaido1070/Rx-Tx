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

## سحب كتالوج Team-X كامل (Crawler)

أداة سطر أوامر (Node 22، بدون أي مكتبات) تسحب كل الأعمال ← كل الفصول ← روابط صور كل فصل، وتنزيل الصور اختياري. تُشغَّل على جهازك أو سيرفر، وليس على Vercel.

```bash
npm run crawl -- all --limit 3                       # تجربة على أول 3 أعمال
npm run crawl -- all                                 # الكتالوج كامل (بيانات + روابط الصور)
npm run crawl -- all --download                      # ومعها تنزيل الصور
npm run crawl -- all --series demonic-emperor        # عمل محدد
npm run crawl -- chapters && npm run crawl -- pages  # تحديث دوري: يجلب الجديد فقط
```

الناتج في `teamx-data/` (مستثنى من Git):
- `series.json`: كل الأعمال (slug، العنوان، الغلاف، الرابط).
- `series/<slug>.json`: التفاصيل (الوصف، التصنيفات، النوع، الحالة، الرسام) وكل الفصول `{number, title, url, date, locked, pages[]}`.
- `images/<slug>/<chapter>/001.jpg`: عند `download`.

السلوك:
- **استكمال تلقائي**: أوقفه بـ Ctrl+C وأعد نفس الأمر يكمل. إعادة `chapters` تجلب الفصول الجديدة فقط (تتوقف عند أول فصل معروف). استخدم `--refresh` للسحب من الصفر.
- **مهذب مع السيرفر**: طابور واحد، 700ms بين الطلبات افتراضياً (`--delay`)، طلبان متوازيان (`--concurrency`)، إعادة المحاولة مع backoff على 429/5xx واحترام `Retry-After`.
- **يتوقف ولا يتحايل**: عند 403 أو صفحة تحدي Cloudflare يتوقف ويحفظ التقدم. اطلب من إدارة Team-X إضافة الـ IP أو الـ User-Agent (`--user-agent` أو `TEAMX_USER_AGENT`) لقائمة السماح.
- **الفصول المقفلة (المدفوعة)** تُسجَّل بـ `locked: true` ولا تُسحب صورها.

المحددات مأخوذة من الموقع الحالي ومطابقة لمصدر TeamX المجتمعي في Keiyoushi (`div.bsx`، `div.chapter-card[data-number][data-date]`، `ul.pagination`، `div.image_list img.manga-chapter-img`). إصلاح مرافق: كان المحلل القديم يُسقط آخر صفحة من بعض الفصول بسبب `</div>` زائد في HTML الموقع؛ القارئ التجريبي يستخدم الآن المحلل الجديد.
