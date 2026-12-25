// Documents in folders the user picked. Text from .md .txt .rtf .docx .pdf. Read-only.
import fs from "node:fs";
import path from "node:path";
import { forgetOutside, inside, roots, skipIn } from "../folders.mjs";
import { probe, run, walk } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const EXT = new Set([".md", ".markdown", ".txt", ".rtf", ".docx", ".doc", ".pdf"]);
const MAX_BYTES = 30 * 1024 * 1024;
const MAX_PER_FOLDER = 5000;
const BODY_CAP = 100_000;

async function extract(file, ext, tool) {
  if (ext === ".md" || ext === ".markdown" || ext === ".txt") return fs.readFileSync(file, "utf8");
  if (ext === ".pdf") {
    if (!tool || !fs.existsSync(tool)) return null;
    return run(tool, ["pdftext", file, String(BODY_CAP)], { timeout: 60_000 });
  }
  // .rtf .doc .docx: macOS textutil does these natively.
  return run("/usr/bin/textutil", ["-convert", "txt", "-stdout", file], { timeout: 60_000 });
}

export default {
  id: "files",
  name: "Files",
  catalog: "files",
  kind: "Documents",
  unit: "documents",
  setup: "folders",
  window: 3650,
  order: 26,
  reads: ["Text of documents in folders you pick", "Markdown, text, Word, RTF, and PDF", "File names and when they changed", "Files kept only in the cloud wait until they're on this Mac"],
  never: ["Never reads folders you didn't pick", "Never changes or moves files", "Skips files over 30 MB"],

  async detect(ctx) {
    const fs_ = roots(ctx.config);
    if (!fs_.length) return { state: "needs_setup", detail: "Pick folders to include" };
    const states = fs_.map((f) => probe(f));
    if (states.every((s) => s === "denied")) return { state: "needs_permission", detail: "Needs Full Disk Access" };
    const ok = states.filter((s) => s === "ok").length;
    if (!ok) return { state: "needs_setup", detail: "Those folders are gone. Pick them again" };
    return { state: "available", detail: ok < fs_.length ? `${ok} of ${fs_.length} folders found` : `${ok} folder${ok === 1 ? "" : "s"}` };
  },

  async sync(ctx) {
    const prev = ctx.cursor?.files || {};
    const next = {};
    let bytes = 0,
      changed = 0,
      failed = 0,
      away = 0,
      batch = [];
    for (const root of roots(ctx.config)) {
      if (probe(root) !== "ok") {
        // A drive that's unplugged for now: keep what was read from it.
        for (const [f, at] of Object.entries(prev)) if (inside(f, root)) next[f] = at;
        continue;
      }
      const files = walk(root, { filter: (p) => EXT.has(path.extname(p).toLowerCase()), maxDepth: 10, maxFiles: MAX_PER_FOLDER, skip: skipIn(root) });
      for (const f of files) {
        let st;
        try {
          st = fs.statSync(f);
        } catch {
          continue;
        }
        if (st.size > MAX_BYTES) continue;
        // Kept only in iCloud or Google Drive. Opening it would start a download, so it waits until it's on this Mac.
        if (st.size && !st.blocks) {
          away++;
          continue;
        }
        bytes += st.size;
        next[f] = st.mtimeMs;
        if (prev[f] === st.mtimeMs) continue;
        const ext = path.extname(f).toLowerCase();
        let text;
        try {
          text = await extract(f, ext, ctx.tool);
        } catch {
          failed++;
          continue;
        }
        if (text == null) {
          delete next[f]; // retry later, e.g. once the helper is built
          continue;
        }
        text = String(text).replace(/\u0000/g, "");
        batch.push({
          ext_id: f,
          kind: ext === ".pdf" ? "pdf" : "document",
          title: path.basename(f),
          body: text.length > BODY_CAP ? text.slice(0, BODY_CAP) + "…" : text,
          ts: st.mtimeMs,
          people: [],
          meta: { path: f, folder: root, ext: ext.slice(1), bytes: st.size },
        });
        changed++;
        if (batch.length >= 200) {
          upsertChunked(ctx, batch);
          batch = [];
        }
      }
    }
    upsertChunked(ctx, batch);
    ctx.setCursor({ files: next });
    // A folder dropped while this ran, and what older builds took from ~/Library.
    forgetOutside(ctx.store, ctx.id);
    ctx.setSourceBytes(bytes);
    ctx.log(`${Object.keys(next).length} files, ${changed} changed${failed ? `, ${failed} unreadable` : ""}${away ? `, ${away} only in the cloud` : ""}`);
  },
};
