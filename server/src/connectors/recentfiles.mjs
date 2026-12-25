// Files you opened in the last two weeks, from Spotlight's "last used" date. No permission needed.
// One item per file: name, path, and type. Never reads file contents.
import fs from "node:fs";
import path from "node:path";
import { HOME, run, DAY } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const MAX_FILES = 400;
const MAX_CANDIDATES = 3000;
const BATCH = 100;
const SKIP = /\/(Library|node_modules|\.git|\.Trash|Caches|caches|DerivedData|__pycache__|\.venv|venv|build|dist)\//;

/** One attribute per mdls call: with -raw, values come back NUL-separated in file order. */
async function mdlsAttr(name, files) {
  const out = await run("/usr/bin/mdls", ["-name", name, "-raw", ...files], { timeout: 60_000 });
  return out.split("\0");
}
async function mdls(files) {
  const [used, type] = await Promise.all([mdlsAttr("kMDItemLastUsedDate", files), mdlsAttr("kMDItemContentType", files)]);
  return files.map((f, i) => ({ file: f, used: used[i], type: type[i] }));
}

function typeLabel(uti, file) {
  if (!uti || uti === "(null)" || uti.startsWith("dyn.")) return path.extname(file).slice(1) || "file";
  return uti.replace(/^(public|com\.apple|com\.microsoft|org\.openxmlformats)\./, "");
}

export default {
  id: "recentfiles",
  name: "Recent files",
  catalog: "recentfiles",
  kind: "Activity",
  unit: "files",
  window: 14,
  minInterval: 30,
  order: 39,
  reads: ["Names and paths of files you opened", "When you last opened each one", "File type"],
  never: ["Never reads what's inside the files", "Skips Library, caches, and code dependencies"],

  async detect() {
    if (!fs.existsSync("/usr/bin/mdfind")) return { state: "not_found", detail: "Spotlight isn't available" };
    return { state: "available", detail: "Uses Spotlight, no permission needed" };
  },

  async sync(ctx) {
    const days = Math.max(1, Math.round((Date.now() - ctx.since) / DAY));
    const raw = await run("/usr/bin/mdfind", ["-onlyin", HOME, `kMDItemLastUsedDate >= $time.today(-${days})`], { timeout: 120_000 });
    const cands = [];
    for (const f of raw.split("\n")) {
      if (!f || SKIP.test(f) || /\/\.[^/]/.test(f.slice(HOME.length))) continue;
      try {
        if (!fs.statSync(f).isFile()) continue;
      } catch {
        continue;
      }
      cands.push(f);
      if (cands.length >= MAX_CANDIDATES) break;
    }
    const rows = [];
    for (let i = 0; i < cands.length; i += BATCH) {
      try {
        rows.push(...(await mdls(cands.slice(i, i + BATCH))));
      } catch (e) {
        ctx.log(`mdls failed: ${e.message}`);
      }
    }
    const items = rows
      .map((r) => ({ ...r, ts: Date.parse(String(r.used || "").replace(" ", "T").replace(" +0000", "Z")) }))
      .filter((r) => Number.isFinite(r.ts) && r.ts >= ctx.since)
      .sort((a, b) => b.ts - a.ts)
      .slice(0, MAX_FILES)
      .map((r) => {
        const rel = r.file.startsWith(HOME) ? "~" + r.file.slice(HOME.length) : r.file;
        const type = typeLabel(r.type, r.file);
        let size = 0;
        try {
          size = fs.statSync(r.file).size;
        } catch {}
        return {
          ext_id: r.file,
          kind: "opened",
          title: path.basename(r.file),
          body: `Opened ${path.basename(r.file)}\n${rel}\nType: ${type}`,
          ts: r.ts,
          people: [],
          meta: { path: r.file, folder: path.dirname(rel), type, bytes: size },
        };
      });
    upsertChunked(ctx, items);
    ctx.setCursor({ newest: items[0]?.ts || null, count: items.length });
    ctx.setSourceBytes(items.reduce((a, i) => a + (i.meta.bytes || 0), 0));
    ctx.log(`${cands.length} candidates → ${items.length} files`);
  },
};
