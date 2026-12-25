// Shared bits for coding-agent sources. One item per session, kind "coding-session", with the
// same meta shape for every agent so the Coding view and MCP can treat them alike.
import fs from "node:fs";
import path from "node:path";
import { HOME } from "../util.mjs";
import { clip, upsertChunked } from "./_common.mjs";

export const KIND = "coding-session";
const HEAD_CAP = 6000;
const TAIL_CAP = 14000;
const FILES_CAP = 40;
const IDLE_GAP = 15 * 60_000; // longer pauses do not count as active time

/** Home dir for agent data. OC_HOME lets tests point connectors at a fixture tree. */
export const home = () => process.env.OC_HOME || HOME;
export const under = (...p) => path.join(home(), ...p);

/** Prompts that are harness wrappers, not something the user typed. */
export const WRAPPER =
  /^\s*(<command-name>|<command-message>|<local-command|<system-reminder>|<environment_context>|<user_instructions>|<permissions|<user_shell_command>|<turn_aborted>|Caveat: The messages below|\[Request interrupted|# AGENTS\.md|<INSTRUCTIONS>|<recommended_plugins>|<in-app-browser-context|<subagent_notification>)/;

/** Drop injected context blocks, keep what the person wrote. */
export function cleanText(t) {
  let s = String(t || "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, "")
    .replace(/<environment_details>[\s\S]*?<\/environment_details>/g, "")
    .trim();
  // Leading tag blocks are ambient context the harness adds in front of the prompt.
  for (let m; (m = s.match(/^<([\w-]+)[^>]*>[\s\S]*?<\/\1>\s*/)); ) s = s.slice(m[0].length).trim();
  return s;
}

export const projectTail = (p) => (p ? p.split("/").filter(Boolean).slice(-2).join("/") || null : null);
/** Fallback when no cwd is recorded: the dir name is the path with "/" and "." turned into "-". */
export const decodeDir = (d) => d.replace(/^-/, "/").replace(/-/g, "/");

/* ------------------------------------------------------------- aggregate */

/** A session being built. Plain JSON so it can sit in the store cache between syncs. */
export function newAgg() {
  return {
    title: "", head: [], headLen: 0, tail: [], tailLen: 0, cut: false,
    model: null, cwd: null, branch: null, sessionId: null,
    first: 0, last: 0, active: 0, turns: 0, messages: 0,
    tools: {}, files: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    automated: false, x: {},
  };
}

export function addPart(a, who, text) {
  const line = `${who}: ${text}`;
  if (!a.tail.length && a.headLen + line.length <= HEAD_CAP) {
    a.head.push(line);
    a.headLen += line.length;
    return;
  }
  a.tail.push(line);
  a.tailLen += line.length;
  while (a.tail.length > 1 && a.tailLen > TAIL_CAP) {
    a.tailLen -= a.tail.shift().length;
    a.cut = true;
  }
}

/** A prompt the person typed. Returns false when it was a wrapper. */
export function addPrompt(a, raw, ts) {
  const text = cleanText(raw);
  if (!text || WRAPPER.test(text)) return false;
  if (!a.title) a.title = text;
  a.turns++;
  a.messages++;
  addPart(a, "You", text);
  stamp(a, ts);
  return true;
}

export function addReply(a, who, raw, ts) {
  const text = String(raw || "").trim();
  if (!text) return;
  a.messages++;
  addPart(a, who, text);
  stamp(a, ts);
}

export function stamp(a, ts) {
  if (!ts || !Number.isFinite(ts)) return;
  if (!a.first || ts < a.first) a.first = ts;
  if (a.last && ts > a.last && ts - a.last < IDLE_GAP) a.active += ts - a.last;
  if (ts > a.last) a.last = ts;
}

export const addTool = (a, name) => name && (a.tools[name] = (a.tools[name] || 0) + 1);
export function addFile(a, p) {
  if (!p || typeof p !== "string" || a.files.length >= FILES_CAP) return;
  p = p.trim();
  if (p && !a.files.includes(p)) a.files.push(p);
}
export function addTokens(a, t) {
  for (const k of ["input", "output", "cacheRead", "cacheWrite"]) a.tokens[k] += Number(t[k]) || 0;
}

export function body(a) {
  const tail = a.tail.join("\n\n");
  return a.head.join("\n\n") + (a.cut ? "\n\n[…]" : "") + (tail ? "\n\n" + tail : "");
}

/** Aggregate -> store row. */
export function toItem(a, { agent, agentName, ext_id, repo, fallbackTs }) {
  repo = a.cwd || repo || null;
  const tok = a.tokens;
  const hasTok = tok && (tok.input || tok.output || tok.cacheRead || tok.cacheWrite);
  const ended = a.last || fallbackTs || 0;
  return {
    ext_id,
    kind: KIND,
    title: clip(a.title.replace(/\s+/g, " ").trim(), 160),
    body: body(a),
    ts: ended,
    people: [],
    meta: {
      agent,
      agentName,
      repo,
      project: projectTail(repo),
      branch: a.branch || null,
      model: a.model || null,
      turns: a.turns,
      messages: a.messages,
      tools: a.tools,
      files: a.files,
      started: a.first || ended || null,
      ended: ended || null,
      minutes: Math.max(a.turns ? 1 : 0, Math.round(a.active / 60_000)),
      tokens: hasTok ? { ...tok } : null,
      sessionId: a.sessionId || null,
    },
  };
}

/* --------------------------------------------------------- incremental jsonl */

/** Iterate complete lines from byte `start`. Returns the offset just past the last newline. */
export function readLines(file, start, onLine) {
  const fd = fs.openSync(file, "r");
  const CHUNK = 4 << 20;
  let pos = start,
    carry = null,
    stop = false;
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (!n) break;
      let data = buf.subarray(0, n);
      if (carry) data = Buffer.concat([carry, data]);
      let from = 0;
      for (let i = data.indexOf(10, from); i !== -1; i = data.indexOf(10, from)) {
        if (i > from && onLine(data.toString("utf8", from, i)) === false) {
          stop = true;
          from = i + 1;
          break;
        }
        from = i + 1;
      }
      const consumed = pos - (carry ? carry.length : 0) + from;
      if (stop) return consumed;
      carry = from < data.length ? Buffer.from(data.subarray(from)) : null;
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return pos - (carry ? carry.length : 0);
}

/**
 * Sync append-only jsonl session files. Each file resumes from its stored byte offset and
 * merges into its cached aggregate, so a growing live session costs only its new bytes.
 * opts: { agent, agentName, files, parse(agg, obj), quick?(line) -> bool, extId(agg, file), repoFor?(file, agg), extra?(agg, file) }
 */
export async function syncJsonl(ctx, { agent, agentName, files, parse, quick, extId, repoFor, extra }) {
  const prev = ctx.cursor?.files || {};
  const next = {};
  const includeAuto = !!ctx.config?.includeAutomated;
  const del = ctx.store.prep("DELETE FROM items WHERE source = ? AND ext_id = ? AND device = ?");
  const self = ctx.store.deviceId;
  let bytes = 0,
    changed = 0,
    read = 0;
  const todo = [];
  for (const f of files) {
    let st;
    try {
      st = fs.statSync(f);
    } catch {
      continue;
    }
    bytes += st.size;
    const p = prev[f];
    if (!p && st.mtimeMs < ctx.since) continue;
    if (p && p.size === st.size && p.mtime === st.mtimeMs && (!p.auto || !includeAuto)) {
      next[f] = p;
      continue;
    }
    todo.push({ f, st, p });
  }
  todo.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  let batch = [];
  for (const { f, st, p } of todo) {
    const key = `coding:${agent}:${f}`;
    let off = 0,
      agg = null;
    if (p && !p.auto && p.off && st.size >= p.off) {
      agg = ctx.store.cacheGet(key);
      if (agg) off = p.off;
    }
    if (p?.auto && !includeAuto) {
      next[f] = { ...p, size: st.size, mtime: st.mtimeMs };
      continue;
    }
    agg ||= newAgg();
    let end;
    try {
      end = readLines(f, off, (line) => {
        if (quick && !quick(line)) return;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          return;
        }
        parse(agg, o);
        if (agg.automated && !includeAuto) return false;
      });
    } catch (e) {
      ctx.log(`skip ${path.basename(f)}: ${e.message}`);
      continue;
    }
    read += end - off;
    changed++;
    const ext_id = extId(agg, f);
    if (agg.automated && !includeAuto) {
      del.run(agent, ext_id, self);
      ctx.store.prep("DELETE FROM cache WHERE key = ?").run(key);
      next[f] = { size: st.size, mtime: st.mtimeMs, auto: 1 };
      continue;
    }
    ctx.store.cacheSet(key, agg);
    next[f] = { size: st.size, mtime: st.mtimeMs, off: end };
    if (extra && agg.messages) extra(agg, f);
    if (!agg.title || !agg.messages) continue;
    batch.push(toItem(agg, { agent, agentName, ext_id, repo: repoFor?.(f, agg), fallbackTs: st.mtimeMs }));
    if (batch.length >= 100) {
      upsertChunked(ctx, batch);
      batch = [];
    }
  }
  upsertChunked(ctx, batch);
  ctx.setCursor({ files: next });
  ctx.setSourceBytes(bytes);
  ctx.log(`${changed} changed files, ${(read / 1e6).toFixed(1)} MB read`);
}

/** Walk a tree, dot dirs included (Aider's history file is a dotfile). Skips heavy dirs. */
export function* walkAll(dir, { match, maxDepth = 3 }, depth = 0) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isFile() && match(e.name)) yield p;
    else if (e.isDirectory() && depth < maxDepth && !SKIP_DIRS.has(e.name)) yield* walkAll(p, { match, maxDepth }, depth + 1);
  }
}
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", ".venv", "venv", "__pycache__", "Library", ".cache", "target"]);

