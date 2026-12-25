// Peer-to-peer sync over the tailnet, no cloud. Each Mac serves its own items on its
// Tailscale IP (port 47616) to Macs it paired with, and pulls theirs every minute.
// Pairing: a 6-digit code shown on one Mac, typed on the other, swaps a shared token.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import zlib from "node:zlib";
import { emit } from "./events.mjs";
import { friendlyName, renameDevice } from "./device.mjs";
import { createLimiter, findByToken, safeEqual } from "./security.mjs";
import { peerKey, peerTokenFor, storePeerToken } from "./secrets.mjs";
import { deleteSecret } from "./keychain.mjs";

const VERSION = "0.2.0";
const TAILNET_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;

/**
 * This Mac's tailnet IPv4. Read from the network interfaces first: the app-bundled CLI can fail
 * when launched from a background process and print an error instead of an address.
 */
async function tailnetIp() {
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && TAILNET_V4.test(a.address)) return a.address;
  const out = (await tsCli(["ip", "-4"]))?.split("\n")[0]?.trim();
  return out && TAILNET_V4.test(out) ? out : null;
}

const TS_CLI = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "tailscale"];
const CODE_TTL = 5 * 60_000;
const CODE_TRIES = 5;
const PAGE = 500;
const PULL_EVERY = 60_000;
const ONLINE_MS = 150_000;
const DISCOVER_TTL = 30_000;

/** 100.64.0.0/10 (Tailscale CGNAT range) or the Tailscale ULA fd7a:115c:a1e0::/48. */
export function isTailnet(addr) {
  const a = String(addr || "").replace(/^::ffff:/i, "").toLowerCase();
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) return +m[1] === 100 && +m[2] >= 64 && +m[2] <= 127;
  return a.startsWith("fd7a:115c:a1e0:");
}

const yieldNow = () => new Promise((r) => setImmediate(r));

function tsCli(args, timeout = 4000) {
  return new Promise((resolve) => {
    const tryAt = (i) => {
      if (i >= TS_CLI.length) return resolve(null);
      if (TS_CLI[i].startsWith("/") && !fs.existsSync(TS_CLI[i])) return tryAt(i + 1);
      execFile(TS_CLI[i], args, { encoding: "utf8", timeout, maxBuffer: 8 << 20 }, (err, out) => (err ? tryAt(i + 1) : resolve(out.trim())));
    };
    tryAt(0);
  });
}

/**
 * opts: { dir, log, port (sync port), host (bind address, tests only; default the Tailscale IPv4),
 *   allowAnyRemote (tests only), settleMs, pullEvery, tailscale (tests: fake {ip, status}) }
 */
