// REST API for the UI. Loopback only, behind the Host/Origin guard in main.mjs, and every route
// (except ones registered with { open: true }) needs the UI token the native app hands its web view.
// AI tokens are never accepted here: they only open /mcp/<token>.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { CONNECTORS, connector } from "./registry.mjs";
import { bus, emit } from "./events.mjs";
import { hasFullDiskAccess } from "./sync.mjs";
import { dirSize, fileSize, run } from "./util.mjs";
import { deleteAllSecrets, mcpKey, mcpTokenFor, newMcpToken, storeMcpToken } from "./secrets.mjs";
import { deleteSecret, setSecret } from "./keychain.mjs";
import { hashToken, presentedUiToken, safeEqual } from "./security.mjs";
import { trackOf } from "./track.mjs";
import { typeOf } from "./types.mjs";
import { folderList, foldersOf, forgetOutside, withFolders } from "./folders.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Feature routes live one file each in ./routes: `export default function ({ on, store, ... }) {}`.
const ROUTES_DIR = path.join(here, "routes");
const ROUTE_MODS = fs.existsSync(ROUTES_DIR)
  ? await Promise.all(
      fs
        .readdirSync(ROUTES_DIR)
        .filter((f) => f.endsWith(".mjs"))
        .sort()
        .map((f) => import(new URL(`./routes/${f}`, import.meta.url).href).then((m) => m.default)),
    )
  : [];
const BRIDGE = path.resolve(here, "../bin/oc-mcp-bridge.mjs");
// The apps the Connect sheet offers. "claude" is kept for links made before Desktop and Code split.
const CLIENTS = {
  claudedesktop: { name: "Claude Desktop", live: true },
  claudecode: { name: "Claude Code", live: true },
  cursor: { name: "Cursor", live: true },
  chatgpt: { name: "ChatGPT", live: false, why: "ChatGPT needs a web address for this Mac. This one doesn't have one yet." },
  other: { name: "MCP app", live: true },
  claude: { name: "Claude", live: true, hidden: true },
};
/** What the macOS picker asks for, by what a source needs. The first one is the default. */
const PICK = {
  folders: { folder: "Pick the folders for Full Circle to read" },
  file: { file: "Pick your ChatGPT export (.zip or conversations.json)" },
  health: { file: "Pick your Health export (export.zip or export.xml)", folder: "Pick the folder your export app keeps in sync" },
};
/** The built-in chat holds an `ais` row so its reads are gated and logged like any AI. It is not a connected app. */
const INTERNAL = new Set(["chat"]);

const APP_VERSION = createRequire(import.meta.url)("../package.json").version;