/** Pull a path out of a tool input object. */
export function pathArg(input) {
  if (!input || typeof input !== "object") return null;
  return input.file_path || input.path || input.notebook_path || input.filePath || input.absolute_path || input.target_file || input.targetFile || null;
}

export const fileUrlPath = (u) => {
  try {
    return u?.startsWith("file://") ? decodeURIComponent(new URL(u).pathname) : null;
  } catch {
    return null;
  }
};

export const notInstalled = { state: "not_found", detail: "Not installed on this Mac" };
export const noSessions = { state: "not_found", detail: "No sessions on this Mac" };

/**
 * Sync sources with one small file per session: re-parse a file only when its mtime moved.
 * build(file, mtimeMs) returns items (0..n) for that file.
 */
export async function syncByMtime(ctx, { files, build }) {
  const prev = ctx.cursor?.files || {};
  const next = {};
  const items = [];
  let bytes = 0,
    changed = 0;
  for (const f of files) {
    let st;
    try {
      st = fs.statSync(f);
    } catch {
      continue;
    }
    bytes += st.size;
    if (prev[f] === undefined && st.mtimeMs < ctx.since) continue;
    next[f] = st.mtimeMs;
    if (prev[f] === st.mtimeMs) continue;
    try {
      items.push(...(await build(f, st.mtimeMs)));
      changed++;
    } catch (e) {
      ctx.log(`skip ${path.basename(f)}: ${e.message}`);
      delete next[f];
    }
  }
  upsertChunked(ctx, items);
  ctx.setCursor({ files: next });
  ctx.setSourceBytes(bytes);
  ctx.log(`${changed} changed files, ${items.length} sessions`);
}

