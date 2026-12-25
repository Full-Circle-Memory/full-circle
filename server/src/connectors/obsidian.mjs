// Obsidian vaults listed in Obsidian's own config. One item per Markdown note. Read-only.
import fs from "node:fs";
import path from "node:path";
import { LIB, probe, walk } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const CONFIG = path.join(LIB, "Application Support/obsidian/obsidian.json");
const BODY_CAP = 50_000;
const MAX_FILES = 20_000;

function vaults() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    return Object.values(j.vaults || {})
      .map((v) => v.path)
      .filter((p) => p && probe(p) === "ok");
  } catch {
    return [];
  }
}

export default {
  id: "obsidian",
  name: "Obsidian",
  catalog: "obsidian",
  kind: "Notes",
  unit: "notes",
  window: 3650,
  order: 25,
  reads: ["Markdown notes in your Obsidian vaults", "Note titles and folders", "When each note last changed"],
  never: ["Never edits or moves notes", "Skips the .obsidian settings folder"],

  async detect() {
    const p = probe(CONFIG);
    if (p === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    const vs = vaults();
    if (!vs.length) return { state: "not_found", detail: "No Obsidian vaults on this Mac" };
    return { state: "available", detail: `${vs.length} vault${vs.length === 1 ? "" : "s"}` };
  },

  async sync(ctx) {
    const prev = ctx.cursor?.files || {};
    const next = {};
    let bytes = 0,
      changed = 0,
      batch = [];
    for (const root of vaults()) {
      const vault = path.basename(root);
      for (const f of walk(root, { filter: (p) => p.toLowerCase().endsWith(".md"), maxDepth: 12, maxFiles: MAX_FILES })) {
        let st;
        try {
          st = fs.statSync(f);
        } catch {
          continue;
        }
        bytes += st.size;
        next[f] = st.mtimeMs;
        if (prev[f] === st.mtimeMs) continue;
        let text;
        try {
          text = fs.readFileSync(f, "utf8");
        } catch {
          continue;
        }
        const rel = path.relative(root, f);
        batch.push({
          ext_id: `${vault}/${rel}`,
          kind: "note",
          title: path.basename(f, path.extname(f)),
          body: text.length > BODY_CAP ? text.slice(0, BODY_CAP) + "…" : text,
          ts: st.mtimeMs,
          people: [],
          meta: { vault, path: rel },
        });
        changed++;
        if (batch.length >= 500) {
          upsertChunked(ctx, batch);
          batch = [];
        }
      }
    }
    upsertChunked(ctx, batch);
    ctx.setCursor({ files: next });
    ctx.setSourceBytes(bytes);
    ctx.log(`${Object.keys(next).length} notes, ${changed} changed`);
  },
};
