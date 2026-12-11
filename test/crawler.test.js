import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  parseSeriesList, parseChapterCards, parseChapterPages, parseSeriesDetails, lastPageNumber,
} from "../lib/teamx-catalog.js";
import { createClient, createStore, crawlSeries, crawlPages, StopCrawl } from "../lib/crawler.js";

const listHtml = `
<div class="bsx"><a href="https://fareeqx.com/series/fast-break" title="fast break"><img src="https://cdn.fareeqx.com/c1.jpg"></a></div>
<div class="bsx"><a href="https://fareeqx.com/series/my-disciples" title="My Disciples &amp; Villains"><img data-src="/c2.jpg"></a></div>
<ul class="pagination"><a class="page-link" href="https://fareeqx.com/series?page=2">2</a><a class="page-link" href="https://fareeqx.com/series?page=138">138</a></ul>`;

const card = (n, extra = "") => `
<div class="chapter-card" data-date="1789690364" data-views="1" data-number="${n}">
<a href="https://fareeqx.com/series/demo/${n}" class="chapter-link"><span class="status-badge ${extra || "unread"}"></span>
<div class="chapter-info"><div class="chapter-number">الفصل ${n}</div><div class="chapter-title">${n === 3 ? "الفصل 3" : "عنوان " + n}</div></div></a></div>`;

// Real-site shape: one page-break wrapper is missing, so a stray </div>
// closes image_list early in a balanced-div parser.
const readerHtml = `<div class="image_list">
<div class="page-break no-gaps"><img src="https://cdn.fareeqx.com/u/1/a.01.jpg" class="manga-chapter-img"></div>
<img src="https://cdn.fareeqx.com/u/1/b.02.jpg" class="manga-chapter-img"></div>
<div class="page-break no-gaps"><img src="https://cdn.fareeqx.com/u/1/c.03.jpg" class="manga-chapter-img"></div>
</div><a href="https://truthnovel.top/"><img src="https://i.ibb.co/ad.png"></a>`;

test("series archive cards and pagination", () => {
  const list = parseSeriesList(listHtml);
  assert.deepEqual(list.map((s) => s.slug), ["fast-break", "my-disciples"]);
  assert.equal(list[1].title, "My Disciples & Villains");
  assert.equal(list[1].cover, "https://fareeqx.com/c2.jpg");
  assert.equal(lastPageNumber(listHtml), 138);
});

test("chapter cards: numbers, dates, locked, redundant titles dropped", () => {
  const cards = parseChapterCards(card(4) + card(3) + card(2, "locked"));
  assert.deepEqual(cards.map((c) => c.number), ["4", "3", "2"]);
  assert.equal(cards[0].title, "عنوان 4");
  assert.equal(cards[1].title, undefined);
  assert.equal(cards[2].locked, true);
  assert.equal(cards[0].locked, false);
  assert.match(cards[0].date, /^2026-/);
});

test("reader keeps every page despite malformed markup, skips promo", () => {
  const pages = parseChapterPages(readerHtml).map((p) => p.url);
  assert.equal(pages.length, 3);
  assert.ok(pages.every((u) => u.startsWith("https://cdn.fareeqx.com/")));
});

test("series details", () => {
  const d = parseSeriesDetails(`<div class="author-info-title d-md-none"><h6> Demo </h6></div>
  <div class="review-content"><p>وصف</p></div>
  <div class="review-author-info"><a>أكشن</a><a>إثارة</a></div>
  <div class="full-list-info"><small>الحالة:</small><small><a>مستمرة</a></small></div>
  <div class="full-list-info"><small>الرسام:</small><small>غير معروف</small></div>`, "demo");
  assert.equal(d.title, "Demo");
  assert.deepEqual(d.genres, ["أكشن", "إثارة"]);
  assert.equal(d.status, "مستمرة");
  assert.equal(d.artist, undefined);
});

function fakeSite(routes) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const body = routes[url];
    if (typeof body === "function") return body();
    return body === undefined ? new Response("nf", { status: 404 }) : new Response(body, { headers: { "content-type": "text/html" } });
  };
  return { fetcher, calls };
}
const quiet = { delayMs: 0, sleep: async () => {} };

test("crawl series → pages, then incremental update fetches only new chapters", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rxtx-"));
  try {
    const base = "https://fareeqx.com/series/demo";
    const pager = `<ul class="pagination"><a class="page-link" href="${base}?page=2">2</a></ul>`;
    const routes = {
      [base]: `<div class="author-info-title"><h1>Demo</h1></div>${card(4)}${card(3)}${pager}`,
      [`${base}?page=2`]: card(2) + card(1, "locked"),
      [`${base}/4`]: readerHtml, [`${base}/3`]: readerHtml, [`${base}/2`]: readerHtml,
    };
    const site = fakeSite(routes);
    const client = createClient({ ...quiet, fetcher: site.fetcher });
    const store = createStore(dir);
    const data = await crawlSeries(client, store, "demo");
    assert.equal(data.chapterCount, 4);
    await crawlPages(client, store, "demo");
    const saved = await store.readJson("series/demo.json");
    assert.deepEqual(saved.chapters.map((c) => c.pageCount), [3, 3, 3, undefined]);
    assert.ok(!site.calls.includes(`${base}/1`), "locked chapter is not fetched");

    // New chapter 5 appears; known chapters stop the paging and keep their pages.
    routes[base] = `<div class="author-info-title"><h1>Demo</h1></div>${card(5)}${card(4)}${card(3)}${pager}`;
    routes[`${base}/5`] = readerHtml;
    site.calls.length = 0;
    await crawlSeries(client, store, "demo");
    await crawlPages(client, store, "demo");
    assert.deepEqual(site.calls, [base, `${base}/5`]);
    const updated = await store.readJson("series/demo.json");
    assert.deepEqual(updated.chapters.map((c) => c.number), ["5", "4", "3", "2", "1"]);
    assert.ok(updated.chapters.slice(0, 4).every((c) => c.pageCount === 3));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("429 is retried, 403 and challenge pages stop the crawl", async () => {
  let n = 0;
  const retry = createClient({ ...quiet, fetcher: async () => (++n < 3 ? new Response("", { status: 429, headers: { "retry-after": "1" } }) : new Response("ok")) });
  assert.equal((await retry.request("https://fareeqx.com/x")).text, "ok");
  assert.equal(n, 3);

  const blocked = createClient({ ...quiet, fetcher: async () => new Response("", { status: 403 }) });
  await assert.rejects(() => blocked.request("https://fareeqx.com/x"), (e) => e instanceof StopCrawl && e.code === "BLOCKED");

  const challenge = createClient({ ...quiet, fetcher: async () => new Response("<title>Just a moment...</title>") });
  await assert.rejects(() => challenge.request("https://fareeqx.com/x"), (e) => e instanceof StopCrawl && e.code === "CHALLENGE");
});
