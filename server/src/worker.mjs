// Sync worker thread. Connectors read other apps' files, and macOS can park a file open()
// while it shows a permission prompt. Running them here keeps the API and MCP responsive.
import { parentPort, workerData } from "node:worker_threads";
import { openStore } from "./store.mjs";
import { createSync } from "./sync.mjs";
import { bus } from "./events.mjs";

const { dir, tool, skip = {} } = workerData;
const store = openStore(dir);
const log = (...a) => parentPort.postMessage({ t: "log", line: a.join(" ") });
const sync = createSync(store, { tool, log, skip, onRun: (id, op) => parentPort.postMessage({ t: "run", id, op, at: Date.now() }) });

bus.on("event", (e) => parentPort.postMessage({ t: "event", e }));
parentPort.on("message", async (m) => {
  if (m.t === "enqueue") sync.enqueue(m.id, m.force);
  else if (m.t === "syncAll") sync.syncAll(m.force);
  else if (m.t === "detectAll") await sync.detectAll();
  else if (m.t === "skip") sync.skip(m.id, m.until);
  parentPort.postMessage({ t: "status", status: sync.status() });
});
setInterval(() => parentPort.postMessage({ t: "status", status: sync.status() }), 2000);
sync.start();
