#!/usr/bin/env node
// Browse Team-X locally: node scripts/teamx-view.js [--out teamx-data] [--port 4173] [--offline]
// Chapters are fetched from the source on first open and stored in --out.
import { parseArgs } from "node:util";
import { createViewer } from "../lib/viewer-server.js";

const { values: opt } = parseArgs({
  options: {
    out: { type: "string", default: "teamx-data" },
    port: { type: "string", default: "4173" },
    host: { type: "string", default: "127.0.0.1" },
    offline: { type: "boolean", default: false },
  },
});

const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const server = createViewer(opt.out, { offline: opt.offline, log });
server.listen(Number(opt.port), opt.host, () => {
  const shown = opt.host === "0.0.0.0" ? "localhost" : opt.host;
  console.log(`مكتبة Team-X: http://${shown}:${opt.port}  (البيانات في ${opt.out}/${opt.offline ? "، بدون اتصال بالمصدر" : "، الفصول تُجلب عند أول فتح"})`);
});
