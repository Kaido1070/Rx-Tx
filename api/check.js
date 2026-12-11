import { diagnose } from "../lib/diagnostic.js";
import { recovery } from "../lib/recovery.js";

// Public, fixed-target trial only. Share recent results and coalesce concurrent
// calls in the same instance; no arbitrary URLs, no image or content relay.
let cached;
let pending;
export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow","GET");
    return res.status(405).json({error:"METHOD_NOT_ALLOWED"});
  }
  if (process.env.TEAMX_ACCESS_APPROVED !== "true") {
    return res.status(503).json({error:"SOURCE_APPROVAL_REQUIRED",recovery:recovery("SOURCE_APPROVAL_REQUIRED")});
  }
  const now = Date.now();
  if (!cached || now >= cached.until) {
    if (!pending) {
      pending = diagnose().then(result => {
        const delay = Math.max(120,...Object.values(result.results).map(row=>row.recovery?.retryAfterSeconds || 0));
        cached = {result,until:Date.now()+delay*1000};
      }).finally(() => { pending = undefined; });
    }
    await pending;
  }
  // CDN caching further reduces repeated calls across instances. Never returns
  // credentials or upstream page contents, only fixed-route diagnostic metadata.
  res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=120");
  return res.status(cached.result.ok ? 200 : 502).json({...cached.result,nextCheckAt:new Date(cached.until).toISOString()});
}
