// Full Circle daemon: store + connectors + scheduler + REST + MCP + the UI, on 127.0.0.1 only.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openStore } from "./store.mjs";
import { createSyncHost } from "./synchost.mjs";
import { createPolicy } from "./policy.mjs";
import { createMcp } from "./mcp.mjs";
import { createPublic } from "./public.mjs";
import { createApi } from "./api.mjs";
import { CONNECTORS } from "./registry.mjs";
import { createPeers } from "./peers.mjs";
import { createGraph } from "./graph.mjs";
import { migrateSecrets } from "./secrets.mjs";
import { migrateFolders } from "./folders.mjs";
import { LOG_DIR, checkRequest, hardenFiles, loadUiToken, readBody, redact, safeLogger, staticFile } from "./security.mjs";

// Everything we create from here on (db, wal, ledgers, temp copies) is private to this user.
// No module above writes a file at import time.
process.umask(0o077);

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.OC_PORT || 47615);
const PUBLIC_PORT = Number(process.env.OC_PUBLIC_PORT || 47617); // only open while the web connector is on
const DATA = process.env.OC_DATA_DIR || path.join(os.homedir(), "Library/Application Support/One Context");
const WEB = path.resolve(process.env.OC_WEB_DIR || path.resolve(here, "../../app/dist"));
const TOOL = process.env.OC_TOOL || [path.resolve(here, "../../octool"), path.resolve(here, "../../native/macos/build/octool")].find((p) => fs.existsSync(p));
const DEV = process.env.OC_DEV === "1";
const MAX_BODY = 1 << 20; // 1 MB: the UI and MCP clients send small JSON

const log = safeLogger();
console.error = (...a) => process.stderr.write(a.map(redact).join(" ") + "\n");
console.warn = console.error;

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const store = openStore(DATA);
hardenFiles(DATA, [LOG_DIR, path.join(LOG_DIR, "daemon.log")]);
migrateSecrets(store, { dataDir: DATA, log: (...a) => log("[secrets]", ...a) });
migrateFolders(store, "files");
const uiToken = loadUiToken(DATA);
const sync = createSyncHost(store, { dir: DATA, tool: TOOL, log });
const policy = createPolicy(store);
const graph = createGraph(store, { dataDir: DATA, log: (...a) => log(...a) });
const mcp = createMcp(store, policy, { graph });
const peers = createPeers(store, { dir: DATA, log: safeLogger(undefined, "[peers]") });
const remote = createPublic({ store, policy, mcp, port: PUBLIC_PORT, log, web: WEB });
const api = createApi({ store, sync, policy, peers, graph, remote, port: PORT, dataDir: DATA, uiToken, dev: DEV });

// First run: every source starts on (all indexing is local), every AI starts with nothing shared.
if (!store.getSetting("initialized", false)) {
  for (const c of CONNECTORS) store.source(c.id);
  store.setSetting("initialized", true);
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".ico": "image/x-icon" };
const SECURITY_HEADERS = { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin" };

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  // DNS rebinding, CSRF and browser access to /mcp are all refused here, before any body is read.
  const refused = checkRequest(req, { port: PORT, dev: DEV });
  if (refused) {
    res.writeHead(refused.status, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: refused.error }));
  }
  let url;
  try {
    url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  let body = "";
  if (["POST", "PUT", "DELETE", "PATCH"].includes(req.method)) {
    body = await readBody(req, MAX_BODY);
    if (body === null) {
      res.writeHead(413, { "content-type": "application/json", connection: "close" });
      return res.end('{"error":"request too large"}');
    }
  }
  try {
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) return await mcp.handle(req, res, url.pathname.split("/")[2], body);
    if (url.pathname.startsWith("/api/")) {
      if (await api.handle(req, res, url, body)) return;
      res.writeHead(404, { "content-type": "application/json" });
      return res.end('{"error":"not found"}');
    }
    return serveStatic(url.pathname, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"internal error"}');
  }
});

function serveStatic(p, res) {
  let file = staticFile(WEB, p);
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB, "index.html");
  if (!fs.existsSync(file)) {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("Full Circle daemon is running. UI not built.");
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": file.endsWith("index.html") ? "no-store" : "max-age=3600" });
  fs.createReadStream(file).pipe(res);
}

server.listen(PORT, "127.0.0.1", () => {
  log(`Full Circle on http://127.0.0.1:${PORT} · ${CONNECTORS.length} connectors${DEV ? " · dev mode (Vite origin allowed, UI token off)" : ""}`);
  remote.apply();
  if (process.env.OC_NO_SYNC === "1") return; // tests: serve only, never read this Mac's apps
  sync.start();
  peers.start();
  // The knowledge graph reads new items in the background: shortly after start, then every 30 minutes.
  const index = () => graph.run().catch((e) => log("[graph]", e.message));
  setTimeout(index, 90_000).unref();
  setInterval(index, 30 * 60_000).unref();
});
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is busy: is Full Circle already running?` : e);
  process.exit(1);
});

// Going down takes our helpers (octool, claude, codex) along. Inside the app we lead our own process
// group, so one signal reaches them all, and the SIGKILL after it ends a sync that won't stop.
let leaving = false;
function leave() {
  if (leaving) return;
  leaving = true;
  try {
    process.kill(-process.pid, "SIGTERM");
  } catch {
    process.exit(0); // not a group leader (started from a shell)
  }
  setTimeout(() => process.kill(-process.pid, "SIGKILL"), 250);
}
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, leave);
// The Mac app holds the other end of stdin. It closes when the app goes, even on a force quit.
if (process.env.OC_PARENT_PIPE === "1") {
  delete process.env.OC_PARENT_PIPE;
  process.stdin.on("end", leave).on("error", leave).resume();
}
