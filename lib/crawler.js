// Resumable, rate-limited crawler for the whole Team-X catalogue.
// Polite by default: one shared request queue, a minimum gap between
// requests, backoff on 429/5xx, and a hard stop on 403 or a challenge page
// (no bypass attempts). Every stage writes its result to disk as it goes,
// so an interrupted run continues where it stopped.
import { mkdir, readFile, rename, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  TEAMX_BASE, parseSeriesList, parseSeriesDetails, parseChapterCards,
  parseChapterPages, lastPageNumber, hasNextPage, isChallenge,
} from "./teamx-catalog.js";

export class StopCrawl extends Error {
  constructor(code, detail) { super(`${code}${detail ? `: ${detail}` : ""}`); this.code = code; }
}

const IMAGE_HOSTS = new Set(["fareeqx.com", "www.fareeqx.com", "cdn.fareeqx.com"]);

export function createClient({
  fetcher = fetch,
  delayMs = 700,
  concurrency = 2,
  retries = 4,
  timeoutMs = 30000,
  userAgent = "Rx-Tx authorized crawler/0.3 (+approved by Team-X)",
  log = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let active = 0;
  let nextSlot = 0;
  const waiting = [];
  let requests = 0;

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

  async function request(url, { accept, referer, binary = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      await acquire();
      let response;
      try {
        requests++;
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
        release();
        if (attempt >= retries) throw new Error(`NETWORK ${url}: ${error?.message ?? error}`);
        await backoff(attempt, null, url, "network");
        continue;
      }
      try {
        if (response.status === 403 || response.headers.get("cf-mitigated") === "challenge") {
          await response.body?.cancel().catch(() => {});
          throw new StopCrawl("BLOCKED", `${response.status} on ${url} — ask Team-X to allowlist this crawler`);
        }
        if (response.status === 429 || response.status >= 500) {
          await response.body?.cancel().catch(() => {});
          if (attempt >= retries) throw new Error(`HTTP ${response.status} ${url}`);
          await backoff(attempt, response.headers.get("retry-after"), url, response.status);
          continue;
        }
        if (response.status === 404) {
          await response.body?.cancel().catch(() => {});
          return { status: 404 };
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`HTTP ${response.status} ${url}`);
        }
        if (binary) {
          return { status: response.status, body: Buffer.from(await response.arrayBuffer()), type: response.headers.get("content-type") };
        }
        const text = await response.text();
        if (isChallenge(text, response)) throw new StopCrawl("CHALLENGE", url);
        return { status: response.status, text, url: response.url || url };
      } finally {
        release();
      }
    }
  }

  async function backoff(attempt, retryAfter, url, why) {
    const header = Number(retryAfter);
    const ms = Number.isFinite(header) && header > 0 ? header * 1000 : Math.min(60000, 2000 * 2 ** attempt);
    log(`  retry ${attempt + 1}/${retries} after ${Math.round(ms / 1000)}s (${why}) ${url}`);
    // Push the whole queue back, not just this request: the server asked us to slow down.
    nextSlot = Math.max(nextSlot, Date.now() + ms);
    await sleep(ms);
  }

  return { request, stats: () => ({ requests }) };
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
  return { readJson, writeJson, exists, writeBinary, path: p };
}

const safeName = (s) => String(s).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "_";

// Stage 1: every series in the archive.
export async function crawlSeriesList(client, store, { log = () => {}, maxPages = Infinity } = {}) {
  const all = new Map();
  let page = 1;
  let last = Infinity;
  while (page <= Math.min(last, maxPages)) {
    const res = await client.request(`${TEAMX_BASE}/series${page > 1 ? `?page=${page}` : ""}`);
    if (res.status === 404) break;
    const items = parseSeriesList(res.text);
    if (page === 1) last = lastPageNumber(res.text);
    for (const item of items) if (!all.has(item.slug)) all.set(item.slug, item);
    log(`series page ${page}/${last === Infinity ? "?" : last}: +${items.length} (total ${all.size})`);
    if (!items.length || (!hasNextPage(res.text) && page >= last)) break;
    page++;
  }
  const list = [...all.values()];
  await store.writeJson("series.json", { source: TEAMX_BASE, crawledAt: new Date().toISOString(), count: list.length, series: list });
  return list;
}

// Stage 2: details + full chapter list for one series. With an existing
// file, only new chapters are fetched (stops at the first known chapter).
export async function crawlSeries(client, store, slug, { log = () => {}, refresh = false } = {}) {
  const file = `series/${safeName(slug)}.json`;
  const previous = refresh ? undefined : await store.readJson(file, undefined);
  const known = new Map((previous?.chapters ?? []).map((c) => [c.url, c]));
  const base = `${TEAMX_BASE}/series/${encodeURIComponent(slug)}`;

  const first = await client.request(base);
  if (first.status === 404) { log(`  ${slug}: 404, skipped`); return undefined; }
  const details = parseSeriesDetails(first.text, slug);
  const last = lastPageNumber(first.text);

  const fresh = [];
  let reachedKnown = false;
  for (let page = 1; page <= last; page++) {
    const html = page === 1 ? first.text : (await client.request(`${base}?page=${page}`)).text ?? "";
    const cards = parseChapterCards(html);
    for (const card of cards) {
      if (known.has(card.url)) { reachedKnown = true; continue; }
      fresh.push(card);
    }
    if (reachedKnown || !cards.length) break;
  }

  // Keep page lists already fetched for known chapters; refresh their metadata.
  const merged = new Map();
  for (const c of fresh) merged.set(c.url, { ...known.get(c.url), ...c });
  for (const [url, c] of known) if (!merged.has(url)) merged.set(url, c);
  const chapters = [...merged.values()].sort((a, b) => Number(b.number) - Number(a.number) || String(b.number).localeCompare(String(a.number)));

  const data = { ...details, crawledAt: new Date().toISOString(), chapterCount: chapters.length, chapters };
  await store.writeJson(file, data);
  log(`  ${slug}: ${chapters.length} chapters (${fresh.length} new, ${chapters.filter((c) => c.locked).length} locked)`);
  return data;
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
  await Promise.all(todo.map(async (chapter) => {
    try {
      const res = await client.request(chapter.url, { referer: data.url });
      if (res.status === 404) { chapter.missing = true; return; }
      const pages = parseChapterPages(res.text);
      chapter.pages = pages.map((p) => p.url);
      chapter.pageCount = chapter.pages.length;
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
  log(`  ${slug}: pages for ${done}/${todo.length} chapters`);
  return data;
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
