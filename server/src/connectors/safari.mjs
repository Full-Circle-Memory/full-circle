// Safari browsing history, grouped into one item per site per day. Read-only.
import path from "node:path";
import { LIB, appleTime, toApple, probe, withDb, fileSize, startOfDay } from "../util.mjs";
import { groupVisitsByDomainDay, upsertChunked } from "./_common.mjs";

const DB = path.join(LIB, "Safari/History.db");

export default {
  id: "safari",
  name: "Safari",
  catalog: "safari",
  kind: "Browsing",
  unit: "site-days",
  permission: "fda",
  window: 90,
  order: 30,
  reads: ["Pages you visited and their titles", "When you visited them", "Grouped by site and day"],
  never: ["Never reads passwords or cookies", "Never writes to Safari"],

  async detect() {
    const p = probe(DB);
    if (p === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (p === "missing") return { state: "not_found", detail: "No Safari history on this Mac" };
    return { state: "available", detail: "Safari history found" };
  },

  async sync(ctx) {
    const last = ctx.cursor?.last || 0;
    // Re-read from the start of the last synced day so that day's groups stay complete.
    const from = last ? Math.max(ctx.since, startOfDay(last)) : ctx.since;
    const visits = withDb(DB, (db) =>
      db
        .prepare(
          `SELECT v.visit_time t, v.title, i.url FROM history_visits v JOIN history_items i ON i.id = v.history_item
           WHERE v.visit_time >= ? AND (v.load_successful IS NULL OR v.load_successful = 1) ORDER BY v.visit_time`,
        )
        .all(toApple(from))
        .map((r) => ({ ts: appleTime(r.t), url: r.url, title: r.title })),
    );
    const items = groupVisitsByDomainDay(visits, { browser: "Safari" });
    upsertChunked(ctx, items);
    const newest = visits.reduce((m, v) => Math.max(m, v.ts || 0), last);
    ctx.setCursor({ last: newest });
    ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
    ctx.log(`${visits.length} visits → ${items.length} site-days`);
  },
};
