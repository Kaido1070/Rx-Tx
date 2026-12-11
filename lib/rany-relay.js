import { authorized } from "./diagnostic.js";
import { classify, recovery } from "./recovery.js";

const HOSTS = new Set(["fareeqx.com", "www.fareeqx.com"]);
const LIMIT = 3_000_000;
const CACHE_LIMIT = 16_000_000;

// Match Rany's existing HTML transport contract; never accept image/admin URLs.
export function pageTarget(value) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || !HOSTS.has(url.hostname)) return null;
    const path = url.pathname.replace(/^\/index\.php(?=\/)/i, "").replace(/\/$/, "") || "/";
    if (/%(?:2f|5c|00|25)/i.test(path) || path.includes("\\")) return null;
    const keys = [...url.searchParams.keys()];
    if (path === "/ajax/search") return keys.length === 1 && keys[0] === "keyword" && url.searchParams.get("keyword").length <= 250 ? url : null;
    if (!/^(?:\/|\/series(?:\/(?:[^/%?#]|%[0-9a-f]{2})+(?:\/\d+(?:\.\d+)?)?)?)$/i.test(path)) return null;
    if (!keys.length) return url;
    return keys.length === 1 && keys[0] === "page" && /^\/series(?:\/[^/]+)?$/i.test(path) && /^[1-9]\d{0,5}$/.test(url.searchParams.get("page")) ? url : null;
  } catch { return null; }
}

async function readHtml(response) {
  const reader = response.body?.getReader();
  const chunks = []; let size = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMIT) throw new Error("BODY_TOO_LARGE");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally { await reader?.cancel().catch(() => {}); }
}

export function createRelay(fetcher = fetch, env = process.env, now = Date.now) {
  const cache = new Map(), pending = new Map();
  let cacheBytes = 0;
  async function request(target, referer) {
    const response = await fetcher(target.href, {
      method: "GET", redirect: "manual", signal: AbortSignal.timeout(9000),
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "Rx-Tx Rany integration/1.0", Referer: referer.href }
    });
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      const next = location && pageTarget(new URL(location, target).href);
      return next ? {status:response.status,location:next.href} : {status:502,error:"INVALID_REDIRECT"};
    }
    const code = classify(response);
    if (code) {
      await response.body?.cancel().catch(() => {});
      return {status:response.status >= 400 ? response.status : 403,error:code};
    }
    const type = response.headers.get("content-type") || "";
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
      await response.body?.cancel().catch(() => {});
      return {status:502,error:"INVALID_HTML_TYPE"};
    }
    const body = await readHtml(response);
    const htmlCode = classify(response,body.toString("utf8"));
    if (htmlCode) return {status:403,error:htmlCode};
    return {status:200,type,body};
  }

  return async function handler(req,res) {
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Rx-Tx-Contract","rany-html-v1");
    if (req.method !== "GET") { res.setHeader("Allow","GET"); return res.status(405).json({error:"METHOD_NOT_ALLOWED"}); }
    if (!authorized(req.headers?.authorization,env.RX_TX_SHARED_SECRET)) return res.status(401).json({error:"UNAUTHORIZED"});
    if (env.TEAMX_ACCESS_APPROVED !== "true") return res.status(503).json({error:"SOURCE_APPROVAL_REQUIRED"});
    const query = req.query || {};
    const target = query.kind === "html" && pageTarget(query.url);
    if (!target) return res.status(400).json({error:"INVALID_TARGET"});
    const referer = query.referer === undefined ? new URL("https://fareeqx.com/") : pageTarget(query.referer);
    if (!referer) return res.status(400).json({error:"INVALID_REFERER"});
    const key = target.href + "\n" + referer.href;
    try {
      for (const [k,hit] of cache) if (now() >= hit.until) { cacheBytes -= hit.value.body.length; cache.delete(k); }
      let value = cache.get(key)?.value;
      if (value) res.setHeader("X-Rx-Tx-Cache","HIT");
      else {
        res.setHeader("X-Rx-Tx-Cache",pending.has(key) ? "SHARED" : "MISS");
        if (!pending.has(key)) {
          if (pending.size >= 4) { res.setHeader("Retry-After","5"); return res.status(429).json({error:"RELAY_BUSY"}); }
          pending.set(key,request(target,referer).then(result=>{
            if (result.status === 200) {
              while (cache.size && (cacheBytes + result.body.length > CACHE_LIMIT || cache.size >= 128)) {
                const oldest = cache.keys().next().value;
                cacheBytes -= cache.get(oldest).value.body.length; cache.delete(oldest);
              }
              cache.set(key,{value:result,until:now()+120000}); cacheBytes += result.body.length;
            }
            return result;
          }).finally(()=>pending.delete(key)));
        }
        value = await pending.get(key);
      }
      if (value.location) { res.setHeader("Location",value.location); return res.status(value.status).end(); }
      if (value.error) return res.status(value.status).json({error:value.error,recovery:recovery(value.error)});
      res.setHeader("Content-Type",value.type);
      res.setHeader("Content-Length",value.body.length);
      return res.status(200).send(value.body);
    } catch (error) {
      const code = error?.message === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : error?.name === "TimeoutError" ? "TIMEOUT" : "UPSTREAM_ERROR";
      return res.status(502).json({error:code,recovery:recovery(code)});
    }
  };
}
