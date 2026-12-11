// On-demand library over the crawl store. Built to keep load on Team-X as
// low as possible while serving many readers:
//  - a chapter's image list is fetched only when someone opens it, then
//    kept forever (published chapters do not change);
//  - concurrent requests for the same thing share one upstream request;
//  - a series' chapter list is refreshed at most once per `seriesTtlMs`
//    (incremental: usually one request), the catalogue via the site's
//    "latest chapters" feed at most once per `feedTtlMs`;
//  - only slugs/chapters we already know are fetched (no arbitrary URLs);
//  - when the shared queue is full, new upstream work is refused (busy);
//  - after a block/challenge/rate-limit, upstream is paused and only
//    stored data is served.
import {
  StopCrawl, crawlSeries, fetchChapterPages, findUpdatedSeries, safeName,
} from "./crawler.js";
import { TEAMX_BASE } from "./teamx-catalog.js";

export class LibraryError extends Error {
  constructor(code, status, retryAfter) { super(code); this.code = code; this.status = status; this.retryAfter = retryAfter; }
}

export function createLibrary({
  store,
  client,
  log = () => {},
  offline = false,
  seriesTtlMs = 60 * 60e3,
  feedTtlMs = 60 * 60e3,
  feedPages = 2,
  maxQueue = 12,
  seriesPagesPerCall = 8, // ~12s at 1.5s/request: fits a serverless time limit
  pauseMs = 30 * 60e3,
  now = () => Date.now(),
} = {}) {
  const inflight = new Map();
  const locks = new Map();
  let pausedUntil = 0;
  let lastFeedCheck = 0;
  let summaryCache;

  // Same key → same promise: one upstream request however many readers wait.
  function once(key, fn) {
    if (!inflight.has(key)) inflight.set(key, Promise.resolve().then(fn).finally(() => inflight.delete(key)));
    return inflight.get(key);
  }
  // Serialize read-modify-write of one series file.
  function withLock(slug, fn) {
    const prev = locks.get(slug) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    locks.set(slug, next.finally(() => { if (locks.get(slug) === next) locks.delete(slug); }));
    return next;
  }
  function canFetch() {
    if (offline) return false;
    return now() >= pausedUntil;
  }
  function ensureCapacity() {
    if (client.pending() >= maxQueue) throw new LibraryError("BUSY", 503, 15);
  }
  async function upstream(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof StopCrawl && e.code !== "BUDGET") {
        pausedUntil = now() + pauseMs;
        log(`upstream paused for ${Math.round(pauseMs / 60e3)} min: ${e.message}`);
      }
      throw e;
    }
  }

  const seriesFile = (slug) => `series/${safeName(slug)}.json`;
  const readSeries = (slug) => store.readJson(seriesFile(slug), undefined);
  const age = (iso) => (iso ? now() - Date.parse(iso) : Infinity);

  async function index() {
    return (await store.readJson("series.json", undefined)) ?? { series: [] };
  }
  async function isKnown(slug) {
    if (await readSeries(slug)) return true;
    return (await index()).series.some((s) => s.slug === slug);
  }

  // Catalogue freshness from the site's feed: refreshes series we already
  // hold and adds brand-new series to the index. Never crawls the rest.
  async function refreshFromFeed() {
    if (!canFetch() || now() - lastFeedCheck < feedTtlMs) return;
    lastFeedCheck = now();
    await once("feed", () => upstream(async () => {
      const updated = await findUpdatedSeries(client, store, { log, maxPages: feedPages, onlyKnown: true });
      if (updated.discovered.length) {
        await withLock("__index__", async () => {
          const idx = await index();
          const have = new Set(idx.series.map((s) => s.slug));
          const added = updated.discovered.filter((s) => !have.has(s.slug))
            .map((s) => ({ slug: s.slug, title: s.title, url: `${TEAMX_BASE}/series/${s.slug}` }));
          if (added.length) {
            idx.series.unshift(...added);
            idx.count = idx.series.length;
            await store.writeJson("series.json", idx);
          }
        });
      }
      for (const u of updated) {
        await withLock(u.slug, () => crawlSeries(client, store, u.slug, { log }));
      }
      summaryCache = undefined;
    })).catch((e) => log(`feed refresh failed: ${e.message}`));
  }

  async function summary() {
    await refreshFromFeed();
    if (summaryCache && now() - summaryCache.at < 5000) return summaryCache.value;
    const idx = await index();
    const files = await store.list("series", ".json");
    const details = new Map();
    for (const f of files) {
      const d = await store.readJson(`series/${f}`, undefined);
      if (d?.slug) details.set(d.slug, d);
    }
    const bySlug = new Map(idx.series.map((s) => [s.slug, s]));
    const order = [...new Set([...idx.series.map((s) => s.slug), ...details.keys()])];
    const series = order.map((slug) => {
      const base = bySlug.get(slug) ?? {};
      const d = details.get(slug);
      const chapters = d?.chapters ?? [];
      const dates = chapters.map((c) => c.date).filter(Boolean).sort();
      return {
        slug,
        title: d?.title || base.title || slug,
        cover: d?.cover || base.cover,
        type: d?.type, status: d?.status, genres: d?.genres ?? [],
        crawled: Boolean(d),
        chapterCount: d ? chapters.length : null,
        lockedCount: chapters.filter((c) => c.locked).length,
        withPages: chapters.filter((c) => Array.isArray(c.pages) && c.pages.length).length,
        latest: chapters[0]?.number,
        updated: dates.at(-1),
      };
    });
    const value = { crawledAt: idx.crawledAt, count: series.length, series };
    summaryCache = { at: now(), value };
    return value;
  }

  // Series details + chapter list; fetched/refreshed on demand.
  async function series(slug, { maxAgeMs = seriesTtlMs } = {}) {
    let d = await readSeries(slug);
    // A partially loaded list keeps loading (in bounded chunks) on each visit.
    if (d && !d.partial && age(d.crawledAt) < maxAgeMs) return d;
    if (!d && !(await isKnown(slug))) throw new LibraryError("NOT_FOUND", 404);
    if (!canFetch()) {
      if (d) return d;
      throw new LibraryError("UPSTREAM_PAUSED", 503, 300);
    }
    try {
      if (!inflight.has(`s:${slug}`)) ensureCapacity();
      const fresh = await once(`s:${slug}`, () => upstream(() => withLock(slug, () => crawlSeries(client, store, slug, { log, maxPages: d ? seriesPagesPerCall : 2 }))));
      summaryCache = undefined;
      if (fresh) return fresh;
      if (d) return d;
      throw new LibraryError("NOT_FOUND", 404);
    } catch (e) {
      if (d) return d; // serve what we have rather than fail
      if (e instanceof LibraryError) throw e;
      throw new LibraryError(e instanceof StopCrawl ? "UPSTREAM_PAUSED" : "UPSTREAM_ERROR", 503, 60);
    }
  }

  // One chapter: image list fetched once, on first open, then stored.
  async function chapter(slug, number) {
    number = String(number);
    // Opening a chapter does not refresh the series when it is already listed.
    let d = (await readSeries(slug)) ?? (await series(slug));
    let i = d.chapters.findIndex((c) => String(c.number) === number);
    if (i < 0) {
      // Possibly newer than our last check, or in a part not loaded yet.
      d = await series(slug, { maxAgeMs: 5 * 60e3 });
      i = d.chapters.findIndex((c) => String(c.number) === number);
      if (i < 0) throw d.partial ? new LibraryError("LOADING", 503, 5) : new LibraryError("NOT_FOUND", 404);
    }
    let c = d.chapters[i];
    if (!c.locked && !Array.isArray(c.pages) && !c.missing) {
      if (!canFetch()) throw new LibraryError("UPSTREAM_PAUSED", 503, 300);
      try {
        if (!inflight.has(`c:${slug}/${number}`)) ensureCapacity();
        await once(`c:${slug}/${number}`, () => upstream(async () => {
          const pages = await fetchChapterPages(client, c.url, d.url);
          await withLock(slug, async () => {
            const latest = await readSeries(slug);
            const target = latest?.chapters.find((x) => String(x.number) === number);
            if (!target) return;
            if (pages === null) target.missing = true;
            else { target.pages = pages; target.pageCount = pages.length; if (!pages.length) target.empty = true; }
            await store.writeJson(seriesFile(slug), latest);
          });
        }));
      } catch (e) {
        if (e instanceof LibraryError) throw e;
        throw new LibraryError(e instanceof StopCrawl ? "UPSTREAM_PAUSED" : "UPSTREAM_ERROR", 503, 60);
      }
      summaryCache = undefined;
      d = await readSeries(slug);
      i = d.chapters.findIndex((x) => String(x.number) === number);
      c = d.chapters[i];
    }
    const neighbour = (j) => (j >= 0 && j < d.chapters.length ? d.chapters[j].number : undefined);
    return { series: d, chapter: c, next: neighbour(i - 1), prev: neighbour(i + 1) };
  }

  return { summary, series, chapter, refreshFromFeed, status: () => ({ pausedUntil, offline, pending: client.pending() }) };
}
