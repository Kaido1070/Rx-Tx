// Browser for Team-X data: the page, a small JSON API backed by the
// on-demand library, and downloaded images when present. The same handler
// runs locally (node:http) and on Vercel (api/library.js).
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, createStore, safeName } from "./crawler.js";
import { createLibrary, LibraryError } from "./library.js";

const PAGE = fileURLToPath(new URL("./viewer.html", import.meta.url));
const IMAGE_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };

// Cache policy. s-maxage applies to shared caches (Vercel's CDN): one
// upstream fetch then serves every reader in that region.
const CACHE = {
  page: "public, max-age=300, s-maxage=3600",
  list: "public, max-age=60, s-maxage=600, stale-while-revalidate=3600",
  series: "public, max-age=60, s-maxage=600, stale-while-revalidate=3600",
  chapter: "public, max-age=86400, s-maxage=31536000, immutable", // published chapter: never changes
  chapterLocked: "public, max-age=300, s-maxage=1800",
  none: "no-store",
};

export function createHandler({ library, root }) {
  async function localImage(slug, number, index) {
    if (!root) return undefined;
    const stem = String(index + 1).padStart(3, "0");
    for (const ext of Object.keys(IMAGE_TYPES)) {
      try {
        await stat(path.join(root, "images", safeName(slug), safeName(number), `${stem}.${ext}`));
        return `/images/${encodeURIComponent(safeName(slug))}/${encodeURIComponent(safeName(number))}/${stem}.${ext}`;
      } catch {}
    }
    return undefined;
  }

  return async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    // On Vercel the original path arrives as ?p= (see vercel.json rewrites).
    const route = url.searchParams.get("p") || url.pathname;
    const parts = route.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
    const send = (status, body, cache = CACHE.none, extra = {}) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache, "X-Content-Type-Options": "nosniff", ...extra });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, { error: "METHOD_NOT_ALLOWED" });

    try {
      if (route === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": CACHE.page,
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'self'; img-src 'self' https://cdn.fareeqx.com https://fareeqx.com data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
        });
        return res.end(await readFile(PAGE));
      }

      if (parts[0] === "api" && parts[1] === "series" && parts.length === 2) {
        return send(200, await library.summary(), CACHE.list);
      }

      if (parts[0] === "api" && parts[1] === "series" && parts.length === 3) {
        const { chapters, ...meta } = await library.series(parts[2]);
        return send(200, {
          ...meta,
          chapters: chapters.map(({ pages, ...c }) => ({ ...c, pageCount: Array.isArray(pages) ? pages.length : undefined })),
        }, meta.partial ? CACHE.none : CACHE.series);
      }

      if (parts[0] === "api" && parts[1] === "chapter" && parts.length === 4) {
        const { series: d, chapter: c, next, prev } = await library.chapter(parts[2], parts[3]);
        const pages = await Promise.all((c.pages ?? []).map(async (src, n) => (await localImage(d.slug, c.number, n)) ?? src));
        const complete = !c.locked && pages.length > 0;
        return send(200, {
          slug: d.slug, title: d.title, number: c.number, chapterTitle: c.title, url: c.url, date: c.date,
          locked: Boolean(c.locked), pages, next, prev,
          // next may appear later for the newest chapter, so it is not part of the immutable payload's promise.
        }, c.locked ? CACHE.chapterLocked : complete ? (next ? CACHE.chapter : CACHE.series) : CACHE.none);
      }

      if (parts[0] === "images" && parts.length === 4 && root) {
        const ext = parts[3].split(".").pop().toLowerCase();
        const file = path.resolve(root, "images", parts[1], parts[2], parts[3]);
        if (!IMAGE_TYPES[ext] || !file.startsWith(path.join(root, "images") + path.sep)) return send(400, { error: "BAD_PATH" });
        try {
          const body = await readFile(file);
          res.writeHead(200, { "Content-Type": IMAGE_TYPES[ext], "Cache-Control": "public, max-age=86400" });
          return res.end(body);
        } catch {
          return send(404, { error: "NOT_FOUND" });
        }
      }

      return send(404, { error: "NOT_FOUND" });
    } catch (e) {
      if (e instanceof LibraryError) {
        return send(e.status, { error: e.code }, CACHE.none, e.retryAfter ? { "Retry-After": String(e.retryAfter) } : {});
      }
      return send(500, { error: "SERVER_ERROR" });
    }
  };
}

export function createViewer(outDir, { offline = false, fetcher, log = () => {}, ...libraryOptions } = {}) {
  const root = path.resolve(outDir);
  const store = createStore(root);
  // Visitors wait on these requests, so do not sit in long cool-downs:
  // one short retry, then serve stored data and pause upstream.
  const client = createClient({ fetcher, delayMs: 1500, concurrency: 1, rateLimitRetries: 1, timeoutMs: 15000, log });
  const library = createLibrary({ store, client, offline, log, ...libraryOptions });
  const handle = createHandler({ library, root });
  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  return Object.assign(server, { library });
}
