// Local browser for crawled Team-X data (teamx-data/). Read-only, no
// dependencies. Serves the page, a small JSON API over the crawl output,
// and downloaded images when present (otherwise the page uses CDN URLs).
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { safeName } from "./crawler.js";

const PAGE = fileURLToPath(new URL("./viewer.html", import.meta.url));
const IMAGE_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };

export function createViewer(outDir) {
  const root = path.resolve(outDir);
  let cache; // { at, list, details: Map }

  async function readJson(file) {
    try { return JSON.parse(await readFile(path.join(root, file), "utf8")); } catch { return undefined; }
  }

  async function load() {
    // Re-read at most every 5s so a crawl running alongside shows up live.
    if (cache && Date.now() - cache.at < 5000) return cache;
    const index = await readJson("series.json");
    const details = new Map();
    let files = [];
    try { files = (await readdir(path.join(root, "series"))).filter((f) => f.endsWith(".json")); } catch {}
    for (const f of files) {
      const d = await readJson(path.join("series", f));
      if (d?.slug) details.set(d.slug, d);
    }
    const order = [...(index?.series ?? []).map((s) => s.slug), ...details.keys()];
    const seen = new Set();
    const list = [];
    for (const slug of order) {
      if (seen.has(slug)) continue;
      seen.add(slug);
      const base = index?.series?.find((s) => s.slug === slug) ?? {};
      const d = details.get(slug);
      const chapters = d?.chapters ?? [];
      const dates = chapters.map((c) => c.date).filter(Boolean).sort();
      list.push({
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
      });
    }
    cache = { at: Date.now(), list, details, crawledAt: index?.crawledAt };
    return cache;
  }

  async function localImage(slug, number, index) {
    const dir = path.join(root, "images", safeName(slug), safeName(number));
    const stem = String(index + 1).padStart(3, "0");
    for (const ext of Object.keys(IMAGE_TYPES)) {
      try {
        await stat(path.join(dir, `${stem}.${ext}`));
        return `/images/${encodeURIComponent(safeName(slug))}/${encodeURIComponent(safeName(number))}/${stem}.${ext}`;
      } catch {}
    }
    return undefined;
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "METHOD_NOT_ALLOWED" });

    if (url.pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; img-src 'self' https://cdn.fareeqx.com https://fareeqx.com data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      });
      return res.end(await readFile(PAGE));
    }

    if (parts[0] === "api" && parts[1] === "series" && parts.length === 2) {
      const { list, crawledAt } = await load();
      return json(200, { crawledAt, count: list.length, series: list });
    }

    if (parts[0] === "api" && parts[1] === "series" && parts.length === 3) {
      const { details, list } = await load();
      const d = details.get(parts[2]);
      if (!d) {
        const item = list.find((s) => s.slug === parts[2]);
        return item ? json(200, { ...item, chapters: [] }) : json(404, { error: "NOT_FOUND" });
      }
      const { chapters, ...meta } = d;
      return json(200, {
        ...meta,
        chapters: chapters.map(({ pages, ...c }) => ({ ...c, pageCount: Array.isArray(pages) ? pages.length : undefined })),
      });
    }

    if (parts[0] === "api" && parts[1] === "chapter" && parts.length === 4) {
      const { details } = await load();
      const d = details.get(parts[2]);
      const i = d?.chapters.findIndex((c) => String(c.number) === parts[3]) ?? -1;
      if (i < 0) return json(404, { error: "NOT_FOUND" });
      const c = d.chapters[i];
      const pages = await Promise.all((c.pages ?? []).map(async (src, n) => (await localImage(d.slug, c.number, n)) ?? src));
      // Chapters are stored newest first: "next" is the one above in the list.
      const readable = (j) => (j >= 0 && j < d.chapters.length ? d.chapters[j].number : undefined);
      return json(200, {
        slug: d.slug, title: d.title, number: c.number, chapterTitle: c.title, url: c.url, date: c.date,
        locked: Boolean(c.locked), pages, next: readable(i - 1), prev: readable(i + 1),
      });
    }

    if (parts[0] === "images" && parts.length === 4) {
      const ext = parts[3].split(".").pop().toLowerCase();
      const file = path.resolve(root, "images", parts[1], parts[2], parts[3]);
      if (!IMAGE_TYPES[ext] || !file.startsWith(path.join(root, "images") + path.sep)) return json(400, { error: "BAD_PATH" });
      try {
        const body = await readFile(file);
        res.writeHead(200, { "Content-Type": IMAGE_TYPES[ext], "Cache-Control": "max-age=86400" });
        return res.end(body);
      } catch {
        return json(404, { error: "NOT_FOUND" });
      }
    }

    return json(404, { error: "NOT_FOUND" });
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "SERVER_ERROR", detail: String(e.message ?? e) }));
    });
  });
}
