// Shared helpers for connectors: safe read-only SQLite, Apple/Chrome time, file walking, process runs.
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME = os.homedir();
export const LIB = path.join(HOME, "Library");

/** Apple Core Data / Cocoa time (seconds since 2001-01-01) → ms epoch. Handles ns values too. */
export function appleTime(v) {
  if (v == null) return null;
  let n = Number(v);
  if (!Number.isFinite(n) || n === 0) return null;
  if (n > 1e14) n = n / 1e9; // nanoseconds (Messages)
  return Math.round((n + 978307200) * 1000);
}
/** Chromium time (µs since 1601-01-01) → ms epoch. */
export function chromeTime(v) {
  if (!v) return null;
  return Math.round(Number(v) / 1000 - 11644473600000);
}
/** ms epoch → Apple seconds. */
export const toApple = (ms) => ms / 1000 - 978307200;
export const toAppleNs = (ms) => BigInt(Math.round(toApple(ms))) * 1000000000n;

export class PermissionError extends Error {
  constructor(msg = "Needs Full Disk Access") {
    super(msg);
    this.code = "EPERM_TCC";
  }
}

/** Is this path present? Distinguishes "not there" from "macOS won't let us look". */
export function probe(p) {
  try {
    fs.accessSync(p, fs.constants.R_OK);
    const st = fs.statSync(p);
    if (st.isFile()) {
      const fd = fs.openSync(p, "r");
      fs.closeSync(fd);
    } else fs.readdirSync(p);
    return "ok";
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return "missing";
    if (e.code === "EPERM" || e.code === "EACCES") return "denied";
    return "missing";
  }
}

/**
 * Open a SQLite file read-only. Browsers and some apps hold an exclusive lock, so fall back to
 * copying the db (+wal/shm) into a temp dir. Never writes to the original.
 */
export function openReadonly(file, { copy = false } = {}) {
  const st = probe(file);
  if (st === "missing") throw Object.assign(new Error(`Not found: ${file}`), { code: "ENOENT" });
  if (st === "denied") throw new PermissionError();
  if (!copy) {
    try {
      const db = new DatabaseSync(file, { readOnly: true });
      db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
      return db;
    } catch (e) {
      if (/authoriz|permission|not permitted/i.test(e.message)) throw new PermissionError();
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-"));
  const dst = path.join(dir, path.basename(file));
  try {
    fs.copyFileSync(file, dst);
    for (const ext of ["-wal", "-shm"]) if (fs.existsSync(file + ext)) fs.copyFileSync(file + ext, dst + ext);
  } catch (e) {
    if (e.code === "EPERM" || e.code === "EACCES") throw new PermissionError();
    throw e;
  }
  const db = new DatabaseSync(dst);
  const close = db.close.bind(db);
  db.close = () => {
    try {
      close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  return db;
}

/** Run a db callback and always close. */
export function withDb(file, fn, opts) {
  const db = openReadonly(file, opts);
  try {
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {}
  }
}

export function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name);
}
export function columns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

export function run(cmd, args, { timeout = 60_000, maxBuffer = 64 * 1024 * 1024, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer, env: { ...process.env, ...env }, cwd }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stdout, stderr }));
      resolve(stdout);
    });
  });
}

/** Find an executable even when launched from Finder with a bare PATH. */
export function which(name, extra = []) {
  const dirs = [
    ...(process.env.PATH || "").split(":"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(HOME, ".local/bin"),
    path.join(HOME, ".bun/bin"),
    path.join(HOME, ".npm-global/bin"),
    path.join(HOME, ".volta/bin"),
    ...globDirs(path.join(HOME, ".nvm/versions/node"), "bin"),
    ...extra,
  ];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}
function globDirs(root, sub) {
  try {
    return fs
      .readdirSync(root)
      .sort()
      .reverse()
      .map((d) => path.join(root, d, sub));
  } catch {
    return [];
  }
}

/** Walk a directory tree, yielding files that pass `filter`. Skips dot dirs and node_modules. */
export function* walk(dir, { filter = () => true, maxDepth = 8, maxFiles = 20000, skip = null } = {}, depth = 0, count = { n: 0 }) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (count.n >= maxFiles) return;
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (p === skip) continue;
    if (e.isDirectory()) {
      if (depth < maxDepth) yield* walk(p, { filter, maxDepth, maxFiles, skip }, depth + 1, count);
    } else if (e.isFile() && filter(p, e.name)) {
      count.n++;
      yield p;
    }
  }
}

export function dirSize(p, cap = 50000) {
  let total = 0,
    n = 0;
  const stack = [p];
  while (stack.length && n < cap) {
    const d = stack.pop();
    let st;
    try {
      st = fs.lstatSync(d);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      try {
        for (const e of fs.readdirSync(d)) stack.push(path.join(d, e));
      } catch {}
    } else {
      total += st.size;
      n++;
    }
  }
  return total;
}

export function fileSize(...files) {
  let t = 0;
  for (const f of files) {
    try {
      t += fs.statSync(f).size;
    } catch {}
  }
  return t;
}

export const DAY = 864e5;
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function dayLabel(ms) {
  return new Date(ms).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
export function timeLabel(ms) {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
export function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
export function fmtDuration(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600),
    m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Normalize phone/email handles so we can match Messages/WhatsApp to Contacts. */
export function normHandle(h) {
  if (!h) return "";
  h = String(h).trim().toLowerCase();
  if (h.includes("@")) return h.replace(/^mailto:/, "");
  const digits = h.replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}
