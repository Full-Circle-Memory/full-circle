// opencode sessions (~/.local/share/opencode/storage): session/<project>/<id>.json holds the
// session, message/<session>/*.json its messages, part/<message>/*.json the text and tool parts.
import fs from "node:fs";
import path from "node:path";
import { probe } from "../util.mjs";
import { addFile, addPrompt, addReply, addTokens, addTool, newAgg, noSessions, notInstalled, pathArg, readJson, stamp, toItem, under } from "./_coding.mjs";
import { upsertChunked } from "./_common.mjs";

const DATA = () => (process.env.XDG_DATA_HOME && !process.env.OC_HOME ? path.join(process.env.XDG_DATA_HOME, "opencode") : under(".local/share/opencode"));
const STORE = () => path.join(DATA(), "storage");
const ls = (d) => {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
};
const mt = (p) => {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

function sessions() {
  const out = [];
  const root = path.join(STORE(), "session");
  for (const proj of ls(root)) for (const f of ls(path.join(root, proj))) if (f.endsWith(".json")) out.push(path.join(root, proj, f));
  return out;
}

function build(file) {
  const s = readJson(file);
  const a = newAgg();
  a.sessionId = s.id;
  a.cwd = s.directory || null;
  const msgDir = path.join(STORE(), "message", s.id);
  const msgs = ls(msgDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(path.join(msgDir, f)))
    .sort((x, y) => (x.time?.created || 0) - (y.time?.created || 0));
  for (const m of msgs) {
    const ts = m.time?.created || 0;
    if (m.modelID) a.model = m.modelID;
    if (m.path?.cwd) a.cwd ||= m.path.cwd;
    if (m.tokens) addTokens(a, { input: m.tokens.input, output: m.tokens.output, cacheRead: m.tokens.cache?.read, cacheWrite: m.tokens.cache?.write });
    const partDir = path.join(STORE(), "part", m.id);
    const parts = ls(partDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => readJson(path.join(partDir, f)));
    const text = parts.filter((p) => p.type === "text" && !p.synthetic).map((p) => p.text).join("\n");
    for (const p of parts)
      if (p.type === "tool") {
        addTool(a, p.tool);
        addFile(a, pathArg(p.state?.input));
      }
    if (m.role === "user") addPrompt(a, text, ts);
    else if (text.trim()) addReply(a, "opencode", text, m.time?.completed || ts);
    else stamp(a, m.time?.completed || ts);
  }
  stamp(a, s.time?.created);
  stamp(a, s.time?.updated);
  if (!a.title && s.title) a.title = s.title;
  return a;
}

export default {
  id: "opencode",
  name: "opencode",
  catalog: "opencode",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 25,
  reads: ["Your prompts and opencode's text replies", "Which folder each session was in", "Tools used and token counts"],
  never: ["Never reads tool output or file contents", "Never writes to opencode"],

  async detect() {
    const s = probe(STORE());
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s !== "ok") return probe(under(".config/opencode")) === "ok" ? noSessions : notInstalled;
    const n = sessions().length;
    return n ? { state: "available", detail: `${n} sessions` } : noSessions;
  },

  async sync(ctx) {
    const prev = ctx.cursor?.sig || {};
    const next = {};
    const items = [];
    for (const f of sessions()) {
      const id = path.basename(f, ".json");
      // A session changes when its file or its message folder does.
      const sig = `${mt(f)}:${mt(path.join(STORE(), "message", id))}`;
      next[f] = sig;
      if (prev[f] === sig) continue;
      try {
        const a = build(f);
        if (a.turns && (!a.last || a.last >= ctx.since)) items.push(toItem(a, { agent: "opencode", agentName: "opencode", ext_id: `opencode:${a.sessionId}` }));
      } catch (e) {
        ctx.log(`skip ${id}: ${e.message}`);
        delete next[f];
      }
    }
    upsertChunked(ctx, items);
    ctx.setCursor({ sig: next });
    ctx.log(`${items.length} sessions`);
  },
};
