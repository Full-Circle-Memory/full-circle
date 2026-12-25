// Claude Code sessions (~/.claude/projects/<dir>/<session>.jsonl). One item per session:
// your prompts and Claude's text replies, plus tools used, files touched, branch, model and
// tokens. Tool output is never stored. Files are read incrementally from a byte offset.
import fs from "node:fs";
import path from "node:path";
import { probe } from "../util.mjs";
import { addFile, addPrompt, addReply, addTokens, addTool, decodeDir, notInstalled, pathArg, stamp, syncJsonl, under } from "./_coding.mjs";

const root = () => under(".claude/projects");
const FILE_TOOLS = new Set(["Edit", "Write", "Read", "MultiEdit", "NotebookEdit"]);

function files() {
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(root(), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    try {
      for (const f of fs.readdirSync(path.join(root(), d.name))) if (f.endsWith(".jsonl")) out.push(path.join(root(), d.name, f));
    } catch {}
  }
  return out;
}

// Only user and assistant lines matter. Skip tool results without parsing them (they are huge).
const quick = (l) => (l.includes('"type":"user"') && !l.includes('"tool_result"')) || l.includes('"type":"assistant"');

function parse(a, o) {
  if (o.type !== "user" && o.type !== "assistant") return;
  if (o.isSidechain || o.isMeta) return;
  // `claude -p` / SDK runs are agents talking to agents, not the user's own sessions.
  if (o.entrypoint === "sdk-cli" || o.entrypoint === "sdk-ts" || o.entrypoint === "sdk-py") a.automated = true;
  if (o.cwd && !a.cwd) a.cwd = o.cwd;
  if (o.gitBranch && o.gitBranch !== "HEAD") a.branch = o.gitBranch;
  if (o.sessionId) a.sessionId = o.sessionId;
  const ts = Date.parse(o.timestamp) || 0;
  const c = o.message?.content;
  if (o.type === "user") {
    let text = "";
    if (typeof c === "string") text = c;
    else if (Array.isArray(c)) {
      if (c.some((x) => x.type === "tool_result")) return;
      text = c.filter((x) => x.type === "text").map((x) => x.text).join("\n");
    }
    addPrompt(a, text, ts);
    return;
  }
  const m = o.message || {};
  if (m.model && m.model !== "<synthetic>") a.model = m.model;
  // One API message streams as several lines that repeat the same usage. Count it once.
  if (m.id && m.id !== a.x.lastMsg && m.usage) {
    a.x.lastMsg = m.id;
    const u = m.usage;
    addTokens(a, { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens });
  }
  if (!Array.isArray(c)) return stamp(a, ts);
  for (const b of c) {
    if (b.type !== "tool_use") continue;
    addTool(a, b.name);
    if (FILE_TOOLS.has(b.name)) addFile(a, pathArg(b.input));
  }
  const text = c.filter((x) => x.type === "text").map((x) => x.text).join("\n");
  if (text.trim()) addReply(a, "Claude", text, ts);
  else stamp(a, ts);
}

export default {
  id: "claudecode",
  name: "Claude Code",
  catalog: "claudecode",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 20,
  reads: ["Your prompts and Claude's text replies", "Which repo, branch and model each session used", "Tools used, files touched, token counts"],
  never: ["Never reads tool output or file contents", "Never writes to your sessions"],

  async detect() {
    const s = probe(root());
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s !== "ok") return notInstalled;
    const n = files().length;
    return n ? { state: "available", detail: `${n} session files` } : { state: "not_found", detail: "No sessions on this Mac" };
  },

  async sync(ctx) {
    await syncJsonl(ctx, {
      agent: "claudecode",
      agentName: "Claude Code",
      files: files(),
      quick,
      parse,
      extId: (a, f) => `cc:${path.basename(f, ".jsonl")}`,
      repoFor: (f) => decodeDir(path.basename(path.dirname(f))),
    });
  },
};
