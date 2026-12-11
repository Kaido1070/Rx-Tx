import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createViewer } from "../lib/viewer-server.js";

const B = "https://fareeqx.com/series/demo";
const reader = (n) => `<div class="image_list"><img class="manga-chapter-img" src="https://cdn.fareeqx.com/${n}/a.jpg"><img class="manga-chapter-img" src="https://cdn.fareeqx.com/${n}/b.jpg"></div>`;
const card = (n, locked) => `<div class="chapter-card" data-date="1789690364" data-number="${n}"><a href="${locked ? "#" : `${B}/${n}`}" ${locked ? 'data-bs-target="#buyModel"' : ""}><span class="status-badge ${locked ? "locked" : "unread"}"></span></a></div>`;

async function setup({ routes = {}, seed = true, options = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "rxtx-view-"));
  await mkdir(path.join(dir, "series"), { recursive: true });
  if (seed) await writeFile(path.join(dir, "series.json"), JSON.stringify({ complete: true, series: [{ slug: "demo", title: "Demo" }, { slug: "later", title: "Later" }] }));
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const body = routes[url];
    if (typeof body === "function") return body();
    return body === undefined ? new Response("", { status: 404 }) : new Response(body);
  };
  // Feed checks are tested separately; keep them out of the other counts.
  const server = createViewer(dir, { fetcher, feedTtlMs: Infinity, ...options });
  // Fake clock is not needed; delays are real but short paths only hit 1-3 requests.
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => fetch(base + p);
  const close = async () => { server.close(); await rm(dir, { recursive: true, force: true }); };
  return { dir, calls, get, close, server };
}

const demoRoutes = () => ({
  [B]: `<div class="author-info-title"><h1>Demo</h1></div>${card(3, true)}${card(2)}${card(1)}`,
  [`${B}/2`]: reader(2),
  [`${B}/1`]: reader(1),
});

test("chapter image list: fetched on first open only, concurrent opens share one request", async () => {
  const t = await setup({ routes: demoRoutes() });
  try {
    const s = await (await t.get("/api/series/demo")).json();
    assert.deepEqual(s.chapters.map((c) => [c.number, c.locked]), [["3", true], ["2", false], ["1", false]]);
    assert.deepEqual(t.calls, [B], "series list: one request, no chapter pages yet");

    const [a, b, c] = await Promise.all([1, 2, 3].map(() => t.get("/api/chapter/demo/2")));
    const body = await a.json();
    await b.json(); await c.json();
    assert.deepEqual(body.pages, ["https://cdn.fareeqx.com/2/a.jpg", "https://cdn.fareeqx.com/2/b.jpg"]);
    assert.equal(body.next, "3");
    assert.match(a.headers.get("cache-control"), /s-maxage=31536000/);
    assert.equal(t.calls.filter((u) => u === `${B}/2`).length, 1, "three readers, one upstream request");

    t.calls.length = 0;
    await (await t.get("/api/chapter/demo/2")).json();
    await (await t.get("/api/series/demo")).json();
    assert.deepEqual(t.calls, [], "stored forever / series fresh for an hour");

    const locked = await t.get("/api/chapter/demo/3");
    assert.equal((await locked.json()).locked, true);
    assert.deepEqual(t.calls, [], "locked chapters are never fetched");
  } finally { await t.close(); }
});

test("unknown series and arbitrary paths never reach the source", async () => {
  const t = await setup({ routes: demoRoutes() });
  try {
    assert.equal((await t.get("/api/series/not-in-catalogue")).status, 404);
    assert.equal((await t.get("/api/chapter/not-in-catalogue/1")).status, 404);
    assert.equal((await t.get("/images/..%2F..%2Fseries/x/demo.json")).status, 400);
    assert.deepEqual(t.calls, []);
  } finally { await t.close(); }
});

