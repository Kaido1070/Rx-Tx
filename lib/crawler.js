// Resumable, rate-limited crawler for the whole Team-X catalogue.
// Polite by default: one shared request queue, a minimum gap between
// requests, backoff on 429/5xx, and a hard stop on 403 or a challenge page
// (no bypass attempts). Every stage writes its result to disk as it goes,
// so an interrupted run continues where it stopped.
import { mkdir, readFile, readdir, rename, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  TEAMX_BASE, parseSeriesList, parseSeriesDetails, parseChapterCards,
  parseChapterPages, parseLatestUpdates, lastPageNumber, hasNextPage, isChallenge,
} from "./teamx-catalog.js";

export class StopCrawl extends Error {
  constructor(code, detail) { super(`${code}${detail ? `: ${detail}` : ""}`); this.code = code; }
}

const IMAGE_HOSTS = new Set(["fareeqx.com", "www.fareeqx.com", "cdn.fareeqx.com"]);

// Waits used when the site answers 429/503: the server asked us to slow down,
// so cool off for a while and continue on our own instead of giving up.
export const COOLDOWNS_MS = [30e3, 60e3, 120e3, 300e3, 600e3, 900e3];

export function createClient({
  fetcher = fetch,
  delayMs = 1500,
  concurrency = 1,
  retries = 4,
  rateLimitRetries = COOLDOWNS_MS.length + 2,
  budget = Infinity,
  timeoutMs = 30000,
  userAgent = "Rx-Tx authorized crawler/0.4 (+approved by Team-X)",
  log = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let active = 0;
  let nextSlot = 0;
  const waiting = [];
  let requests = 0;
  let cooldowns = 0;

  async function acquire() {
    if (active >= concurrency) await new Promise((r) => waiting.push(r));
    active++;
    const now = Date.now();
    const wait = Math.max(0, nextSlot - now);
    nextSlot = Math.max(now, nextSlot) + delayMs;
    if (wait) await sleep(wait);
  }
  function release() {
    active--;
    waiting.shift()?.();
  }

  // One attempt. Returns {done: result} or {retry: kind, retryAfter}.
  async function attempt(url, { accept, referer, binary }) {
    // Budget is checked per request so a run stops cleanly at its quota;
    // everything fetched so far is already on disk.
    await acquire();
    try {
      // Checked after queueing, so requests already waiting count against it.
      if (requests >= budget) throw new StopCrawl("BUDGET", `${budget} requests used — rerun later to continue`);
      requests++;
      let response;
      try {
        response = await fetcher(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Accept: accept ?? "text/html,application/xhtml+xml",
            "User-Agent": userAgent,
            ...(referer ? { Referer: referer } : {}),
          },
        });
      } catch (error) {
        return { retry: "network", error };
      }
      const drop = () => response.body?.cancel().catch(() => {});
      if (response.status === 403 || response.headers.get("cf-mitigated") === "challenge") {
        await drop();
        throw new StopCrawl("BLOCKED", `${response.status} on ${url}`);
      }
      if (response.status === 429 || response.status === 503) {
        await drop();
        return { retry: "slow-down", status: response.status, retryAfter: response.headers.get("retry-after") };
      }
      if (response.status >= 500) {
        await drop();
        return { retry: "server", status: response.status };
      }
      if (response.status === 404) { await drop(); return { done: { status: 404 } }; }
      if (!response.ok) { await drop(); throw new Error(`HTTP ${response.status} ${url}`); }
      if (binary) {
        return { done: { status: response.status, body: Buffer.from(await response.arrayBuffer()), type: response.headers.get("content-type") } };
      }
      const text = await response.text();
      if (isChallenge(text, response)) throw new StopCrawl("CHALLENGE", url);
      return { done: { status: response.status, text, url: response.url || url } };
    } finally {
      release();
    }
  }

  let inflight = 0;
  async function request(url, opts = {}) {
    inflight++;
    try { return await requestInner(url, opts); } finally { inflight--; }
  }

  async function requestInner(url, opts) {
    let errors = 0;
    let slowDowns = 0;
    for (;;) {
      const r = await attempt(url, opts);
      if (r.done) { if (slowDowns) cooldowns = 0; return r.done; }
      if (r.retry === "slow-down") {
        if (slowDowns >= rateLimitRetries) throw new StopCrawl("RATE_LIMITED", `still ${r.status} after ${slowDowns} cool-downs on ${url}`);
        // Escalate across requests too: repeated slow-downs mean we are still too fast.
        const step = Math.max(slowDowns, cooldowns);
        const header = retryAfterMs(r.retryAfter);
        const ms = header ?? COOLDOWNS_MS[Math.min(step, COOLDOWNS_MS.length - 1)];
        slowDowns++;
        cooldowns = Math.min(cooldowns + 1, COOLDOWNS_MS.length - 1);
        await pause(ms, `site asked to slow down (${r.status})`, url);
        continue;
      }
      if (errors >= retries) {
        throw new Error(r.retry === "network" ? `NETWORK ${url}: ${r.error?.message ?? r.error}` : `HTTP ${r.status} ${url}`);
      }
      await pause(Math.min(60000, 2000 * 2 ** errors), r.retry === "network" ? "network error" : `server ${r.status}`, url);
      errors++;
    }
  }

  async function pause(ms, why, url) {
    log(`  waiting ${Math.round(ms / 1000)}s: ${why} — ${url}`);
    // Push the whole queue back (not just this request); acquire() does the waiting.
    nextSlot = Math.max(nextSlot, Date.now() + ms);
  }

  // pending(): requests queued or running, so callers can refuse new work when busy.
  return { request, stats: () => ({ requests }), pending: () => inflight };
}

