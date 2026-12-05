import { authorized } from "../lib/diagnostic.js";
import { rasterType } from "../lib/sample.js";

const PAGE_HOSTS = new Set(["fareeqx.com", "www.fareeqx.com"]);
const IMAGE_HOSTS = new Set([...PAGE_HOSTS, "cdn.fareeqx.com"]);
const MAX_HTML = 2_500_000;
const MAX_IMAGE = 4_200_000;

function safeUrl(value, hosts) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username &&
      !url.password && !url.hash && hosts.has(url.hostname) ? url : null;
  } catch { return null; }
}

export function pageTarget(value) {
  const url = safeUrl(value, PAGE_HOSTS);
  if (!url) return null;
  const path = url.pathname.replace(/^\/index\.php(?=\/)/i, "").replace(/\/$/, "") || "/";
  const keys = [...url.searchParams.keys()];
  if (path === "/ajax/search") {
    return keys.length === 1 && keys[0] === "keyword" &&
      url.searchParams.get("keyword").length <= 250 ? url : null;
  }
  if (!/^(?:\/|\/series(?:\/[^/%?#]+(?:%[0-9a-f]{2}[^/%?#]*)*(?:\/\d+(?:\.\d+)?)?)?)$/i.test(path)) return null;
  // Reject encoded separators or dot-segments, even when a source path is encoded.
  if (/%(?:2f|5c|00|25)/i.test(path) || path.includes("\\")) return null;
  if (keys.length === 0) return url;
  return keys.length === 1 && keys[0] === "page" &&
    /^\/series(?:\/[^/]+)?$/i.test(path) &&
    /^[1-9]\d{0,5}$/.test(url.searchParams.get("page")) ? url : null;
}

export function imageTarget(value) {
  const url = safeUrl(value, IMAGE_HOSTS);
  if (!url || url.pathname === "/" || /%(?:2f|5c|00|25)/i.test(url.pathname)) return null;
  return url;
}

async function readBounded(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("EMPTY_BODY");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error("BODY_TOO_LARGE");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally { await reader.cancel().catch(() => {}); }
}

function denied(response) {
  return response.headers.get("cf-mitigated") === "challenge";
}

export function createRelay(fetcher = (...args) => fetch(...args), env = process.env) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
    }
    if (!authorized(req.headers?.authorization, env.RX_TX_SHARED_SECRET))
      return res.status(401).json({ error: "UNAUTHORIZED" });
    if (env.TEAMX_ACCESS_APPROVED !== "true")
      return res.status(503).json({ error: "SOURCE_APPROVAL_REQUIRED" });

    const { kind, url, referer } = req.query || {};
    const parse = kind === "html" ? pageTarget : kind === "image" ? imageTarget : null;
    const target = parse?.(url);
    if (!target) return res.status(400).json({ error: "INVALID_TARGET" });
    const ref = referer ? pageTarget(referer) : new URL("https://fareeqx.com/");
    if (!ref) return res.status(400).json({ error: "INVALID_REFERER" });

    try {
      const upstream = await fetcher(target.href, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(7000),
        headers: {
          Accept: kind === "html" ? "text/html,application/xhtml+xml" : "image/jpeg,image/png,image/webp",
          "User-Agent": "Rx-Tx authorized Rany integration/1.0",
          Referer: ref.href,
        },
      });
      if (denied(upstream)) {
        await upstream.body?.cancel().catch(() => {});
        res.setHeader("cf-mitigated", "challenge");
        return res.status(403).json({ error: "UPSTREAM_CHALLENGE" });
      }
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get("location");
        await upstream.body?.cancel().catch(() => {});
        let next;
        try { next = location && parse(new URL(location, target).href); } catch {}
        if (!next) return res.status(502).json({ error: "INVALID_REDIRECT" });
        res.setHeader("Location", next.href);
        return res.status(upstream.status).end();
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => {});
        return res.status(upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502)
          .json({ error: "UPSTREAM_HTTP_" + upstream.status });
      }
      const type = upstream.headers.get("content-type") || "";
      if (kind === "html" && !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
        await upstream.body?.cancel().catch(() => {});
        return res.status(502).json({ error: "INVALID_HTML_TYPE" });
      }
      const buffer = await readBounded(upstream, kind === "html" ? MAX_HTML : MAX_IMAGE);
      if (kind === "html") {
        if (/<title[^>]*>\s*(?:just a moment|attention required|access denied)/i.test(buffer.toString("utf8")) ||
            /id=["']challenge-form["']/i.test(buffer.toString("utf8"))) {
          res.setHeader("cf-mitigated", "challenge");
          return res.status(403).json({ error: "UPSTREAM_CHALLENGE" });
        }
        res.setHeader("Content-Type", type);
      } else {
        const raster = rasterType(buffer);
        if (!raster) return res.status(502).json({ error: "INVALID_IMAGE_BYTES" });
        res.setHeader("Content-Type", raster);
      }
      res.setHeader("Content-Length", buffer.length);
      return res.status(200).send(buffer);
    } catch (error) {
      return res.status(502).json({ error: error?.message === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "UPSTREAM_ERROR" });
    }
  };
}
export default createRelay();
