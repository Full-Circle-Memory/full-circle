// Run one or more connectors against a scratch store and print what they index.
//   node scripts/try.mjs imessage notes   (OC_DATA_DIR defaults to /tmp/oc-try)
import { openStore } from "../src/store.mjs";
import { createSync } from "../src/sync.mjs";
import { connector } from "../src/registry.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.env.OC_DATA_DIR || "/tmp/oc-try";
const store = openStore(dir);
const tool = process.env.OC_TOOL || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../native/macos/build/octool");
const sync = createSync(store, { tool });
for (const id of process.argv.slice(2)) {
  const c = connector(id);
  if (!c) { console.log(`no connector ${id}`); continue; }
  console.log(`\n== ${id}`, await sync.detect(c));
  const r = await sync.enqueue(id, true);
  const s = store.source(id);
  console.log("result", r, "state", s.state, s.state_detail, "bytes", s.source_bytes, "cursor", s.cursor?.slice(0, 120));
  console.log("kinds", store.kindCounts(id));
  for (const it of store.recent(id, 3)) console.log(" -", new Date(it.ts).toISOString(), it.kind, "|", it.title.slice(0, 80), "|", it.people.slice(0, 60), "|", it.body.slice(0, 160).replace(/\n/g, " ⏎ "));
}
process.exit(0);
