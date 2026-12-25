// Gemini CLI sessions (~/.gemini/tmp/<project hash>/chats/session-*.json). The hash is
// sha256 of the project folder, so we match it against likely folders to find the repo.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { probe } from "../util.mjs";
import { KIND, addFile, addPrompt, addReply, addTokens, addTool, home, newAgg, noSessions, notInstalled, pathArg, readJson, stamp, syncByMtime, toItem, under } from "./_coding.mjs";

const TMP = () => under(".gemini/tmp");
const sha = (p) => crypto.createHash("sha256").update(p).digest("hex");

function files() {
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(TMP());
  } catch {
    return out;
  }
  for (const d of dirs) {
    const chats = path.join(TMP(), d, "chats");
    try {
      for (const f of fs.readdirSync(chats)) if (f.startsWith("session-") && f.endsWith(".json")) out.push(path.join(chats, f));
    } catch {}
  }
  return out;
}

/** hash -> folder. Candidates: home, its children, ~/Code and ~/Projects two deep, repos other agents saw. */
function projectMap(store) {
  const cands = new Set([home()]);
  const kids = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name));
    } catch {
      return [];
    }
  };
  for (const a of kids(home())) {
    cands.add(a);
    if (/\/(Code|Projects|Developer|src|dev|repos|Documents|Desktop)$/.test(a)) for (const b of kids(a)) (cands.add(b), kids(b).forEach((c) => cands.add(c)));
  }
  try {
    for (const r of store.prep("SELECT DISTINCT json_extract(meta, '$.repo') repo FROM items WHERE kind = ? AND device = ?").all(KIND, store.deviceId)) if (r.repo) cands.add(r.repo);
  } catch {}
  const map = new Map();
  for (const c of cands) map.set(sha(c), c);
  return map;
}

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text || "").join("\n") : "");

function build(file, map) {
  const d = readJson(file);
  const a = newAgg();
  a.sessionId = d.sessionId || path.basename(file, ".json");
  for (const m of d.messages || []) {
    const ts = Date.parse(m.timestamp) || 0;
    if (m.type === "user") addPrompt(a, textOf(m.content), ts);
    else if (m.type === "gemini" || m.type === "model") {
      if (m.model) a.model = m.model;
      for (const t of m.toolCalls || []) {
        addTool(a, t.name);
        addFile(a, pathArg(t.args));
      }
      if (m.tokens) addTokens(a, { input: (m.tokens.input || 0) - (m.tokens.cached || 0), output: m.tokens.output, cacheRead: m.tokens.cached });
      const text = textOf(m.content);
      if (text.trim()) addReply(a, "Gemini", text, ts);
      else stamp(a, ts);
    }
  }
  stamp(a, Date.parse(d.startTime));
  stamp(a, Date.parse(d.lastUpdated));
  const hash = d.projectHash || path.basename(path.dirname(path.dirname(file)));
  return a.turns ? [toItem(a, { agent: "gemini", agentName: "Gemini CLI", ext_id: `gemini:${a.sessionId}`, repo: map.get(hash) || null })] : [];
}

export default {
  id: "gemini",
  name: "Gemini CLI",
  catalog: "gemini",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 23,
  reads: ["Your prompts and Gemini's text replies", "Which project each session was in", "Tools used and token counts"],
  never: ["Never reads tool output or file contents", "Never writes to your sessions"],

  async detect() {
    const s = probe(under(".gemini"));
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s !== "ok") return notInstalled;
    const n = files().length;
    return n ? { state: "available", detail: `${n} sessions` } : noSessions;
  },

  async sync(ctx) {
    let map = null;
    await syncByMtime(ctx, { files: files(), build: (f) => build(f, (map ||= projectMap(ctx.store))) });
  },
};