export function readJson(f) {
  return JSON.parse(fs.readFileSync(f, "utf8"));
}

/* ------------------------------------------------------------- queries */

/** Coding sessions from the store, newest first. repo matches the full path, "owner/name" or just "name". */
export function querySessions(store, { agents, repo, since, until, devices, limit = 500, cols = "*" } = {}) {
  const where = ["kind = ?", "ts >= ?", "ts < ?"];
  const args = [KIND, since || 0, until || 8.64e15];
  if (agents?.length) where.push(`source IN (${agents.map(() => "?").join(",")})`), args.push(...agents);
  if (devices?.length) where.push(`device IN (${devices.map(() => "?").join(",")})`), args.push(...devices);
  if (repo) {
    const tail = repo.includes("/") ? projectTail(repo) : repo;
    where.push("(json_extract(meta, '$.project') = ? OR json_extract(meta, '$.project') LIKE ?)");
    args.push(tail, `%/${tail.split("/").pop()}`);
  }
  const rows = store.prep(`SELECT ${cols} FROM items WHERE ${where.join(" AND ")} ORDER BY ts DESC LIMIT ?`).all(...args, limit);
  for (const r of rows) {
    if (typeof r.meta === "string") r.meta = JSON.parse(r.meta || "{}");
    r.devices = [r.device];
  }
  return rows;
}

/** "Mac mini", "macbook", or a device id -> device ids. Unknown names match nothing. */
export function resolveDevices(store, spec) {
  if (!spec) return null;
  const want = (Array.isArray(spec) ? spec : String(spec).split(",")).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!want.length) return null;
  const all = store.devices();
  const ids = all.filter((d) => want.some((w) => d.id.toLowerCase() === w || (d.name || "").toLowerCase().includes(w) || (w === "self" && d.self))).map((d) => d.id);
  return ids.length ? ids : ["(none)"];
}
