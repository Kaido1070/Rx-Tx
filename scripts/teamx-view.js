#!/usr/bin/env node
// Browse crawled Team-X data locally: node scripts/teamx-view.js [--out teamx-data] [--port 4173]
import { parseArgs } from "node:util";
import { createViewer } from "../lib/viewer-server.js";

const { values: opt } = parseArgs({
  options: {
    out: { type: "string", default: "teamx-data" },
    port: { type: "string", default: "4173" },
    host: { type: "string", default: "127.0.0.1" },
  },
});

const server = createViewer(opt.out);
server.listen(Number(opt.port), opt.host, () => {
  const shown = opt.host === "0.0.0.0" ? "localhost" : opt.host;
  console.log(`مكتبة Team-X: http://${shown}:${opt.port}  (البيانات من ${opt.out}/، Ctrl+C للإيقاف)`);
});