test("a block pauses the source and stored data keeps being served", async () => {
  const routes = demoRoutes();
  const t = await setup({ routes });
  try {
    await (await t.get("/api/chapter/demo/2")).json();
    routes[`${B}/1`] = () => new Response("", { status: 403 });
    const blocked = await t.get("/api/chapter/demo/1");
    assert.equal(blocked.status, 503);
    assert.equal((await blocked.json()).error, "UPSTREAM_PAUSED");
    t.calls.length = 0;
    assert.equal((await t.get("/api/chapter/demo/1")).status, 503);
    assert.equal((await (await t.get("/api/chapter/demo/2")).json()).pages.length, 2, "stored chapter still served");
    assert.deepEqual(t.calls, [], "no upstream request while paused");
  } finally { await t.close(); }
});

test("busy: new upstream work refused when the queue is full", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const routes = demoRoutes();
  routes[`${B}/2`] = async () => { await gate; return new Response(reader(2)); };
  const t = await setup({ routes, options: { maxQueue: 1 } });
  try {
    await (await t.get("/api/series/demo")).json();
    const slow = t.get("/api/chapter/demo/2");
    await new Promise((r) => setTimeout(r, 100));
    const busy = await t.get("/api/chapter/demo/1");
    assert.equal(busy.status, 503);
    assert.equal((await busy.json()).error, "BUSY");
    assert.equal(busy.headers.get("retry-after"), "15");
    release();
    assert.equal((await slow).status, 200);
  } finally { release(); await t.close(); }
});

test("feed refresh: updates known series, lists new ones without crawling them", async () => {
  const feed = `<div class="last-chapter">
    <div class="box"><div class="info"><a href="${B}"><h3>Demo</h3></a><ul><li><a href="${B}/4">الفصل رقم 4</a></li></ul></div></div>
    <div class="box"><div class="info"><a href="https://fareeqx.com/series/fresh"><h3>Fresh</h3></a><ul><li><a href="#">الفصل رقم 1</a></li></ul></div></div></div>`;
  const routes = demoRoutes();
  routes["https://fareeqx.com/"] = feed;
  routes["https://fareeqx.com/?page=2"] = `<div class="last-chapter"></div>`;
  const t = await setup({ routes, options: { feedTtlMs: 0 } });
  try {
    await (await t.get("/api/series/demo")).json();
    routes[B] = `<div class="author-info-title"><h1>Demo</h1></div>${card(4)}${card(3, true)}${card(2)}`;
    t.calls.length = 0;
    const list = await (await t.get("/api/series")).json();
    assert.deepEqual(list.series.map((s) => s.slug), ["fresh", "demo", "later"]);
    assert.equal(list.series.find((s) => s.slug === "demo").chapterCount, 4);
    assert.ok(!t.calls.includes("https://fareeqx.com/series/fresh"), "new series is listed, not crawled");
    assert.ok(!t.calls.some((u) => /\/demo\/\d/.test(u)), "no chapter pages fetched by the feed");
  } finally { await t.close(); }
});

test("offline mode serves stored data only; local images preferred", async () => {
  const t = await setup({ options: { offline: true } });
  try {
    await writeFile(path.join(t.dir, "series", "demo.json"), JSON.stringify({
      slug: "demo", title: "Demo", url: B, crawledAt: "2020-01-01T00:00:00Z",
      chapters: [{ number: "2", url: `${B}/2`, pages: ["https://cdn.fareeqx.com/a.jpg", "https://cdn.fareeqx.com/b.jpg"] }, { number: "1", url: `${B}/1` }],
    }));
    await mkdir(path.join(t.dir, "images", "demo", "2"), { recursive: true });
    await writeFile(path.join(t.dir, "images", "demo", "2", "001.jpg"), Buffer.from([255, 216, 255, 0]));
    const c = await (await t.get("/api/chapter/demo/2")).json();
    assert.deepEqual(c.pages, ["/images/demo/2/001.jpg", "https://cdn.fareeqx.com/b.jpg"]);
    assert.equal((await t.get("/images/demo/2/001.jpg")).headers.get("content-type"), "image/jpeg");
    assert.equal((await t.get("/api/chapter/demo/1")).status, 503);
    assert.match(await (await t.get("/")).text(), /مكتبة Team-X/);
    assert.deepEqual(t.calls, []);
  } finally { await t.close(); }
});