function retryAfterMs(value) {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 3600e3);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(Math.max(0, date - Date.now()), 3600e3) : undefined;
}

export function createStore(outDir) {
  const p = (...parts) => path.join(outDir, ...parts);
  async function readJson(file, fallback) {
    try { return JSON.parse(await readFile(p(file), "utf8")); } catch (e) { if (e.code === "ENOENT") return fallback; throw e; }
  }
  async function writeJson(file, data) {
    const target = p(file);
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
    await rename(tmp, target);
  }
  async function exists(file) {
    try { await stat(p(file)); return true; } catch { return false; }
  }
  async function writeBinary(file, buffer) {
    const target = p(file);
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, buffer);
    await rename(tmp, target);
  }
  async function list(dir, ext = "") {
    try { return (await readdir(p(dir))).filter((f) => f.endsWith(ext) && !f.endsWith(".tmp")); } catch { return []; }
  }
  return { readJson, writeJson, exists, writeBinary, list, path: p };
}

const safeName = (s) => String(s).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "_";

const ageHours = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 3600e3 : Infinity);

// Stage 1: every series in the archive. Saved after every page, so a stop
// (budget, rate limit) resumes from the next archive page.
export async function crawlSeriesList(client, store, { log = () => {}, maxPages = Infinity, freshHours = 0 } = {}) {
  let index = await store.readJson("series.json", undefined);
  if (index?.complete && ageHours(index.crawledAt) < freshHours) {
    log(`series list is ${ageHours(index.crawledAt).toFixed(1)}h old, reusing it`);
    return index.series;
  }
  const resuming = index && !index.complete;
  const all = new Map((resuming ? index.series : []).map((s) => [s.slug, s]));
  // Keep series we knew before (and their order) even while re-listing.
  if (index?.complete) for (const s of index.series) all.set(s.slug, s);
  let page = resuming ? index.nextPage : 1;
  let last = resuming ? index.lastPage ?? Infinity : Infinity;
  const save = (complete) => store.writeJson("series.json", {
    source: TEAMX_BASE, crawledAt: new Date().toISOString(), complete,
    ...(complete ? {} : { nextPage: page, lastPage: Number.isFinite(last) ? last : undefined }),
    count: all.size, series: [...all.values()],
  });
  while (page <= Math.min(last, maxPages)) {
    const res = await client.request(`${TEAMX_BASE}/series${page > 1 ? `?page=${page}` : ""}`);
    if (res.status === 404) break;
    const items = parseSeriesList(res.text);
    last = Math.max(Number.isFinite(last) ? last : 1, lastPageNumber(res.text));
    for (const item of items) all.set(item.slug, { ...all.get(item.slug), ...item });
    log(`series page ${page}/${last}: +${items.length} (total ${all.size})`);
    if (!items.length || (!hasNextPage(res.text) && page >= last)) break;
    page++;
    await save(false);
  }
  await save(true);
  return [...all.values()];
}

