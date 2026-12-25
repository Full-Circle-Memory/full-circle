// Small security helpers shared by the HTTP server, MCP, and peer sync.
// Token hashing, constant-time compare, an in-memory rate limiter, log redaction,
// the Host/Origin guard for the loopback server, the UI session token and file modes.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* ---------------------------------------------------------------- tokens */

export const HASH_PREFIX = "sha256:";
export const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
/** What we store instead of a bearer token. */
export const hashToken = (t) => HASH_PREFIX + sha256(t);
export const isHashed = (v) => typeof v === "string" && v.startsWith(HASH_PREFIX);

/** Constant-time string compare. Both sides are hashed first, so length never leaks. */
export function safeEqual(a, b) {
  const x = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const y = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(x, y) && a != null && b != null;
}

/**
 * Does `presented` (a raw token) match `stored` (a hash, or a legacy plaintext token)?
 * Constant time in the token value either way.
 */
export function tokenMatches(presented, stored) {
  if (!presented || !stored) return false;
  const want = isHashed(stored) ? stored : hashToken(stored);
  return safeEqual(hashToken(presented), want);
}

/** First row whose `col` matches the presented token. Walks every row so timing does not depend on position. */
export function findByToken(rows, presented, col = "token") {
  let hit = null;
  for (const r of rows) if (tokenMatches(presented, r[col]) && !hit) hit = r;
  return hit;
}

/* ----------------------------------------------------------- rate limits */

/**
 * Fixed-window counter per key. hit(key) counts one event and says whether the key is still under
 * the limit. over(key) only checks. Memory is bounded: stale keys are dropped as we go.
 */
export function createLimiter({ max, windowMs, maxKeys = 5000 }) {
  const m = new Map();
  const live = (key, now) => {
    const e = m.get(key);
    if (e && now - e.start < windowMs) return e;
    return null;
  };
  return {
    hit(key, now = Date.now()) {
      let e = live(key, now);
      if (!e) {
        if (m.size >= maxKeys) for (const [k, v] of m) if (now - v.start >= windowMs || m.size >= maxKeys) m.delete(k);
        e = { start: now, n: 0 };
        m.set(key, e);
      }
      e.n++;
      return e.n <= max;
    },
    over(key, now = Date.now()) {
      const e = live(key, now);
      return !!e && e.n >= max;
    },
    reset(key) {
      m.delete(key);
    },
    size: () => m.size,
  };
}

/* ------------------------------------------------------------- redaction */

const REDACTIONS = [
  [/\/mcp\/[A-Za-z0-9_\-]+/g, "/mcp/[token]"],
  [/\boc_[A-Za-z0-9_\-]{8,}/g, "oc_[token]"],
  [/\b(bearer)\s+[A-Za-z0-9._~+\/=\-]+/gi, "$1 [token]"],
  [/\bsk-[A-Za-z0-9_\-]{8,}/g, "sk-[key]"],
  [/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\b[A-Za-z0-9_\-]{40,}\b/g, "[secret]"],
];

/** Strip tokens, keys and email addresses from a log line. */
export function redact(s) {
  let out = typeof s === "string" ? s : s instanceof Error ? s.stack || s.message : safeString(s);
  for (const [re, to] of REDACTIONS) out = out.replace(re, to);
  return out;
}
function safeString(v) {
  try {
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  } catch {
    return String(v);
  }
}
/** A console logger that redacts every argument. */
export const safeLogger =
  (write = (line) => process.stdout.write(line + "\n"), ...prefix) =>
  (...a) =>
    write([new Date().toISOString().slice(11, 19), ...prefix, ...a].map(redact).join(" "));

/* -------------------------------------------------- loopback request guard */

/**
 * Decide whether a request to the loopback server may proceed. Returns null when it may, or
 * { status, error } when it must be refused.
 *  - Host must be 127.0.0.1:<port> or localhost:<port> (DNS rebinding).
 *  - /mcp: no browser may call it, so any Origin or cross-site fetch metadata is refused.
 *  - /api: a present Origin must be our own; cross-site fetch metadata is refused (CSRF, no-cors reads).
 * dev (OC_DEV=1) also allows the Vite dev server on :5173.
 */
export function checkRequest(req, { port, dev = false }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (dev) for (const h of ["localhost:5173", "127.0.0.1:5173"]) hosts.add(h);
  const host = String(req.headers.host || "").toLowerCase();
  if (!hosts.has(host)) return { status: 403, error: "forbidden host" };
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  const origin = req.headers.origin;
  const site = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  const p = String(req.url || "/").split("?")[0];
  if (p === "/mcp" || p.startsWith("/mcp/")) {
    if (origin !== undefined) return { status: 403, error: "browsers may not call the MCP endpoint" };
    if (site && site !== "none") return { status: 403, error: "browsers may not call the MCP endpoint" };
    return null;
  }
  if (p.startsWith("/api/")) {
    if (origin !== undefined && !origins.has(String(origin).toLowerCase())) return { status: 403, error: "cross-origin request refused" };
    // Browsers send this on every fetch, no-cors GETs and <img> loads included.
    if (site === "cross-site" || site === "same-site") return { status: 403, error: "cross-site request refused" };
  }
  return null;
}

/** The body as a string, or null when it is larger than `max` bytes. */
export function readBody(req, max) {
  return new Promise((resolve) => {
    const chunks = [];
    let n = 0, done = false;
    req.on("data", (c) => {
      if (done) return;
      n += c.length;
      if (n > max) {
        done = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => !done && resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => !done && resolve(null));
  });
}

/* --------------------------------------------------------- UI session token */

/**
 * The secret the native app hands its web view as a cookie. It keeps other local users and
 * sandboxed apps (which can reach 127.0.0.1 but cannot read our 0700 data folder) off the REST API.
 */
export function loadUiToken(dir) {
  const f = path.join(dir, "ui.token");
  try {
    const t = fs.readFileSync(f, "utf8").trim();
    if (t.length >= 32) {
      fs.chmodSync(f, 0o600);
      return t;
    }
  } catch {}
  const t = crypto.randomBytes(32).toString("base64url");
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

/** The UI token from the cookie, Authorization: Bearer, or X-OC-Token header. */
export function presentedUiToken(req) {
  const h = req.headers || {};
  const bearer = String(h.authorization || "").match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) return bearer;
  if (h["x-oc-token"]) return String(h["x-oc-token"]);
  const m = String(h.cookie || "").match(/(?:^|;\s*)oc_ui=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/* -------------------------------------------------------------- file modes */

/** Data folder 0700, every file in it 0600 (db, wal, shm, ledgers, keys). Also the daemon log. */
export function hardenFiles(dir, extra = []) {
  const fix = (p, mode) => {
    try {
      fs.chmodSync(p, mode);
    } catch {}
  };
  fix(dir, 0o700);
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {}
  for (const e of ents) fix(path.join(dir, e.name), e.isDirectory() ? 0o700 : 0o600);
  for (const p of extra) {
    if (!fs.existsSync(p)) continue;
    fix(p, fs.statSync(p).isDirectory() ? 0o700 : 0o600);
  }
}

export const LOG_DIR = path.join(os.homedir(), "Library/Logs/One Context");

/** Map a URL path to a file inside `web`, or null if it would escape it. */
export function staticFile(web, p) {
  let rel;
  try {
    rel = decodeURIComponent(p);
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  const file = path.resolve(web, "." + path.posix.normalize("/" + rel));
  const inside = path.relative(web, file);
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) return inside === "" ? path.join(web, "index.html") : null;
  return file;
}
