// Apple Books highlights and notes. One item per book that has highlights. Read-only.
import fs from "node:fs";
import path from "node:path";
import { LIB, appleTime, columns, probe, tableExists, withDb, fileSize } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const DOCS = path.join(LIB, "Containers/com.apple.iBooksX/Data/Documents");
const ANN = path.join(DOCS, "AEAnnotation");
const LIBDIR = path.join(DOCS, "BKLibrary");

const sqlites = (dir) => {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sqlite"))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

function bookInfo() {
  const m = new Map();
  for (const f of sqlites(LIBDIR)) {
    try {
      withDb(f, (db) => {
        if (!tableExists(db, "ZBKLIBRARYASSET")) return;
        for (const r of db.prepare("SELECT ZASSETID id, ZTITLE title, ZAUTHOR author FROM ZBKLIBRARYASSET").all()) if (r.id) m.set(r.id, r);
      });
    } catch {}
  }
  return m;
}

function annotations() {
  const out = [];
  for (const f of sqlites(ANN)) {
    try {
      withDb(f, (db) => {
        if (!tableExists(db, "ZAEANNOTATION")) return;
        const c = columns(db, "ZAEANNOTATION");
        const loc = c.has("ZANNOTATIONLOCATION") ? "ZANNOTATIONLOCATION" : "NULL";
        const created = c.has("ZANNOTATIONCREATIONDATE") ? "ZANNOTATIONCREATIONDATE" : "NULL";
        out.push(
          ...db
            .prepare(
              `SELECT ZANNOTATIONASSETID asset, ZANNOTATIONSELECTEDTEXT text, ZANNOTATIONNOTE note, ZANNOTATIONMODIFICATIONDATE mod,
                ${created} created, ${loc} loc FROM ZAEANNOTATION
               WHERE ZANNOTATIONDELETED = 0 AND (ZANNOTATIONSELECTEDTEXT IS NOT NULL OR ZANNOTATIONNOTE IS NOT NULL)`,
            )
            .all(),
        );
      });
    } catch {}
  }
  return out;
}

export default {
  id: "books",
  name: "Apple Books",
  catalog: "books",
  kind: "Reading",
  unit: "books",
  window: 3650,
  order: 38,
  reads: ["Passages you highlighted in Apple Books", "Notes you wrote on them", "Book titles and authors"],
  never: ["Never reads the books themselves", "Never changes your library"],

  async detect() {
    const p = probe(ANN);
    if (p === "denied" || probe(DOCS) === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (p === "missing" || !sqlites(ANN).length) return { state: "not_found", detail: "No Apple Books highlights on this Mac" };
    const n = annotations().length;
    if (!n) return { state: "not_found", detail: "No Apple Books highlights on this Mac" };
    return { state: "available", detail: `${n} highlight${n === 1 ? "" : "s"}` };
  },

  async sync(ctx) {
    const sig = sqlites(ANN)
      .map((f) => `${f}:${fileSize(f, f + "-wal")}:${fs.statSync(f).mtimeMs}`)
      .join("|");
    ctx.setSourceBytes(sqlites(ANN).reduce((a, f) => a + fileSize(f, f + "-wal"), 0) + sqlites(LIBDIR).reduce((a, f) => a + fileSize(f, f + "-wal"), 0));
    if (ctx.cursor?.sig === sig) return ctx.log("no changes");
    const info = bookInfo();
    const byBook = new Map();
    for (const a of annotations()) {
      if (!a.asset) continue;
      if (!byBook.has(a.asset)) byBook.set(a.asset, []);
      byBook.get(a.asset).push(a);
    }
    const items = [];
    for (const [asset, list] of byBook) {
      // Rough reading order: by CFI location when present, else by date.
      list.sort((x, y) => (x.loc && y.loc ? String(x.loc).localeCompare(String(y.loc), undefined, { numeric: true }) : (x.created || x.mod || 0) - (y.created || y.mod || 0)));
      const b = info.get(asset) || {};
      const title = b.title || "Untitled book";
      const last = Math.max(...list.map((a) => appleTime(a.mod) || appleTime(a.created) || 0));
      const lines = list.map((a) => [a.text ? `“${String(a.text).trim()}”` : "", a.note ? `Note: ${String(a.note).trim()}` : ""].filter(Boolean).join("\n"));
      items.push({
        ext_id: asset,
        kind: "highlights",
        title: `${title} · ${list.length} highlight${list.length === 1 ? "" : "s"}`,
        body: [`Highlights from ${title}${b.author ? ` by ${b.author}` : ""}`, ...lines].join("\n\n"),
        ts: last || Date.now(),
        people: b.author ? [b.author] : [],
        meta: { book: title, author: b.author || null, highlights: list.length, notes: list.filter((a) => a.note).length },
      });
    }
    upsertChunked(ctx, items);
    ctx.setCursor({ sig });
    ctx.log(`${items.length} books with highlights`);
  },
};