export function createApi({ store, sync, policy, peers, graph = null, remote = null, port, dataDir, uiToken = null, dev = false }) {
  const base = () => `http://127.0.0.1:${port}`;

  function sourceView(c, counts) {
    const s = store.source(c.id);
    const n = counts[c.id];
    return {
      id: c.id,
      name: c.name,
      catalog: c.catalog,
      kind: c.kind,
      type: typeOf(c.id, c.kind),
      unit: c.unit,
      sensitive: !!c.sensitive,
      permission: c.permission || null,
      setup: c.setup || null,
      private: !!c.private,
      token: c.provider ? { url: c.provider.tokenUrl, hint: c.provider.tokenHint } : null,
      reads: c.reads || [],
      never: c.never || [],
      enabled: !!s.enabled,
      state: s.state || "unknown",
      detail: s.state_detail,
      syncing: !!s.syncing,
      lastSyncAt: s.last_sync_at,
      lastSyncMs: s.last_sync_ms,
      lastAdded: s.last_added,
      lastError: s.last_error,
      count: n?.n || 0,
      bytes: s.source_bytes ?? null,
      indexedBytes: n?.bytes || 0,
      latest: n?.latest || null,
      earliest: n?.earliest || null,
      config: s.config,
    };
  }

  function aiView(a) {
    return {
      id: a.id,
      name: a.name,
      client: a.client,
      // Signed in over the web, with its own list of sources. The rest use a private link on this Mac.
      remote: !!a.remote,
      sources: a.remote ? store.prep("SELECT source FROM access WHERE ai_id = ? AND level = 'full'").all(a.id).map((r) => r.source) : null,
      createdAt: a.created_at,
      lastCallAt: a.last_call_at,
      clientInfo: a.client_info ? JSON.parse(a.client_info) : null,
    };
  }
  const ais = () => store.prep("SELECT * FROM ais ORDER BY created_at").all().filter((a) => !INTERNAL.has(a.client));

  function setupFor(a) {
    if (a.remote) throw httpError(400, "This AI signs in over the web. It has no private link.");
    const token = mcpTokenFor(a);
    if (!token) throw httpError(409, "This AI's link can't be shown any more. Rotate it to get a new one.");
    const url = `${base()}/mcp/${token}`;
    const name = ["claude", "claudedesktop", "claudecode", "cursor"].includes(a.client) ? "full-circle" : `full-circle-${a.id}`;
    const desktop = { mcpServers: { [name]: { command: process.execPath, args: [BRIDGE, url] } } };
    const cursor = { url };
    return {
      url,
      claudeCode: `claude mcp add --transport http --scope user ${name} ${url}`,
      claudeDesktop: JSON.stringify(desktop, null, 2),
      cursor: JSON.stringify({ mcpServers: { [name]: cursor } }, null, 2),
      cursorLink: `cursor://anysphere.cursor-deeplink/mcp/install?name=${name}&config=${Buffer.from(JSON.stringify(cursor)).toString("base64")}`,
      desktopConfigPath: path.join(os.homedir(), "Library/Application Support/Claude/claude_desktop_config.json"),
    };
  }

  function state() {
    const counts = store.sourceCounts();
    const list = ais();
    const sources = CONNECTORS.map((c) => sourceView(c, counts));
    const totals = store.totals();
    return {
      machine: store.device.name,
      device: store.device,
      devices: deviceList(),
      fullDiskAccess: hasFullDiskAccess(),
      port,
      sources,
      ais: list.map(aiView),
      clients: CLIENTS,
      remote: remoteView(),
      totals: { items: totals.n, bytes: totals.bytes, dbBytes: fileSize(path.join(dataDir, "context.db"), path.join(dataDir, "context.db-wal")) },
      sync: sync.status(),
      settings: settings(),
      zone: trackOf(store).current.zone,
    };
  }

  /** The web connector: null until this Mac was given a public address (scripts/remote.mjs). */
  function remoteView() {
    const url = store.getSetting("remote_url", null);
    return url ? { url: `${url}/mcp`, on: !!store.getSetting("public_url", null), lastSignIn: remote?.oauth.lastSignIn() || null } : null;
  }

  function deviceList() {
    return store.devices().map((d) => ({ id: d.id, name: d.name, icon: d.icon, model: d.model, self: !!d.self, lastSeen: d.last_seen, paired: !!d.self || !!d.paired_at }));
  }

  function settings() {
    return {
      syncIntervalMin: store.getSetting("sync_interval_min", 15),
      dataDir,
    };
  }

  /* --------------------------------------------------------------- routes */
  const routes = [];
  /** opts.open: no UI token needed (health checks, browser callbacks). The Host/Origin guard still applies. */
  const on = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`), fn, open: !!opts.open });

  on("GET", "/api/health", () => ({ ok: true, version: APP_VERSION }), { open: true });
  on("GET", "/api/state", () => state());

  on("GET", "/api/sources/:id", ({ id }, q) => {
    const c = connector(id);
    if (!c) throw httpError(404, "No such source");
    const before = q.get("before") ? Number(q.get("before")) : undefined;
    return {
      source: sourceView(c, store.sourceCounts()),
      folders: PICK[c.setup]?.folder ? folderList(store, id, c.suggest?.()) : undefined,
      suggest: c.suggest?.(),
      kinds: store.kindCounts(id),
      recent: store.recent(id, Number(q.get("n") || 40), before, { devices: q.get("devices") ? q.get("devices").split(",") : undefined }).map((it) => ({ ...preview(it), zone: trackOf(store).zone(it.ts) })),
      history: store.prep("SELECT ts, added, ms, error FROM sync_log WHERE source = ? ORDER BY ts DESC LIMIT 10").all(id),
    };
  });
  on("POST", "/api/sources/:id", ({ id }, q, body) => {
    if (!connector(id)) throw httpError(404, "No such source");
    if (typeof body.enabled === "boolean") {
      store.updateSource(id, { enabled: body.enabled ? 1 : 0 });
      if (body.enabled) sync.enqueue(id);
    }
    if (body.config) store.updateSource(id, { config: { ...store.source(id).config, ...body.config } });
    emit("sources");
    return { ok: true };
  });
  on("POST", "/api/sources/:id/sync", ({ id }) => {
    sync.enqueue(id, true);
    return { queued: true };
  });
  on("POST", "/api/sources/:id/clear", ({ id }) => {
    store.deleteSourceItems(id);
    store.updateSource(id, { cursor: null, last_sync_at: null });
    emit("sources");
    return { ok: true };
  });
  on("POST", "/api/sync", () => {
    sync.syncAll(true);
    return { queued: true };
  });
  on("POST", "/api/detect", async () => {
    await sync.detectAll();
    return { ok: true };
  });

  // Native pickers, shown by macOS itself. The daemon only stores the chosen paths. The one path a
  // request may name is a folder the source itself suggested.
  on("POST", "/api/sources/:id/pick", async ({ id }, q, body) => {
    const c = connector(id);
    const ask = PICK[c?.setup];
    if (!ask) throw httpError(400, "This source has nothing to pick");
    const kind = ask[body.kind] ? body.kind : Object.keys(ask)[0];
    let picked = [];
    if (body.path) {
      if (!c.suggest?.().some((s) => s.path === body.path && s.kind === kind)) throw httpError(400, "Pick that one yourself");
      picked = [body.path];
    } else {
      const many = kind === "folder";
      const script = many
        ? `set out to ""\nrepeat with f in (choose folder with prompt "${ask[kind]}" with multiple selections allowed)\nset out to out & POSIX path of f & linefeed\nend repeat\nout`
        : `POSIX path of (choose file with prompt "${ask[kind]}")`;
      try {
        picked = (await run("/usr/bin/osascript", ["-e", `tell application "System Events" to activate`, "-e", script], { timeout: 300_000 })).split("\n").map((s) => s.trim()).filter(Boolean);
      } catch {}
      if (!picked.length) return { cancelled: true };
    }
    const cfg = store.source(id).config;
    store.updateSource(id, { config: kind === "folder" ? withFolders(cfg, [...foldersOf(cfg), ...picked]) : { ...cfg, path: picked[0] }, enabled: 1 });
    sync.enqueue(id, true);
    emit("sources");
    return { picked: picked[0], folders: foldersOf(store.source(id).config) };
  });
  on("POST", "/api/sources/:id/unpick", async ({ id }, q, body) => {
    const cfg = store.source(id).config;
    if (body.kind === "file") {
      const { path: gone, ...rest } = cfg;
      store.updateSource(id, { config: rest });
    } else {
      store.updateSource(id, { config: withFolders(cfg, foldersOf(cfg).filter((f) => f !== body.folder)) });
      forgetOutside(store, id);
    }
    // With nothing left to read there is no sync, so what the page says comes from here.
    if (foldersOf(store.source(id).config).length) sync.enqueue(id, true);
    else await sync.detectAll();
    emit("sources");
    return { ok: true, folders: foldersOf(store.source(id).config) };
  });

  on("POST", "/api/open-settings", async (p, q, body) => {
    const panes = {
      fda: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
      contacts: "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts",
      photos: "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos",
    };
    await run("/usr/bin/open", [panes[body.pane] || panes.fda]);
    return { ok: true };
  });
  // Only ever the data folder: `open <any path>` would launch apps and scripts.
  on("POST", "/api/reveal", async () => {
    await run("/usr/bin/open", [dataDir]);
    return { ok: true };
  });

  on("GET", "/api/items/:id", ({ id }) => store.item(id) || httpError(404, "Not found"));

  on("POST", "/api/ais", (p, q, body) => {
    const client = CLIENTS[body.client] ? body.client : "other";
    if (!CLIENTS[client].live) throw httpError(400, CLIENTS[client].why);
    const id = `${client}-${crypto.randomBytes(3).toString("hex")}`;
    const token = newMcpToken();
    const name = String(body.name || CLIENTS[client].name).slice(0, 60);
    // SQLite keeps only the hash. The plaintext lives in the Keychain so setup can be shown again.
    setSecret(mcpKey(id), token);
    store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES(?, ?, ?, ?, ?)").run(id, name, client, hashToken(token), Date.now());
    emit("ais");
    const a = store.prep("SELECT * FROM ais WHERE id = ?").get(id);
    return { ai: aiView(a), setup: setupFor(a) };
  });
  on("GET", "/api/ais/:id/setup", ({ id }) => {
    const a = store.prep("SELECT * FROM ais WHERE id = ?").get(id);
    if (!a) throw httpError(404, "No such AI");
    return { ai: aiView(a), setup: setupFor(a) };
  });
  on("POST", "/api/ais/:id", ({ id }, q, body) => {
    if (body.name) store.prep("UPDATE ais SET name = ? WHERE id = ?").run(String(body.name).slice(0, 60), id);
    if (body.rotate && store.prep("SELECT 1 FROM ais WHERE id = ? AND remote = 0").get(id)) {
      storeMcpToken(store, id, newMcpToken());
      store.prep("UPDATE ais SET first_call_at = NULL WHERE id = ?").run(id);
    }
    emit("ais");
    return { ok: true };
  });
  on("DELETE", "/api/ais/:id", ({ id }) => {
    if (store.prep("SELECT 1 FROM ais WHERE id = ? AND remote = 1").get(id)) remote?.oauth.dropPending();
    store.prep("DELETE FROM ais WHERE id = ?").run(id);
    store.prep("DELETE FROM access WHERE ai_id = ?").run(id);
    store.prep("DELETE FROM oauth_tokens WHERE ai_id = ?").run(id);
    deleteSecret(mcpKey(id));
    emit("ais");
    return { ok: true };
  });
  /** Writes the Full Circle entry into Claude Desktop's config, keeping a backup. Only on click. */
  on("POST", "/api/ais/:id/install-desktop", ({ id }) => {
    const a = store.prep("SELECT * FROM ais WHERE id = ?").get(id);
    if (!a) throw httpError(404, "No such AI");
    const s = setupFor(a);
    const file = s.desktopConfigPath;
    let cfg = {};
    if (fs.existsSync(file)) {
      cfg = JSON.parse(fs.readFileSync(file, "utf8") || "{}");
      fs.copyFileSync(file, `${file}.bak-onecontext`);
    } else fs.mkdirSync(path.dirname(file), { recursive: true });
    // Drop the entry written under the old name, or Claude would list this app twice.
    const { "one-context": old, ...rest } = cfg.mcpServers || {};
    const ours = !old || old.args?.some((x) => String(x).endsWith(path.basename(BRIDGE)));
    cfg.mcpServers = { ...(ours ? rest : cfg.mcpServers), ...JSON.parse(s.claudeDesktop).mcpServers };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
    return { ok: true, file, restart: "Quit and reopen Claude to load Full Circle." };
  });
  /** Hands the link to Cursor's own install prompt. The URL is built here, never taken from the request. */
  on("POST", "/api/ais/:id/open-cursor", async ({ id }) => {
    const a = store.prep("SELECT * FROM ais WHERE id = ?").get(id);
    if (!a) throw httpError(404, "No such AI");
    await run("/usr/bin/open", [setupFor(a).cursorLink]);
    return { ok: true };
  });
  on("GET", "/api/activity", (p, q) => ({
    activity: store.activity({ limit: Number(q.get("limit") || 200), ai: q.get("ai") || undefined, source: q.get("source") || undefined }),
  }));

  /** Clears the activity log on this Mac. */
  on("POST", "/api/activity/clear", () => {
    store.prep("DELETE FROM activity").run();
    emit("activity");
    return { ok: true };
  });

  /**
   * A support report the user can read before sharing. Allowlist only: versions, source states,
   * counts bucketed to yes/no, errors as a short code. Never item text,
   * queries, file names, device names, AI names or tokens. Nothing is sent anywhere.
   */
  on("GET", "/api/diagnostics", () => {
    const counts = store.sourceCounts();
    // Error codes only, never the error text: a message can carry a file name or a contact.
    const code = (e) => {
      if (!e) return null;
      const m = String(e);
      if (/permission|denied|not permitted|full disk|EPERM|EACCES|authoriz/i.test(m)) return "permission";
      if (/ENOENT|not found|no such|missing/i.test(m)) return "not_found";
      if (/timed? ?out|ETIMEDOUT/i.test(m)) return "timeout";
      if (/locked|busy|SQLITE_BUSY/i.test(m)) return "busy";
      return "failed";
    };
    const list = ais();
    return {
      app: APP_VERSION,
      macos: os.release(),
      arch: process.arch,
      node: process.versions.node,
      uptimeMin: Math.round(process.uptime() / 60),
      fullDiskAccess: hasFullDiskAccess(),
      ais: { total: list.length, connected: list.filter((a) => a.first_call_at).length },
      macs: store.devices().filter((d) => !d.self && d.paired_at).length,
      sources: CONNECTORS.map((c) => {
        const s = store.source(c.id);
        return { id: c.id, on: !!s.enabled, state: s.state || "unknown", hasItems: (counts[c.id]?.n || 0) > 0, error: code(s.last_error) };
      }),
    };
  });

  /** Writes the activity log to ~/Downloads as CSV and shows it in Finder. */
  on("POST", "/api/activity/export", async () => {
    const rows = store.activity({ limit: 100000 });
    const names = Object.fromEntries(ais().map((a) => [a.id, a.name]));
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = ["time,ai,tool,query,source,level,result,blocked", ...rows.map((r) => [new Date(r.ts).toISOString(), names[r.ai_id] || r.ai_id, r.tool, r.query, r.source, r.level, r.result, r.blocked].map(esc).join(","))].join("\n");
    const file = path.join(os.homedir(), "Downloads", `full-circle-activity-${new Date().toLocaleDateString("en-CA")}.csv`);
    fs.writeFileSync(file, csv);
    await run("/usr/bin/open", ["-R", file]);
    return { file };
  });
  on("POST", "/api/restart", () => {
    setTimeout(() => process.exit(0), 200);
    return { restarting: true };
  });

  on("PUT", "/api/settings", (p, q, body) => {
    if (body.syncIntervalMin) store.setSetting("sync_interval_min", clamp(Number(body.syncIntervalMin), 5, 24 * 60));
    emit("settings");
    return settings();
  });
  /**
   * Wipe the index: items, search index, activity, caches, sync logs and cursors, then VACUUM and
   * truncate the WAL so nothing is left in free pages. Sources stay on and re-index from scratch.
   * { all: true } deletes everything: also AIs, paired Macs (told to unpair), source settings and
   * every Full Circle secret in the Keychain. Sources are switched off so nothing re-indexes.
   */
  on("POST", "/api/wipe", async (p, q, body) => {
    if (body.confirm !== "wipe") throw httpError(400, 'Send {"confirm":"wipe"}');
    if (body.all === true) {
      for (const d of store.prep("SELECT id FROM devices WHERE self = 0").all()) await peers?.unpair?.(d.id, { purge: true }).catch(() => {});
      deleteAllSecrets(store);
      store.wipe({ all: true });
      remote?.oauth.dropPending();
      remote?.apply();
      emit("sources");
      emit("ais");
      emit("devices");
      return { ok: true, all: true };
    }
    store.wipe();
    emit("sources");
    sync.syncAll();
    return { ok: true };
  });

  const ctx = { on, store, sync, policy, peers, graph, remote, remoteView, port, dataDir, preview, httpError, aiView, ais, emit, base };
  for (const register of ROUTE_MODS) if (typeof register === "function") register(ctx);

  const authed = (req) => dev || !uiToken || safeEqual(presentedUiToken(req), uiToken);
  const deny = (res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end('{"error":"Full Circle only answers its own app"}');
    return true;
  };

  async function handle(req, res, url, body) {
    if (url.pathname === "/api/events" && req.method === "GET") return authed(req) ? (events(req, res), true) : deny(res);
    const r = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!r) return false;
    if (!r.open && !authed(req)) return deny(res);
    let parsed = {};
    try {
      parsed = body ? JSON.parse(body) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"bad json"}');
      return true;
    }
    try {
      const out = await r.fn(url.pathname.match(r.re).groups || {}, url.searchParams, parsed);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(e.status || 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
    return true;
  }

  function events(req, res) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": hi\n\n");
    const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    bus.on("event", send);
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    req.on("close", () => {
      bus.off("event", send);
      clearInterval(ping);
    });
  }

  return { handle, events, state };
}

export function preview(it) {
  return {
    id: it.id,
    source: it.source,
    kind: it.kind,
    title: it.title,
    ts: it.ts,
    people: it.people,
    snippet: it.snippet || String(it.body).slice(0, 280),
    meta: it.meta,
    device: it.device,
    devices: it.devices || [it.device],
  };
}
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
function httpError(status, message) {
  throw Object.assign(new Error(message), { status });
}
