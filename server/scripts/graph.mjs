// Run the knowledge graph indexer by hand: node scripts/graph.mjs [--budget 40] [--runner claude] [--force]
// Uses the same data folder as the app unless OC_DATA_DIR is set. Safe next to a running app: one run at a time.
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createGraph } from "../src/graph.mjs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const dir = process.env.OC_DATA_DIR || path.join(os.homedir(), "Library/Application Support/One Context");
const store = openStore(dir);
if (arg("runner")) store.setSetting("kg_runner", arg("runner"));
const graph = createGraph(store, { dataDir: dir, log: (...a) => console.error(...a) });
const t = Date.now();
const tick = setInterval(() => console.error(JSON.stringify(graph.status())), 15000);
const st = await graph.run({ budget: Number(arg("budget", 20)), concurrency: Number(arg("concurrency", 2)), force: process.argv.includes("--force") });
clearInterval(tick);
console.log(JSON.stringify({ ...st, seconds: Math.round((Date.now() - t) / 1000) }, null, 1));
for (const a of graph.areas()) console.log(`${a.name.padEnd(24)} ${a.depth.padEnd(6)} ${String(a.fresh).padEnd(10)} ${a.sources.join(",")} | ${a.entities.map((e) => e.name).join(", ")}\n   ${a.summary || "-"}`);
