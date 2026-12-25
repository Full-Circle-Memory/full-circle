// Apple Podcasts: episodes you played. One item per episode. Read-only.
import path from "node:path";
import { LIB, appleTime, toApple, columns, probe, withDb, fileSize, fmtDuration } from "../util.mjs";
import { clip, upsertChunked } from "./_common.mjs";

const DB = path.join(LIB, "Group Containers/243LU875E5.groups.com.apple.podcasts/Documents/MTLibrary.sqlite");

export default {
  id: "podcasts",
  name: "Podcasts",
  catalog: "podcasts",
  kind: "Listening",
  unit: "episodes",
  window: 365,
  order: 37,
  reads: ["Podcast episodes you played", "Show names and episode notes", "When you last listened"],
  never: ["Never changes your library or subscriptions"],

  async detect() {
    const p = probe(DB);
    if (p === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (p === "missing") return { state: "not_found", detail: "No Apple Podcasts library on this Mac" };
    const n = withDb(DB, (db) => db.prepare("SELECT COUNT(*) n FROM ZMTEPISODE WHERE ZLASTDATEPLAYED > 0").get().n);
    if (!n) return { state: "not_found", detail: "No podcast episodes played on this Mac yet" };
    return { state: "available", detail: `${n} episode${n === 1 ? "" : "s"} played` };
  },

  async sync(ctx) {
    const last = ctx.cursor?.last || 0;
    const from = Math.max(ctx.since, last);
    const items = withDb(DB, (db) => {
      const c = columns(db, "ZMTEPISODE");
      const col = (n, as) => (c.has(n) ? `e.${n} ${as}` : `NULL ${as}`);
      return db
        .prepare(
          `SELECT e.ZUUID uuid, e.ZTITLE title, ${col("ZITEMDESCRIPTIONWITHOUTHTML", "plain")}, ${col("ZITEMDESCRIPTION", "descr")},
            e.ZLASTDATEPLAYED played, ${col("ZPLAYSTATE", "state")}, ${col("ZDURATION", "dur")}, ${col("ZPLAYHEAD", "head")},
            ${col("ZPLAYCOUNT", "plays")}, ${col("ZAUTHOR", "author")}, p.ZTITLE show
           FROM ZMTEPISODE e LEFT JOIN ZMTPODCAST p ON p.Z_PK = e.ZPODCAST
           WHERE e.ZLASTDATEPLAYED >= ? ORDER BY e.ZLASTDATEPLAYED`,
        )
        .all(toApple(from))
        .map((r) => {
          const ts = appleTime(r.played);
          const notes = clip(String(r.plain || r.descr || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), 1500);
          const done = r.state === 2 || (r.dur && r.head && r.head / r.dur > 0.9);
          const show = r.show || r.author || "Podcast";
          return {
            ext_id: r.uuid || `${show}:${r.title}`,
            kind: "episode",
            title: clip(`${show} · ${r.title || "Episode"}`, 200),
            body: [
              `${done ? "Finished" : "Listened to"} "${r.title}" from ${show}${r.dur ? ` (${fmtDuration(r.dur)})` : ""}.`,
              !done && r.dur && r.head ? `Stopped at ${fmtDuration(r.head)}.` : "",
              notes,
            ]
              .filter(Boolean)
              .join("\n"),
            ts,
            people: [],
            meta: { show, finished: !!done, duration: r.dur || null, position: r.head || null, plays: r.plays || null },
          };
        });
    });
    upsertChunked(ctx, items);
    ctx.setCursor({ last: items.reduce((m, i) => Math.max(m, i.ts || 0), last) });
    ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
    ctx.log(`${items.length} episodes`);
  },
};
