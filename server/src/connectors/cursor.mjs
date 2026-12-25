// Cursor chats and agent sessions. Composer data lives in Cursor's global state.vscdb
// (cursorDiskKV composerData:* and bubbleId:* keys); each workspace's state.vscdb says which
// folder a composer belongs to. Read from a copy, since Cursor may hold the db open.
import fs from "node:fs";
import path from "node:path";
import { openReadonly, probe, tableExists } from "../util.mjs";
import { addFile, addPrompt, addReply, addTokens, addTool, fileUrlPath, newAgg, noSessions, notInstalled, stamp, toItem, under } from "./_coding.mjs";
import { upsertChunked } from "./_common.mjs";

const USER = () => under("Library/Application Support/Cursor/User");
const GLOBAL = () => path.join(USER(), "globalStorage/state.vscdb");
const WS = () => path.join(USER(), "workspaceStorage");

const json = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const val = (v) => (typeof v === "string" ? v : Buffer.from(v).toString("utf8"));

/** composerId -> folder path, from every workspace's composer list. */
function folders() {
  const map = new Map();
  let dirs = [];
  try {
    dirs = fs.readdirSync(WS());
  } catch {
    return map;
  }
  for (const d of dirs) {
    const ws = json(safeRead(path.join(WS(), d, "workspace.json")));
    const folder = fileUrlPath(ws?.folder);
    const db = path.join(WS(), d, "state.vscdb");
    if (!folder || !fs.existsSync(db)) continue;
    let conn;
    try {
      conn = openReadonly(db, { copy: true });
      const row = conn.prepare("SELECT value FROM ItemTable WHERE key = 'composer.composerData'").get();
      for (const c of json(row ? val(row.value) : "")?.allComposers || []) if (c.composerId) map.set(c.composerId, folder);
    } catch {
    } finally {
      try {
        conn?.close();
      } catch {}
    }
  }
  return map;
}
function safeRead(f) {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
}

function toolFiles(a, t) {
  const args = json(t.rawArgs) || {};
  const params = json(t.params) || {};
  addFile(a, args.path || args.target_file || params.targetFile || params.relativeWorkspacePath || null);
}

/** One composer -> aggregate. Bubbles come from the KV table, or inline on older versions. */
function build(c, bubbleOf) {
  const a = newAgg();
  a.sessionId = c.composerId;
  a.branch = c.createdOnBranch || c.activeBranch?.branchName || null;
  if (c.modelConfig?.modelName && c.modelConfig.modelName !== "default") a.model = c.modelConfig.modelName;
  const list = c.conversation?.length ? c.conversation : (c.fullConversationHeadersOnly || []).map((h) => bubbleOf(h.bubbleId)).filter(Boolean);
  for (const b of list) {
    const ts = Date.parse(b.createdAt) || 0;
    if (b.modelInfo?.modelName && b.modelInfo.modelName !== "default") a.model = b.modelInfo.modelName;
    if (b.type === 1) {
      addPrompt(a, b.text, ts);
      continue;
    }
    if (b.toolFormerData?.name) {
      addTool(a, b.toolFormerData.name);
      toolFiles(a, b.toolFormerData);
    }
    if (b.tokenCount) addTokens(a, { input: b.tokenCount.inputTokens, output: b.tokenCount.outputTokens });
    if (b.text?.trim()) addReply(a, "Cursor", b.text, ts);
    else stamp(a, ts);
  }
  stamp(a, c.createdAt);
  stamp(a, c.lastUpdatedAt);
  if (!a.title && c.name) a.title = c.name;
  return a;
}

export default {
  id: "cursor",
  name: "Cursor",
  catalog: "cursor",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 22,
  reads: ["Your prompts and Cursor's text replies", "Which folder each chat was in", "Tools used and files touched"],
  never: ["Never reads file contents or tool output", "Never writes to Cursor"],

  async detect() {
    const s = probe(USER());
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s !== "ok") return notInstalled;
    return fs.existsSync(GLOBAL()) ? { state: "available", detail: "Cursor chat history" } : noSessions;
  },

  async sync(ctx) {
    const st = fs.statSync(GLOBAL());
    ctx.setSourceBytes(st.size);
    if (ctx.cursor?.mtime === st.mtimeMs) return ctx.log("unchanged");
    const where = folders();
    const db = openReadonly(GLOBAL(), { copy: true });
    const items = [];
    try {
      if (!tableExists(db, "cursorDiskKV")) return ctx.log("no composer table");
      const bubbles = new Map();
      for (const r of db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%'").iterate()) bubbles.set(r.key, r.value);
      for (const r of db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'").iterate()) {
        const c = json(val(r.value || ""));
        if (!c?.composerId) continue;
        const bubbleOf = (id) => {
          const v = bubbles.get(`bubbleId:${c.composerId}:${id}`);
          return v ? json(val(v)) : null;
        };
        const a = build(c, bubbleOf);
        if (!a.turns || (a.last && a.last < ctx.since)) continue;
        items.push(toItem(a, { agent: "cursor", agentName: "Cursor", ext_id: `cursor:${c.composerId}`, repo: where.get(c.composerId) || null }));
      }
    } finally {
      db.close();
    }
    upsertChunked(ctx, items);
    ctx.setCursor({ mtime: st.mtimeMs });
    ctx.log(`${items.length} sessions`);
  },
};
