#!/usr/bin/env node
// Team-X full-catalogue crawler. Run: node scripts/teamx-crawl.js --help
import { parseArgs } from "node:util";
import {
  createClient, createStore, crawlSeriesList, crawlSeries, crawlPages, downloadImages, StopCrawl,
} from "../lib/crawler.js";

const HELP = `
سحب كتالوج Team-X كامل (بإذن صاحب الموقع)

الاستخدام:
  node scripts/teamx-crawl.js <command> [options]

الأوامر:
  list        قائمة كل الأعمال              → series.json
  chapters    تفاصيل + كل فصول كل عمل        → series/<slug>.json
  pages       روابط صور كل فصل               (تُضاف داخل series/<slug>.json)
  download    تنزيل الصور نفسها              → images/<slug>/<chapter>/001.jpg
  all         list + chapters + pages  (+ download مع --download)

الخيارات:
  --out <dir>          مجلد الحفظ (افتراضي: teamx-data)
  --series a,b         أعمال محددة فقط (slug من الرابط /series/<slug>)
  --limit <n>          أول n عمل فقط (للتجربة)
  --delay <ms>         أقل فاصل بين الطلبات (افتراضي 700 ≈ 1.4 طلب/ث)
  --concurrency <n>    طلبات متوازية (افتراضي 2)
  --refresh            إعادة السحب من الصفر بدل التحديث التزايدي
  --download           مع all: نزّل الصور أيضاً
  --user-agent <ua>    User-Agent يتفق عليه مع إدارة الموقع (أو TEAMX_USER_AGENT)

الإيقاف والاستكمال: Ctrl+C في أي وقت، وإعادة نفس الأمر تكمل من حيث توقف.
`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", default: "teamx-data" },
    series: { type: "string" },
    limit: { type: "string" },
    delay: { type: "string", default: "700" },
    concurrency: { type: "string", default: "2" },
    refresh: { type: "boolean", default: false },
    download: { type: "boolean", default: false },
    "user-agent": { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const command = positionals[0];
if (opt.help || !["list", "chapters", "pages", "download", "all"].includes(command)) {
  console.log(HELP);
  process.exit(opt.help ? 0 : 1);
}

const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const client = createClient({
  delayMs: Math.max(100, Number(opt.delay) || 700),
  concurrency: Math.max(1, Math.min(8, Number(opt.concurrency) || 2)),
  userAgent: opt["user-agent"] || process.env.TEAMX_USER_AGENT || undefined,
  log,
});
const store = createStore(opt.out);

async function targets() {
  let slugs;
  if (opt.series) {
    slugs = opt.series.split(",").map((s) => s.trim()).filter(Boolean);
  } else {
    let index = await store.readJson("series.json", undefined);
    // list/all always re-read the archive so new series are picked up.
    if (!index || command === "list" || command === "all") {
      log("fetching series archive…");
      await crawlSeriesList(client, store, { log });
      index = await store.readJson("series.json");
    }
    slugs = index.series.map((s) => s.slug);
  }
  if (opt.limit) slugs = slugs.slice(0, Number(opt.limit));
  return slugs;
}

const started = Date.now();
try {
  const slugs = await targets();
  if (command !== "list") {
    log(`${slugs.length} series to process (${command})`);
    for (const [i, slug] of slugs.entries()) {
      log(`[${i + 1}/${slugs.length}] ${slug}`);
      if (command === "chapters" || command === "all") await crawlSeries(client, store, slug, { log, refresh: opt.refresh });
      if (command === "pages" || command === "all") await crawlPages(client, store, slug, { log, refresh: opt.refresh });
      if (command === "download" || (command === "all" && opt.download)) await downloadImages(client, store, slug, { log });
    }
  }
  log(`done: ${client.stats().requests} requests in ${Math.round((Date.now() - started) / 1000)}s → ${store.path("")}`);
} catch (e) {
  if (e instanceof StopCrawl) {
    log(`STOPPED (${e.message}). Progress is saved; rerun the same command to resume.`);
    process.exit(2);
  }
  throw e;
}
