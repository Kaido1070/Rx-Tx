#!/usr/bin/env node
// Team-X full-catalogue crawler. Run: node scripts/teamx-crawl.js --help
import { parseArgs } from "node:util";
import {
  createClient, createStore, crawlSeriesList, crawlSeries, crawlPages, downloadImages,
  findUpdatedSeries, StopCrawl,
} from "../lib/crawler.js";

const HELP = `
سحب كتالوج Team-X (بإذن صاحب الموقع)

الاستخدام:
  node scripts/teamx-crawl.js <command> [options]

الأوامر:
  all         أول سحب كامل: الأعمال + الفصول + روابط الصور (+ الصور مع --download)
  update      الجديد فقط: يقرأ "اخر الفصول" من الرئيسية ويسحب الفصول الجديدة فقط
  list        قائمة الأعمال فقط              → series.json
  chapters    تفاصيل وفصول كل عمل            → series/<slug>.json
  pages       روابط صور الفصول الناقصة
  download    تنزيل الصور                    → images/<slug>/<chapter>/001.jpg

السرعة والتوزيع على أيام:
  --delay <ms>         فاصل بين الطلبات (افتراضي 1500 = طلب كل 1.5 ثانية)
  --concurrency <n>    طلبات بنفس الوقت (افتراضي 1)
  --budget <n>         أقصى عدد طلبات لهذا التشغيل، ثم يوقف ويحفظ (مثال: 3000 يومياً)
  --fresh-hours <h>    مع all: تخطَّ الأعمال اللي انفحصت خلال آخر h ساعة (افتراضي 20)
  --update-pages <n>   مع update: أقصى صفحات من "اخر الفصول" (افتراضي 10)

خيارات أخرى:
  --out <dir>          مجلد الحفظ (افتراضي teamx-data)
  --series a,b         أعمال محددة فقط
  --limit <n>          أول n عمل فقط
  --refresh            سحب من الصفر بدل التحديث
  --download           مع all/update: نزّل الصور أيضاً
  --user-agent <ua>    (أو TEAMX_USER_AGENT)

إذا طلب الموقع التبطئة (429/503) ينتظر لحاله (30ث ← 15د) ويكمل.
عند حظر 403 أو صفحة تحدي يوقف ويحفظ. أعد نفس الأمر للاستكمال.
`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", default: "teamx-data" },
    series: { type: "string" },
    limit: { type: "string" },
    delay: { type: "string", default: "1500" },
    concurrency: { type: "string", default: "1" },
    budget: { type: "string" },
    "fresh-hours": { type: "string", default: "20" },
    "update-pages": { type: "string", default: "10" },
    refresh: { type: "boolean", default: false },
    download: { type: "boolean", default: false },
    "user-agent": { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const command = positionals[0];
if (opt.help || !["list", "chapters", "pages", "download", "all", "update"].includes(command)) {
  console.log(HELP);
  process.exit(opt.help ? 0 : 1);
}

const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d);
const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const client = createClient({
  delayMs: Math.max(250, num(opt.delay, 1500)),
  concurrency: Math.max(1, Math.min(4, num(opt.concurrency, 1))),
  budget: opt.budget ? Math.max(1, num(opt.budget, Infinity)) : Infinity,
  userAgent: opt["user-agent"] || process.env.TEAMX_USER_AGENT || undefined,
  log,
});
const store = createStore(opt.out);
const freshHours = opt.refresh ? 0 : Math.max(0, num(opt["fresh-hours"], 20));

async function catalogue() {
  if (opt.series) return opt.series.split(",").map((s) => s.trim()).filter(Boolean);
  let index = await store.readJson("series.json", undefined);
  if (!index?.complete || command === "list" || command === "all") {
    await crawlSeriesList(client, store, { log, freshHours: command === "list" ? 0 : freshHours });
    index = await store.readJson("series.json");
  }
  return index.series.map((s) => s.slug);
}

async function processSeries(slugs, { chapters, pages, download, fresh = 0 }) {
  for (const [i, slug] of slugs.entries()) {
    log(`[${i + 1}/${slugs.length}] ${slug}`);
    if (chapters) await crawlSeries(client, store, slug, { log, refresh: opt.refresh, freshHours: fresh });
    if (pages) await crawlPages(client, store, slug, { log, refresh: opt.refresh });
    if (download) await downloadImages(client, store, slug, { log });
  }
}

const started = Date.now();
try {
  if (command === "update") {
    const updated = await findUpdatedSeries(client, store, { log, maxPages: Math.max(1, num(opt["update-pages"], 10)) });
    let slugs = updated.map((u) => u.slug);
    if (opt.series) { const only = new Set(opt.series.split(",")); slugs = slugs.filter((s) => only.has(s)); }
    if (opt.limit) slugs = slugs.slice(0, num(opt.limit, slugs.length));
    for (const u of updated) if (slugs.includes(u.slug)) log(`  new: ${u.slug} → ${u.chapters.join(", ")}`);
    // Make sure series that are new to us appear in series.json too.
    const index = await store.readJson("series.json", undefined);
    if (index) {
      const have = new Set(index.series.map((s) => s.slug));
      const added = updated.filter((u) => !have.has(u.slug));
      if (added.length) {
        index.series.unshift(...added.map((u) => ({ slug: u.slug, title: u.title, url: `https://fareeqx.com/series/${u.slug}` })));
        index.count = index.series.length;
        await store.writeJson("series.json", index);
      }
    }
    await processSeries(slugs, { chapters: true, pages: true, download: opt.download });
  } else {
    let slugs = await catalogue();
    if (opt.limit) slugs = slugs.slice(0, num(opt.limit, slugs.length));
    if (command !== "list") {
      log(`${slugs.length} series to process (${command})`);
      await processSeries(slugs, {
        chapters: command === "chapters" || command === "all",
        pages: command === "pages" || command === "all",
        download: command === "download" || (command === "all" && opt.download),
        fresh: command === "all" ? freshHours : 0,
      });
    }
  }
  log(`done: ${client.stats().requests} requests in ${Math.round((Date.now() - started) / 1000)}s → ${store.path("")}`);
} catch (e) {
  if (e instanceof StopCrawl) {
    log(`STOPPED (${e.message}). ${client.stats().requests} requests this run. Progress is saved; rerun the same command to continue.`);
    process.exit(e.code === "BUDGET" ? 0 : 2);
  }
  throw e;
}
