import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createViewer } from "../lib/viewer-server.js";

test("viewer API: list, series, chapter nav, local images, path safety", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rxtx-view-"));
  const server = createViewer(dir);
  try {
    await mkdir(path.join(dir, "series"), { recursive: true });
    await writeFile(path.join(dir, "series.json"), JSON.stringify({ complete: true, series: [{ slug: "demo", title: "Demo" }, { slug: "later", title: "Later" }] }));
    await writeFile(path.join(dir, "series", "demo.json"), JSON.stringify({
      slug: "demo", title: "Demo", url: "https://fareeqx.com/series/demo",
      chapters: [
        { number: "3", url: "u3", locked: true },
        { number: "2", url: "u2", date: "2026-01-02T00:00:00Z", pages: ["https://cdn.fareeqx.com/a.jpg", "https://cdn.fareeqx.com/b.jpg"] },
        { number: "1", url: "u1", pages: ["https://cdn.fareeqx.com/c.jpg"] },
      ],
    }));
    await mkdir(path.join(dir, "images", "demo", "2"), { recursive: true });
    await writeFile(path.join(dir, "images", "demo", "2", "001.jpg"), Buffer.from([255, 216, 255, 0]));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (p) => fetch(base + p);

    const list = await (await get("/api/series")).json();
    assert.deepEqual(list.series.map((s) => [s.slug, s.chapterCount, s.lockedCount]), [["demo", 3, 1], ["later", null, 0]]);

    const s = await (await get("/api/series/demo")).json();
    assert.deepEqual(s.chapters.map((c) => c.pageCount), [undefined, 2, 1]);
    assert.equal(s.chapters[1].pages, undefined, "page lists stay out of the series payload");

    const c = await (await get("/api/chapter/demo/2")).json();
    assert.deepEqual(c.pages, ["/images/demo/2/001.jpg", "https://cdn.fareeqx.com/b.jpg"]);
    assert.equal(c.next, "3");
    assert.equal(c.prev, "1");

    const img = await get("/images/demo/2/001.jpg");
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal((await get("/images/..%2F..%2Fseries/x/demo.json")).status, 400);
    assert.equal((await get("/api/chapter/demo/9")).status, 404);
    assert.match(await (await get("/")).text(), /مكتبة Team-X/);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
