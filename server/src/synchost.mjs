// Runs the sync engine in a worker thread and watches it. If a connector hangs (usually a
// macOS permission prompt nobody has answered yet), the source is parked and a fresh worker
// takes over, so the rest keep syncing and the API never blocks.
import { Worker } from "node:worker_threads";
import { emit } from "./events.mjs";
import { connector } from "./registry.mjs";

const DETECT_LIMIT = 15_000;

export function createSyncHost(store, { dir, tool, log = console.log }) {
  let worker = null;
  let status = { running: null, queued: [] };
  let current = null; // { id, op, at }
  const skip = {}; // source id → ms until we try it again

  function spawn() {
    const w = new Worker(new URL("./worker.mjs", import.meta.url), { workerData: { dir, tool, skip } });
    w.on("message", (m) => {
      if (w !== worker) return;
      if (m.t === "event") emit(m.e.type, m.e.data);
      else if (m.t === "status") status = m.status;
      else if (m.t === "run") current = m.op === "idle" ? null : m;
      else if (m.t === "log") log(m.line);
    });
    w.on("error", (e) => log("[worker] crashed:", e.stack || e));
    w.on("exit", (code) => {
      if (w === worker) {
        log(`[worker] exited (${code}), restarting`);
        worker = spawn();
      }
    });
    return w;
  }

  // Watchdog: a detect that takes this long is waiting on macOS, not on disk.
  setInterval(() => {
    if (!current) return;
    const c = connector(current.id);
    const limit = current.op === "detect" ? DETECT_LIMIT : (c?.timeout ?? 10 * 60_000) + 30_000;
    if (Date.now() - current.at < limit) return;
    const id = current.id;
    log(`[watchdog] ${id} stuck in ${current.op} for ${Math.round((Date.now() - current.at) / 1000)}s: parking it, fresh worker`);
    skip[id] = Date.now() + 10 * 60_000;
    store.updateSource(id, { state: "needs_permission", state_detail: "Waiting for you to allow access in the macOS prompt", syncing: 0 });
    emit("sources");
    const stuck = worker;
    worker = null;
    current = null;
    stuck.removeAllListeners("exit");
    stuck.terminate().catch(() => {});
    worker = spawn();
  }, 3000);

  const send = (m) => worker?.postMessage(m);
  return {
    start() {
      // Clear stale "syncing" flags from a previous run.
      store.db.exec("UPDATE sources SET syncing = 0");
      worker = spawn();
    },
    enqueue: (id, force = false) => (send({ t: "enqueue", id, force }), Promise.resolve({ queued: true })),
    syncAll: (force = false) => send({ t: "syncAll", force }),
    detectAll: async () => send({ t: "detectAll" }),
    status: () => status,
  };
}
