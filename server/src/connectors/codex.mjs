// Codex sessions (~/.codex/sessions/YYYY/MM/DD/*.jsonl and ~/.codex/archived_sessions).
// One item per session, same shape as Claude Code. ~/.codex/history.jsonl fills in titles.
import fs from "node:fs";
import path from "node:path";
import { probe, walk } from "../util.mjs";
import { addFile, addPrompt, addReply, addTool, notInstalled, stamp, syncJsonl, under } from "./_coding.mjs";

const SESSIONS = () => under(".codex/sessions");
const ARCHIVED = () => under(".codex/archived_sessions");
const HISTORY = () => under(".codex/history.jsonl");
// exec / SDK runs are other programs driving Codex, not the user's own sessions.
const AUTOMATED = new Set(["codex_exec", "codex_sdk_ts", "codex_sdk_py"]);

function files() {
  const out = [];
  for (const d of [SESSIONS(), ARCHIVED()]) for (const f of walk(d, { filter: (p) => p.endsWith(".jsonl"), maxDepth: 5, maxFiles: 50000 })) out.push(f);
  return out;
}

const PATCH_FILE = /\*\*\* (?:Update|Add|Delete) File: (.+)/g;
const INNER_TOOL = /tools\.(\w+)\(/g;

function toolCall(a, p) {
  const name = p.name || (p.type === "local_shell_call" ? "shell" : null);
  const input = String(p.input ?? p.arguments ?? "");
  // The `exec` tool runs JS that calls the real tools; count those instead.
  const inner = name === "exec" ? [...input.matchAll(INNER_TOOL)].map((m) => m[1]) : [];
  if (inner.length) inner.forEach((n) => addTool(a, n));
  else addTool(a, name);
  if (input.includes("*** ")) for (const m of input.matchAll(PATCH_FILE)) addFile(a, m[1].replace(/\\n.*$/, "").trim());
}

function parse(a, o) {
  // Old rollouts have no envelope: the line itself is the payload, and the first line is the meta.
  const type = o.payload ? o.type : o.id && "instructions" in o ? "session_meta" : "response_item";
  const p = o.payload || o;
  const ts = Date.parse(o.timestamp) || 0;
  if (type === "session_meta") {
    a.sessionId ||= p.id || p.session_id || null;
    a.cwd ||= p.cwd || null;
    if (AUTOMATED.has(p.originator) || p.source === "exec") a.automated = true;
    if (p.git?.branch) a.branch = p.git.branch;
    stamp(a, Date.parse(p.timestamp) || ts);
    return;
  }
  if (type === "turn_context") {
    if (p.model) a.model = p.model;
    a.cwd ||= p.cwd || null;
    return;
  }
  if (type === "event_msg") {
    if (p.type === "token_count" && p.info?.total_token_usage) {
      const u = p.info.total_token_usage;
      const cached = u.cached_input_tokens || 0;
      a.tokens = { input: Math.max(0, (u.input_tokens || 0) - cached), output: u.output_tokens || 0, cacheRead: cached, cacheWrite: u.cache_write_input_tokens || 0 };
    }
    return;
  }
  if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
    toolCall(a, p);
    return stamp(a, ts);
  }
  if (p.type !== "message" || (p.role !== "user" && p.role !== "assistant")) return;
  const text = (p.content || [])
    .filter((x) => x.type === "input_text" || x.type === "output_text" || x.type === "text")
    .map((x) => x.text)
    .join("\n");
  if (p.role === "user") addPrompt(a, text, ts);
  else addReply(a, "Codex", text, ts);
}

/** session id -> first prompt, from ~/.codex/history.jsonl. Loaded once per sync, only if needed. */
function historyTitles() {
  const out = new Map();
  let raw = "";
  try {
    raw = fs.readFileSync(HISTORY(), "utf8");
  } catch {
    return out;
  }
  for (const l of raw.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l);
      if (o.session_id && o.text && !out.has(o.session_id)) out.set(o.session_id, o.text);
    } catch {}
  }
  return out;
}

const idOf = (a, f) => a.sessionId || path.basename(f, ".jsonl").match(/([0-9a-f]{8}-[0-9a-f-]{27,})$/i)?.[1] || path.basename(f, ".jsonl");

export default {
  id: "codex",
  name: "Codex",
  catalog: "codex",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 21,
  reads: ["Your prompts and Codex's text replies", "Which repo, branch and model each session used", "Tools used, files patched, token counts"],
  never: ["Never reads tool output or file contents", "Never writes to your sessions"],

  async detect() {
    const s = probe(under(".codex"));
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s !== "ok") return notInstalled;
    const n = files().length;
    return n ? { state: "available", detail: `${n} session files` } : { state: "not_found", detail: "No sessions on this Mac" };
  },

  async sync(ctx) {
    // Before round 2 the Claude Code source also held Codex sessions. They live here now.
    ctx.store.prep("DELETE FROM items WHERE source = 'claudecode' AND ext_id LIKE 'codex:%' AND device = ?").run(ctx.store.deviceId);
    let titles = null;
    await syncJsonl(ctx, {
      agent: "codex",
      agentName: "Codex",
      files: files(),
      parse,
      extId: (a, f) => `codex:${idOf(a, f)}`,
      extra(a, f) {
        if (a.title) return;
        titles ||= historyTitles();
        a.title = titles.get(idOf(a, f)) || "";
      },
    });
  },
};
