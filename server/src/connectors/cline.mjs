// Cline and Roo Code tasks, from any VS Code style editor that has them installed:
// <editor>/User/globalStorage/<extension>/tasks/<id>/api_conversation_history.json.
import fs from "node:fs";
import path from "node:path";
import { addFile, addPrompt, addReply, addTool, newAgg, pathArg, readJson, stamp, syncByMtime, toItem, under } from "./_coding.mjs";

const EDITORS = ["Code", "Code - Insiders", "Cursor", "Windsurf", "VSCodium"];
const EXTENSIONS = { "saoudrizwan.claude-dev": "Cline", "rooveterinaryinc.roo-cline": "Roo Code" };

function taskDirs() {
  const out = [];
  for (const ed of EDITORS)
    for (const [ext, label] of Object.entries(EXTENSIONS)) {
      const root = under("Library/Application Support", ed, "User/globalStorage", ext, "tasks");
      let ids = [];
      try {
        ids = fs.readdirSync(root);
      } catch {
        continue;
      }
      for (const id of ids) {
        const f = path.join(root, id, "api_conversation_history.json");
        if (fs.existsSync(f)) out.push({ f, label, id });
      }
    }
  return out;
}

const CWD = /Current Working Directory \(([^)]+)\)/;
// Cline calls tools as XML in its replies: <read_file><path>…</path></read_file>.
const XML_TOOL = /<([a-z_]+)>\s*<path>([^<]+)<\/path>/g;
const blocks = (c) => (typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : []);

function build({ f, label, id }, mtimeMs) {
  const msgs = readJson(f);
  const a = newAgg();
  a.sessionId = id;
  const t0 = Number(id) > 1e12 ? Number(id) : 0;
  stamp(a, t0);
  for (const m of Array.isArray(msgs) ? msgs : []) {
    const bs = blocks(m.content);
    if (m.role === "user") {
      const raw = bs.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      a.cwd ||= raw.match(CWD)?.[1]?.trim() || null;
      const task = raw.match(/<task>([\s\S]*?)<\/task>/)?.[1] || raw.match(/<feedback>([\s\S]*?)<\/feedback>/)?.[1] || raw.match(/<answer>([\s\S]*?)<\/answer>/)?.[1];
      if (task) addPrompt(a, task.trim(), m.ts || 0);
    } else if (m.role === "assistant") {
      for (const b of bs) {
        if (b.type === "tool_use") {
          addTool(a, b.name);
          addFile(a, pathArg(b.input));
        }
      }
      let text = bs.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      for (const x of text.matchAll(XML_TOOL)) {
        addTool(a, x[1]);
        if (/file|diff|write|replace/.test(x[1])) addFile(a, x[2].trim());
      }
      text = text.replace(/<thinking>[\s\S]*?<\/thinking>/g, "").replace(/<([a-z_]+)>[\s\S]*?<\/\1>/g, "").trim();
      if (text) addReply(a, label, text, m.ts || 0);
    }
  }
  stamp(a, mtimeMs);
  if (a.cwd && a.files.length) a.files = a.files.map((p) => path.resolve(a.cwd, p));
  return a.turns ? [toItem(a, { agent: "cline", agentName: label, ext_id: `cline:${id}` })] : [];
}

export default {
  id: "cline",
  name: "Cline / Roo",
  catalog: "cline",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 26,
  reads: ["Your tasks and Cline or Roo's text replies", "Which folder each task ran in", "Tools used and files touched"],
  never: ["Never reads tool output or file contents", "Never writes to your editor"],

  async detect() {
    const n = taskDirs().length;
    if (n) return { state: "available", detail: `${n} tasks` };
    const any = EDITORS.some((ed) => Object.keys(EXTENSIONS).some((ext) => fs.existsSync(under("Library/Application Support", ed, "User/globalStorage", ext))));
    return { state: "not_found", detail: any ? "No tasks on this Mac" : "Not installed on this Mac" };
  },

  async sync(ctx) {
    const dirs = taskDirs();
    const byFile = new Map(dirs.map((d) => [d.f, d]));
    await syncByMtime(ctx, { files: dirs.map((d) => d.f), build: (f, m) => build(byFile.get(f), m) });
  },
};