// Stage 2: details + full chapter list for one series. With an existing
// file, only new chapters are fetched (stops at the first known chapter).
// freshHours > 0 skips series checked recently (no request at all), so a
// catalogue crawl spread over several days does not redo finished work.
// maxPages bounds one call (e.g. a web request with a time limit): the file
// is saved with `partial: {nextPage, lastPage}` and the next call continues.
export async function crawlSeries(client, store, slug, { log = () => {}, refresh = false, freshHours = 0, maxPages = Infinity } = {}) {
  const file = `series/${safeName(slug)}.json`;
  const previous = refresh ? undefined : await store.readJson(file, undefined);
  if (previous && !previous.partial && ageHours(previous.crawledAt) < freshHours) return previous;
  // Drop malformed entries (e.g. "#" links saved by older versions for locked chapters).
  const known = new Map((previous?.chapters ?? [])
    .filter((c) => /\/series\/[^/]+\/[^/?#]+$/.test(c.url ?? ""))
    .map((c) => [c.url, c]));
  const base = `${TEAMX_BASE}/series/${encodeURIComponent(slug)}`;

  let details;
  let last;
  let startPage = 1;
  let html1;
  if (previous?.partial) {
    // Continue an interrupted first load: these older pages are all new to us.
    const { chapters: _c, partial, crawledAt: _a, chapterCount: _n, ...meta } = previous;
    details = meta;
    startPage = partial.nextPage;
    last = partial.lastPage;
  } else {
    const first = await client.request(base);
    if (first.status === 404) { log(`  ${slug}: 404, skipped`); return undefined; }
    details = parseSeriesDetails(first.text, slug);
    last = lastPageNumber(first.text);
    html1 = first.text;
  }

  const fresh = [];
  let reachedKnown = false;
  let page = startPage;
  let fetched = 0;
  for (; page <= last; page++) {
    if (fetched >= maxPages) break;
    const html = page === 1 && html1 !== undefined ? html1 : (await client.request(`${base}?page=${page}`)).text ?? "";
    fetched++;
    const cards = parseChapterCards(html, base);
    for (const card of cards) {
      if (known.has(card.url)) {
        if (!previous?.partial) reachedKnown = true;
        // A chapter that was locked may have been unlocked since.
        const old = known.get(card.url);
        if (old.locked && !card.locked) fresh.push(card);
        continue;
      }
      fresh.push(card);
    }
    if (reachedKnown || !cards.length) { page = last + 1; break; }
  }
  const partial = page <= last ? { nextPage: page, lastPage: last } : undefined;

  // Keep page lists already fetched for known chapters; refresh their metadata.
  const merged = new Map();
  for (const c of fresh) merged.set(c.url, { ...known.get(c.url), ...c });
  for (const [url, c] of known) if (!merged.has(url)) merged.set(url, c);
  const chapters = [...merged.values()].sort((a, b) => Number(b.number) - Number(a.number) || String(b.number).localeCompare(String(a.number)));

  const data = { ...details, crawledAt: new Date().toISOString(), chapterCount: chapters.length, ...(partial ? { partial } : {}), chapters };
  await store.writeJson(file, data);
  log(`  ${slug}: ${chapters.length} chapters (${fresh.length} new, ${chapters.filter((c) => c.locked).length} locked)${partial ? ` — partial, continues at page ${partial.nextPage}/${partial.lastPage}` : ""}`);
  return data;
}

// "New only": read the site's latest-chapters feed (home page, newest first)
// and return the series that have chapters we do not have yet. Stops at the
// first feed page where everything is already known.
// With onlyKnown, series we have never crawled are reported in `discovered`
// (by attaching them to the result array) instead of counting as updates.
export async function findUpdatedSeries(client, store, { log = () => {}, maxPages = 10, onlyKnown = false } = {}) {
  const updated = new Map();
  const discovered = new Map();
  const cache = new Map();
  const knownNumbers = async (slug) => {
    if (!cache.has(slug)) {
      const data = await store.readJson(`series/${safeName(slug)}.json`, undefined);
      cache.set(slug, data ? new Map(data.chapters.map((c) => [String(c.number), Boolean(c.locked)])) : null);
    }
    return cache.get(slug);
  };
  for (let page = 1; page <= maxPages; page++) {
    const res = await client.request(`${TEAMX_BASE}${page > 1 ? `/?page=${page}` : "/"}`);
    if (res.status === 404) break;
    const items = parseLatestUpdates(res.text);
    let unknownOnPage = 0;
    for (const item of items) {
      const known = await knownNumbers(item.slug);
      if (known === null && onlyKnown) {
        if (!discovered.has(item.slug)) discovered.set(item.slug, { slug: item.slug, title: item.title });
        continue;
      }
      // New = never seen, or seen locked and now unlocked.
      const missing = item.chapters
        .filter((c) => known === null || !known.has(c.number) || (known.get(c.number) && !c.locked))
        .map((c) => c.number);
      if (!missing.length) continue;
      unknownOnPage++;
      const entry = updated.get(item.slug) ?? { slug: item.slug, title: item.title, chapters: [] };
      entry.chapters.push(...missing.filter((n) => !entry.chapters.includes(n)));
      updated.set(item.slug, entry);
    }
    log(`latest page ${page}: ${items.length} series, ${unknownOnPage} with new chapters`);
    if (!items.length || !unknownOnPage) break;
  }
  return Object.assign([...updated.values()], { discovered: [...discovered.values()] });
}

// Stage 3: image URL list of every unlocked chapter still missing one.
export async function crawlPages(client, store, slug, { log = () => {}, refresh = false } = {}) {
  const file = `series/${safeName(slug)}.json`;
  const data = await store.readJson(file, undefined);
  if (!data) return undefined;
  let done = 0;
  let pending = 0;
  const todo = data.chapters.filter((c) => !c.locked && (refresh || !Array.isArray(c.pages)));
  const save = () => store.writeJson(file, data);
  // allSettled + rethrow: on a stop, save what finished before reporting it.
  const results = await Promise.allSettled(todo.map(async (chapter) => {
    try {
      const pages = await fetchChapterPages(client, chapter.url, data.url);
      if (pages === null) { chapter.missing = true; return; }
      chapter.pages = pages;
      chapter.pageCount = pages.length;
      if (!pages.length) chapter.empty = true;
    } catch (e) {
      if (e instanceof StopCrawl) throw e;
      chapter.error = String(e.message ?? e);
      log(`  ! ${slug} #${chapter.number}: ${chapter.error}`);
      return;
    }
    delete chapter.error;
    done++;
    // Persist periodically so a long series is not lost on interruption.
    if (++pending >= 20) { pending = 0; await save(); }
  }));
  await save();
  const stop = results.find((r) => r.status === "rejected");
  if (stop) throw stop.reason;
  log(`  ${slug}: pages for ${done}/${todo.length} chapters`);
  return data;
}

// One chapter's image URLs; null when the chapter page is gone (404).
export async function fetchChapterPages(client, url, referer) {
  const res = await client.request(url, { referer });
  if (res.status === 404) return null;
  return parseChapterPages(res.text).map((p) => p.url);
}

// Stage 4 (optional): download images to <out>/images/<slug>/<chapter>/NNN.ext
export async function downloadImages(client, store, slug, { log = () => {} } = {}) {
  const data = await store.readJson(`series/${safeName(slug)}.json`, undefined);
  if (!data) return;
  let saved = 0, skipped = 0, failed = 0;
  const jobs = [];
  for (const chapter of data.chapters) {
    for (const [i, url] of (chapter.pages ?? []).entries()) {
      let host;
      try { host = new URL(url).hostname; } catch { continue; }
      if (!IMAGE_HOSTS.has(host)) continue;
      const ext = (url.match(/\.(jpe?g|png|webp|gif|avif)(?:$|\?)/i)?.[1] ?? "jpg").toLowerCase();
      const file = `images/${safeName(slug)}/${safeName(chapter.number)}/${String(i + 1).padStart(3, "0")}.${ext}`;
      jobs.push((async () => {
        if (await store.exists(file)) { skipped++; return; }
        try {
          const res = await client.request(url, { accept: "image/avif,image/webp,image/png,image/jpeg,*/*", referer: chapter.url, binary: true });
          if (res.status === 404 || !res.body?.length) { failed++; return; }
          await store.writeBinary(file, res.body);
          saved++;
        } catch (e) {
          if (e instanceof StopCrawl) throw e;
          failed++;
          log(`  ! ${url}: ${e.message}`);
        }
      })());
    }
  }
  await Promise.all(jobs);
  log(`  ${slug}: images saved ${saved}, already had ${skipped}, failed ${failed}`);
}

export { safeName };
