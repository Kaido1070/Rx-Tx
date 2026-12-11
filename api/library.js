// Vercel entry for the reader site: the page + on-demand JSON API.
// Storage is the function's /tmp (per instance, not permanent); what
// keeps load off Team-X there is the CDN cache (Cache-Control s-maxage)
// plus request sharing, the busy limit and the pause-on-block logic.
import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, createStore } from "../lib/crawler.js";
import { createLibrary } from "../lib/library.js";
import { createHandler } from "../lib/viewer-server.js";

const ROOT = process.env.TEAMX_DATA_DIR || "/tmp/teamx-data";
const SNAPSHOT = fileURLToPath(new URL("../data/series.json", import.meta.url));
let handle;

async function init() {
  // Seed the catalogue from the bundled snapshot; the feed keeps it current.
  await mkdir(ROOT, { recursive: true });
  try { await stat(path.join(ROOT, "series.json")); } catch {
    try { await copyFile(SNAPSHOT, path.join(ROOT, "series.json")); } catch {}
  }
  const client = createClient({ delayMs: 1500, concurrency: 1, rateLimitRetries: 1, timeoutMs: 12000, log: console.log });
  const library = createLibrary({ store: createStore(ROOT), client, log: console.log, maxQueue: 6 });
  return createHandler({ library, root: undefined });
}

export default async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (process.env.TEAMX_ACCESS_APPROVED !== "true") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "SOURCE_APPROVAL_REQUIRED" });
  }
  handle ??= await init();
  return handle(req, res);
}
