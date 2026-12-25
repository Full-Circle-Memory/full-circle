// Runs connectors: detect state, sync incrementally, record stats. One source at a time.
import { CONNECTORS, connector } from "./registry.mjs";
import { emit } from "./events.mjs";
import { contactMap } from "./contactbook.mjs";
import path from "node:path";
import { DAY, HOME, LIB, PermissionError, probe } from "./util.mjs";

// Sources that never touch a macOS-protected location. Everything else waits for Full Disk
// Access, so a fresh install shows one clear "Grant access" instead of a wall of prompts.
const NO_FDA_NEEDED = new Set(["bee", "claudecode", "codex", "cursor", "gemini", "aider", "opencode", "windsurf", "cline", "git", "chrome", "arc", "location", "slack", "lunchmoney", "spark"]);
const FDA_MARKERS = ["Messages/chat.db", "Safari/History.db", "Application Support/Knowledge/knowledgeC.db", "Mail"].map((p) => path.join(LIB, p));

/** true / false, or null when none of the markers exist on this Mac. These deny instantly, never prompt. */
export function hasFullDiskAccess() {
  const r = FDA_MARKERS.map(probe);
  if (r.includes("ok")) return true;
  if (r.includes("denied")) return false;
  return null;
}

const MIN = 60_000;

export function createSync(store, { tool, log = console.log, skip = {}, onRun = () => {} }) {
  const queue = [];
  let running = null;

  function ctxFor(c) {
    const src = store.source(c.id);
    return {
      id: c.id,
      home: HOME,
      store,
      tool,
      config: src.config,
      cursor: src.cursor ? safeParse(src.cursor) : null,
      /** Default history window for a first sync. */
      since: Date.now() - (c.window ?? 365) * DAY,
      setCursor(v) {
        store.updateSource(c.id, { cursor: JSON.stringify(v) });
        this.cursor = v;
      },
      setConfig(patch) {
        const cur = store.source(c.id).config;
        store.updateSource(c.id, { config: { ...cur, ...patch } });
      },
      upsert(items) {
        const n = store.upsertItems(c.id, items);
        this.added += n;
        if (n) emit("items", { source: c.id, added: n });
        return n;
      },
      setSourceBytes(n) {
        store.updateSource(c.id, { source_bytes: Math.round(n) || 0 });
      },
      contacts: contactMap,
      log: (...a) => log(`[${c.id}]`, ...a),
      added: 0,
    };
  }

  async function detect(c) {
    if (skip[c.id] && Date.now() < skip[c.id]) return { state: "needs_permission", detail: "Waiting for you to allow access in the macOS prompt" };
    if (!NO_FDA_NEEDED.has(c.id) && hasFullDiskAccess() === false) {
      store.updateSource(c.id, { state: "needs_permission", state_detail: "Needs Full Disk Access" });
      return { state: "needs_permission", detail: "Needs Full Disk Access" };
    }
    const ctx = ctxFor(c);
    let res;
    onRun(c.id, "detect");
    try {
      res = (await c.detect(ctx)) || { state: "available" };
    } catch (e) {
      res = e instanceof PermissionError ? { state: "needs_permission", detail: e.message } : { state: "error", detail: e.message };
    }
    onRun(c.id, "idle");
    store.updateSource(c.id, { state: res.state, state_detail: res.detail ?? null });
    return res;
  }

  async function detectAll() {
    for (const c of CONNECTORS) await detect(c);
    emit("sources");
  }

  async function syncOne(id, { force = false } = {}) {
    const c = connector(id);
    if (!c) throw new Error(`Unknown source ${id}`);
    const src = store.source(id);
    if (!src.enabled && !force) return { skipped: "disabled" };
    const d = await detect(c);
    if (d.state !== "available") {
      emit("sources");
      return { skipped: d.state };
    }
    const t0 = Date.now();
    store.updateSource(id, { syncing: 1 });
    emit("sources");
    const ctx = ctxFor(c);
    let error = null;
    onRun(id, "sync");
    try {
      await withTimeout(c.sync(ctx), c.timeout ?? 10 * MIN);
    } catch (e) {
      error = e instanceof PermissionError ? null : e.message || String(e);
      if (e instanceof PermissionError) store.updateSource(id, { state: "needs_permission", state_detail: e.message });
      log(`[${id}] sync failed:`, e.stack || e);
    }
    onRun(id, "idle");
    const ms = Date.now() - t0;
    store.updateSource(id, {
      syncing: 0,
      last_sync_at: error ? src.last_sync_at : Date.now(),
      last_sync_ms: ms,
      last_added: ctx.added,
      last_error: error,
    });
    store.prep("INSERT INTO sync_log(ts, source, added, ms, error) VALUES(?, ?, ?, ?, ?)").run(Date.now(), id, ctx.added, ms, error);
    log(`[${id}] synced +${ctx.added} in ${ms}ms${error ? ` (error: ${error})` : ""}`);
    emit("sources");
    return { added: ctx.added, ms, error };
  }

  async function pump() {
    if (running) return;
    while (queue.length) {
      const { id, force, resolve } = queue.shift();
      running = id;
      try {
        resolve(await syncOne(id, { force }));
      } catch (e) {
        resolve({ error: e.message });
      }
    }
    running = null;
    emit("sources");
  }

  function enqueue(id, force = false) {
    const existing = queue.find((q) => q.id === id);
    // One already running may have started before the change that asked for this.
    if (existing || (running === id && !force)) return Promise.resolve({ queued: true });
    return new Promise((resolve) => {
      queue.push({ id, force, resolve });
      pump();
    });
  }

  function syncAll(force = false) {
    for (const c of CONNECTORS) if (store.source(c.id).enabled) enqueue(c.id, force);
  }

  function due() {
    const every = store.getSetting("sync_interval_min", 15) * MIN;
    for (const c of CONNECTORS) {
      const s = store.source(c.id);
      if (!s.enabled) continue;
      const interval = Math.max(every, (c.minInterval ?? 0) * MIN);
      if (!s.last_sync_at || Date.now() - s.last_sync_at > interval) enqueue(c.id);
    }
  }

  let timer = null;
  function start() {
    detectAll().then(due);
    timer = setInterval(due, MIN);
    // Re-check permissions now and then: the user may have just granted Full Disk Access.
    setInterval(() => detectAll(), 5 * MIN);
  }
  const stop = () => clearInterval(timer);

  const park = (id, until) => (skip[id] = until);
  return { start, stop, enqueue, syncAll, detect, detectAll, skip: park, status: () => ({ running, queued: queue.map((q) => q.id) }) };
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`Timed out after ${Math.round(ms / 1000)}s`)), ms)))]).finally(() =>
    clearTimeout(t),
  );
}
const safeParse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