export function createPeers(store, opts = {}) {
  const log = opts.log || (() => {});
  const port = Number(opts.port ?? process.env.OC_SYNC_PORT ?? 47616);
  const fixedHost = opts.host ?? process.env.OC_SYNC_HOST ?? null;
  const allowAnyRemote = opts.allowAnyRemote === true;
  // Only serve rows written a little while ago, so a slow transaction that stamped an earlier
  // updated_at can never commit behind a cursor a peer already moved past.
  const settleMs = opts.settleMs ?? 60_000;
  const pullEvery = opts.pullEvery ?? PULL_EVERY;
  const ts = opts.tailscale || { ip: tailnetIp, status: () => tsCli(["status", "--json"], 6000) };

  let server = null, boundIp = null, code = null, discovered = { at: 0, list: [] }, discovering = null;
  const timers = [];
  const pulling = new Map();
  // Per remote IP: wrong tokens and pairing attempts. Codes also burn after CODE_TRIES and expire.
  const authFails = createLimiter({ max: opts.authFailLimit ?? 20, windowMs: 10 * 60_000 });
  const pairTries = createLimiter({ max: opts.pairLimit ?? 10, windowMs: 10 * 60_000 });

  const self = () => {
    const d = store.device;
    return { id: d.id, name: d.name, icon: d.icon, model: d.model || null };
  };
  const peerRow = (id) => store.prep("SELECT * FROM devices WHERE id = ? AND self = 0").get(id);
  const peerRows = () => store.prep("SELECT * FROM devices WHERE self = 0 AND token IS NOT NULL ORDER BY paired_at").all();
  const myUrl = () => (boundIp ? `http://${boundIp}:${server?.address()?.port || port}` : null);
  const changed = () => emit("devices");

  /* -------------------------------------------------------------- listener */
  async function ensureListener() {
    const ip = fixedHost || (await ts.ip().catch(() => null));
    if (ip === boundIp && server) return;
    if (server) {
      await new Promise((r) => server.close(() => r()));
      server.closeAllConnections?.();
      log("listener closed", boundIp);
      server = null;
      boundIp = null;
    }
    if (!ip) return changed();
    const s = http.createServer((req, res) => handle(req, res).catch((e) => send(req, res, 500, { error: e.message })));
    await new Promise((resolve) => {
      s.once("error", (e) => {
        log(e.code === "EADDRINUSE" ? `sync port ${port} is busy` : e.message);
        resolve();
      });
      s.listen(port, ip, () => {
        server = s;
        boundIp = ip;
        log(`sync listening on ${ip}:${s.address().port}`);
        resolve();
      });
    });
    changed();
  }

  function send(req, res, status, obj) {
    const buf = Buffer.from(JSON.stringify(obj));
    const head = { "content-type": "application/json", "cache-control": "no-store" };
    if (buf.length > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
      return zlib.gzip(buf, (err, z) => {
        if (err) return res.writeHead(500).end();
        res.writeHead(status, { ...head, "content-encoding": "gzip", "content-length": z.length }).end(z);
      });
    }
    res.writeHead(status, { ...head, "content-length": buf.length }).end(buf);
  }

  function readJson(req, max = 64 << 10) {
    return new Promise((resolve, reject) => {
      let b = "";
      req.on("data", (c) => {
        b += c;
        if (b.length > max) reject(Object.assign(new Error("too large"), { status: 413 })), req.destroy();
      });
      req.on("end", () => {
        try {
          resolve(b ? JSON.parse(b) : {});
        } catch {
          reject(Object.assign(new Error("bad json"), { status: 400 }));
        }
      });
    });
  }

  /** SQLite holds only the SHA-256 of each shared token; compare against every row in constant time. */
  function authPeer(req) {
    const tok = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!tok) return null;
    return findByToken(peerRows(), tok);
  }

  async function handle(req, res) {
    if (!allowAnyRemote && !isTailnet(req.socket.remoteAddress)) return send(req, res, 403, { error: "forbidden" });
    const host = (req.headers.host || "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    if (host !== boundIp) return send(req, res, 403, { error: "forbidden" });
    const url = new URL(req.url, "http://x");
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /sync/hello") return send(req, res, 200, { app: "one-context", version: VERSION, device: self() });

    const ip = String(req.socket.remoteAddress || "");
    if (route === "POST /sync/pair") {
      if (!pairTries.hit(ip)) return send(req, res, 429, { error: "Too many pairing attempts. Wait a few minutes." });
      const body = await readJson(req);
      const d = body.device || {};
      if (!code || Date.now() > code.expiresAt) return send(req, res, 403, { error: "No pairing code is showing on this Mac. Make a new one." });
      if (!safeEqual(String(body.code || ""), code.code)) {
        if (++code.tries >= CODE_TRIES) code = null;
        changed();
        return send(req, res, 403, { error: code ? "That code is wrong." : "Too many wrong tries. Make a new code." });
      }
      if (!/^dev_[0-9a-f]{6,32}$/.test(d.id || "") || d.id === store.deviceId) return send(req, res, 400, { error: "Bad device" });
      const peerUrl = cleanUrl(d.url);
      // The URL we will call every minute must be a tailnet address, not something on our LAN.
      if (!peerUrl || (!allowAnyRemote && !isTailnet(new URL(peerUrl).hostname))) return send(req, res, 400, { error: "Bad sync URL" });
      code = null;
      const token = crypto.randomBytes(32).toString("base64url");
      savePeer({ ...d, url: peerUrl }, token);
      log("paired with", d.name || d.id);
      changed();
      // The other Mac stores the token once this response lands; pull it a moment later.
      setTimeout(() => pull(d.id).catch(() => {}), opts.pairPullDelay ?? 2000).unref?.();
      return send(req, res, 200, { token, device: self() });
    }

    const peer = authPeer(req);
    if (!peer) {
      if (!authFails.hit(ip)) return send(req, res, 429, { error: "Too many wrong tokens. Wait a few minutes." });
      return send(req, res, 401, { error: "unauthorized" });
    }
    store.prep("UPDATE devices SET last_seen = ? WHERE id = ?").run(Date.now(), peer.id);

    if (route === "GET /sync/items") return send(req, res, 200, serveItems(url.searchParams));
    if (route === "GET /sync/ids") {
      // Every live item key, so the other Mac can drop copies of things deleted here.
      const rows = store.prep("SELECT source, ext_id FROM items WHERE device = ? AND source IN (SELECT id FROM sources WHERE enabled = 1)").all(store.deviceId);
      const ids = {};
      for (const r of rows) (ids[r.source] ||= []).push(r.ext_id);
      return send(req, res, 200, { ids });
    }
    if (route === "GET /sync/stats") {
      const rows = store.prep("SELECT source, COUNT(*) n FROM items WHERE device = ? GROUP BY source").all(store.deviceId);
      return send(req, res, 200, { device: self(), counts: Object.fromEntries(rows.map((r) => [r.source, r.n])) });
    }
    if (route === "POST /sync/unpair") {
      store.prep("DELETE FROM devices WHERE id = ? AND self = 0").run(peer.id);
      deleteSecret(peerKey(peer.id));
      log("unpaired by", peer.name);
      changed();
      return send(req, res, 200, { ok: true });
    }
    return send(req, res, 404, { error: "not found" });
  }

  /** One page of this Mac's own items from enabled sources, oldest change first. */
  function serveItems(q) {
    const [ua, ui] = String(q.get("after") || "0:0").split(":").map(Number);
    const limit = Math.max(1, Math.min(1000, Number(q.get("limit")) || PAGE));
    const rows = store
      .prep(`SELECT id, source, ext_id, kind, title, body, ts, people, meta, updated_at FROM items
        WHERE device = ? AND (updated_at > ? OR (updated_at = ? AND id > ?)) AND updated_at <= ?
          AND source IN (SELECT id FROM sources WHERE enabled = 1)
        ORDER BY updated_at, id LIMIT ?`)
      .all(store.deviceId, ua || 0, ua || 0, ui || 0, Date.now() - settleMs, limit);
    const items = rows.map((r) => ({ ...r, meta: safeJson(r.meta) }));
    const last = rows.at(-1);
    const sources = store.prep("SELECT id FROM sources WHERE enabled = 1").all().map((r) => r.id);
    return { device: self(), items, next: last ? `${last.updated_at}:${last.id}` : q.get("after") || "0:0", more: rows.length === limit, sources };
  }

  /** The shared token goes to the Keychain (peer:<id>); SQLite keeps only its hash. */
  function savePeer(d, token) {
    const now = Date.now();
    const hashed = storePeerToken(store, d.id, token);
    store
      .prep(`INSERT INTO devices(id, name, icon, model, self, url, token, paired_at, last_seen) VALUES(?, ?, ?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, model = excluded.model, url = excluded.url,
          token = excluded.token, paired_at = excluded.paired_at, last_seen = excluded.last_seen, last_error = NULL`)
      .run(d.id, clip(d.name || "Mac", 40), clip(d.icon || "mac", 20), d.model ? clip(d.model, 60) : null, d.url, hashed, now, now);
  }

  /* ------------------------------------------------------------------ pull */
  async function call(url, path, { token, method = "GET", body, timeout = 30_000 } = {}) {
    const r = await fetch(url + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), "accept-encoding": "gzip" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(out.error || `HTTP ${r.status}`), { status: r.status });
    return out;
  }

  /** Pull everything new from one peer. Pages of 500, yielding between pages. */
  function pull(id) {
    if (pulling.has(id)) return pulling.get(id);
    const p = doPull(id).finally(() => pulling.delete(id));
    pulling.set(id, p);
    return p;
  }

  async function doPull(id) {
    const peer = peerRow(id);
    if (!peer?.token) throw Object.assign(new Error("Not paired"), { status: 404 });
    const token = peerTokenFor(peer);
    if (!token) {
      store.prep("UPDATE devices SET last_error = ? WHERE id = ?").run("This Mac's sync key is missing from the Keychain. Pair again.", id);
      throw Object.assign(new Error("Sync key missing. Pair again."), { status: 409 });
    }
    const before = { name: peer.name, icon: peer.icon, err: peer.last_error };
    let cursor = peer.cursor || "0:0", got = 0, sources = null;
    try {
      const hello = await call(peer.url, "/sync/hello", { timeout: 5000 });
      if (hello.device?.id !== id) throw new Error("A different Mac answers at this address now");
      const h = hello.device;
      store.prep("UPDATE devices SET name = ?, icon = ?, model = ?, last_seen = ? WHERE id = ?").run(clip(h.name || peer.name, 40), clip(h.icon || peer.icon, 20), h.model || peer.model, Date.now(), id);
      for (let more = true; more; ) {
        const page = await call(peer.url, `/sync/items?after=${encodeURIComponent(cursor)}&limit=${PAGE}`, { token, timeout: 60_000 });
        if (!peerRow(id)?.token) return 0; // unpaired mid-pull
        const bySource = new Map();
        for (const it of page.items || []) {
          if (!it?.source) continue;
          if (!bySource.has(it.source)) bySource.set(it.source, []);
          bySource.get(it.source).push(it);
        }
        // Upserts are idempotent by (device, source, ext_id), so a crash between these two is harmless.
        for (const [src, items] of bySource) store.upsertItems(src, items, id);
        got += (page.items || []).length;
        store.prep("UPDATE devices SET cursor = ?, pulled = pulled + ?, last_seen = ? WHERE id = ?").run(page.next || cursor, (page.items || []).length, Date.now(), id);
        cursor = page.next || cursor;
        sources = page.sources || null;
        more = !!page.more && (page.items || []).length > 0;
        await yieldNow();
      }
      // A source turned off on the peer: drop the copies we hold of it.
      if (Array.isArray(sources)) {
        const keep = new Set(sources);
        for (const { source } of store.prep("SELECT DISTINCT source FROM items WHERE device = ?").all(id))
          if (!keep.has(source)) store.prep("DELETE FROM items WHERE device = ? AND source = ?").run(id, source);
      }
      // Every 30 min, reconcile deletes: items gone on the peer go here too. Only items older
      // than the settle window are dropped, so nothing in flight is touched.
      if (Date.now() - (reconciled.get(id) || 0) > RECONCILE_MS) {
        const { ids } = await call(peer.url, "/sync/ids", { token, timeout: 60_000 });
        if (ids && typeof ids === "object") {
          const del = store.prep("DELETE FROM items WHERE id = ?");
          let dropped = 0;
          store.tx(() => {
            for (const r of store.prep("SELECT id, source, ext_id FROM items WHERE device = ? AND updated_at < ?").all(id, Date.now() - 10 * 60_000)) {
              const live = ids[r.source];
              if (!live) continue; // source handled by the enabled-sources rule above
              if (!(liveSets[r.source] ||= new Set(live)).has(r.ext_id)) (del.run(r.id), dropped++);
            }
          });
          for (const k of Object.keys(liveSets)) delete liveSets[k];
          reconciled.set(id, Date.now());
          if (dropped) {
            log(`dropped ${dropped} items deleted on ${peer.name}`);
            changed();
          }
        }
      }
      store.prep("UPDATE devices SET last_pull_at = ?, last_error = NULL WHERE id = ?").run(Date.now(), id);
    } catch (e) {
      const msg = e.status === 401 ? "The other Mac no longer knows this one. Pair again." : e.name === "TimeoutError" ? "Not reachable" : e.message;
      store.prep("UPDATE devices SET last_error = ? WHERE id = ?").run(clip(msg, 200), id);
      log(`pull ${peer.name} failed: ${msg}`);
      const now = peerRow(id);
      if (now && (now.name !== before.name || now.last_error !== before.err)) changed();
      throw Object.assign(new Error(msg), { status: 502 });
    }
    const now = peerRow(id);
    if (got || now?.name !== before.name || now?.icon !== before.icon || before.err) changed();
    if (got) log(`pulled ${got} from ${now?.name}`);
    return got;
  }

  const reconciled = new Map();
  const liveSets = {};
  const RECONCILE_MS = opts.reconcileMs ?? 30 * 60_000;

  async function pullAll() {
    for (const p of peerRows()) await pull(p.id).catch(() => {});
  }

  /* ------------------------------------------------------------- discovery */
  async function discover(force = false) {
    if (!force && Date.now() - discovered.at < DISCOVER_TTL) return discovered.list;
    if (discovering) return discovering;
    discovering = (async () => {
      const raw = await ts.status().catch(() => null);
      let st = null;
      try {
        st = raw ? JSON.parse(raw) : null;
      } catch {}
      const paired = new Map(peerRows().map((p) => [p.id, p]));
      const macs = Object.values(st?.Peer || {}).filter((p) => p.OS === "macOS" && (p.TailscaleIPs || []).some((ip) => ip.includes(".")));
      const list = await Promise.all(
        macs.map(async (p) => {
          const ip = p.TailscaleIPs.find((x) => x.includes("."));
          const out = { name: friendlyName(p.HostName || p.DNSName?.split(".")[0] || ip), ip, os: p.OS, online: !!p.Online, oneContext: false, deviceId: null, paired: false };
          if (!p.Online) return out;
          try {
            const h = await call(`http://${ip}:${port}`, "/sync/hello", { timeout: 1500 });
            if (h.app === "one-context" && h.device?.id) {
              Object.assign(out, { oneContext: true, deviceId: h.device.id, name: h.device.name || out.name, paired: paired.has(h.device.id) });
              // Same Mac, new tailnet IP: follow it.
              const row = paired.get(h.device.id);
              if (row && row.url !== `http://${ip}:${port}` && new URL(row.url).port === String(port))
                store.prep("UPDATE devices SET url = ? WHERE id = ?").run(`http://${ip}:${port}`, row.id);
            }
          } catch {}
          return out;
        }),
      );
      list.sort((a, b) => b.oneContext - a.oneContext || b.online - a.online || a.name.localeCompare(b.name));
      discovered = { at: Date.now(), list };
      return list;
    })().finally(() => (discovering = null));
    return discovering;
  }

  /* ----------------------------------------------------------- public API */
  function counts() {
    const by = {};
    for (const r of store.deviceCounts()) (by[r.device] ||= {})[r.source] = r.n;
    return by;
  }

  async function status({ discover: doDiscover = true } = {}) {
    const c = counts();
    const now = Date.now();
    return {
      self: self(),
      listening: boundIp ? { ip: boundIp, port: server?.address()?.port || port } : null,
      tailscale: !!boundIp,
      peers: peerRows().map((p) => ({
        id: p.id,
        name: p.name,
        icon: p.icon,
        model: p.model,
        url: p.url,
        pairedAt: p.paired_at,
        lastSeen: p.last_seen,
        lastPullAt: p.last_pull_at,
        lastError: p.last_error,
        online: !!p.last_seen && now - p.last_seen < ONLINE_MS && !p.last_error,
        pulled: p.pulled,
        counts: c[p.id] || {},
      })),
      selfCounts: c[store.deviceId] || {},
      discovered: doDiscover ? await discover() : discovered.list,
    };
  }

  function newCode() {
    code = { code: String(crypto.randomInt(0, 1e6)).padStart(6, "0"), expiresAt: Date.now() + CODE_TTL, tries: 0 };
    changed();
    return { code: code.code, expiresAt: code.expiresAt };
  }

  /** Typed on this Mac: pair with the Mac at ip/url that shows `code`. */
  async function pairWith({ ip, url, code: typed }) {
    const target = cleanUrl(url || (ip ? `http://${ip}:${port}` : ""));
    if (!target) throw Object.assign(new Error("Give the other Mac's address"), { status: 400 });
    if (!/^\d{6}$/.test(String(typed || "").trim())) throw Object.assign(new Error("The code is 6 digits"), { status: 400 });
    if (!myUrl()) throw Object.assign(new Error("Turn on Tailscale on this Mac first"), { status: 409 });
    const hello = await call(target, "/sync/hello", { timeout: 5000 }).catch(() => null);
    if (hello?.app !== "one-context") throw Object.assign(new Error("Full Circle isn't answering on that Mac"), { status: 502 });
    if (hello.device?.id === store.deviceId) throw Object.assign(new Error("That's this Mac"), { status: 400 });
    let out;
    try {
      out = await call(target, "/sync/pair", { method: "POST", body: { code: String(typed).trim(), device: { ...self(), url: myUrl() } }, timeout: 10_000 });
    } catch (e) {
      throw Object.assign(new Error(e.message), { status: e.status === 403 ? 403 : 502 });
    }
    if (!out.token || out.device?.id !== hello.device.id) throw Object.assign(new Error("Pairing failed"), { status: 502 });
    savePeer({ ...out.device, url: target }, out.token);
    log("paired with", out.device.name);
    changed();
    pull(out.device.id).catch(() => {});
    return { device: out.device };
  }

  async function unpair(id, { purge = false } = {}) {
    const p = peerRow(id);
    if (!p) throw Object.assign(new Error("No such Mac"), { status: 404 });
    const token = peerTokenFor(p);
    if (token && p.url) call(p.url, "/sync/unpair", { method: "POST", token, timeout: 3000 }).catch(() => {});
    store.prep("DELETE FROM devices WHERE id = ? AND self = 0").run(id);
    deleteSecret(peerKey(id));
    if (purge) store.prep("DELETE FROM items WHERE device = ?").run(id);
    log("unpaired", p.name, purge ? "(items removed)" : "");
    changed();
    return { ok: true };
  }

  function rename(name) {
    const n = String(name || "").trim();
    if (!n) throw Object.assign(new Error("Give this Mac a name"), { status: 400 });
    const d = renameDevice(opts.dir || store.dir, n);
    store.prep("UPDATE devices SET name = ? WHERE id = ?").run(d.name, store.deviceId);
    changed();
    return self();
  }

  function start() {
    ensureListener().catch((e) => log(e.message));
    timers.push(setInterval(() => ensureListener().catch((e) => log(e.message)), 60_000));
    setTimeout(() => pullAll(), 5000).unref?.();
    timers.push(setInterval(() => pullAll(), pullEvery));
  }

  async function stop() {
    timers.forEach(clearInterval);
    if (server) await new Promise((r) => (server.closeAllConnections?.(), server.close(() => r())));
    server = null;
    boundIp = null;
  }

  return { start, stop, ensureListener, status, newCode, pairWith, pull, pullAll, unpair, rename, discover, url: myUrl };
}

function cleanUrl(u) {
  try {
    const x = new URL(String(u || ""));
    if (x.protocol !== "http:" || !x.hostname || x.username || x.password) return null;
    return `http://${x.host}`;
  } catch {
    return null;
  }
}
const clip = (s, n) => String(s).slice(0, n);
const safeJson = (s) => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
};
