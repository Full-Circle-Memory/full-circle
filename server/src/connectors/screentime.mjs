// Screen Time on this Mac, from the knowledgeC.db activity store. One summary item per day. Read-only.
import path from "node:path";
import { DAY, LIB, PermissionError, appleTime, dayKey, fileSize, fmtDuration, openReadonly, probe, run, startOfDay, tableExists, toApple } from "../util.mjs";
import { chunked } from "./_chat.mjs";

const DB = path.join(LIB, "Application Support/Knowledge/knowledgeC.db");

function prettyBundle(id) {
  const last = String(id).split(".").pop() || id;
  return last.replace(/[-_]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

/** bundle id → display name via Spotlight. Cached in source config so we only look each up once. */
async function appNames(ids, ctx) {
  const known = { ...(ctx.config?.appNames || {}) };
  let changed = false;
  for (const id of ids) {
    if (known[id] || !/^[\w.-]+$/.test(id)) continue;
    let name = "";
    try {
      const out = await run("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == "${id}"`], { timeout: 5000 });
      const app = out.split("\n").find((l) => l.endsWith(".app"));
      if (app) name = path.basename(app, ".app");
    } catch {}
    known[id] = name || prettyBundle(id);
    changed = true;
  }
  if (changed) ctx.setConfig({ appNames: known });
  return known;
}

function domainOf(v) {
  try {
    return new URL(v).hostname.replace(/^www\./, "");
  } catch {
    return String(v || "").replace(/^www\./, "");
  }
}

export default {
  id: "screentime",
  name: "Screen Time",
  catalog: "screentime",
  kind: "Activity",
  unit: "days",
  sensitive: true,
  permission: "fda",
  order: 16,
  window: 60,
  reads: ["Which apps were in use on this Mac, and for how long", "Daily totals", "Websites visited, when Screen Time records them"],
  never: ["Never changes Screen Time limits", "Only app and site names, never what was on screen"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "Screen Time has no data on this Mac" };
    return { state: "available", detail: "App usage on this Mac" };
  },

  async sync(ctx) {
    let db;
    try {
      db = openReadonly(DB);
    } catch (e) {
      if (e instanceof PermissionError || e.code === "EPERM") throw new PermissionError();
      throw e;
    }
    let rows, web;
    try {
      ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
      // Re-render from the start of the last day we saw, so today's total keeps growing.
      const from = ctx.cursor?.last ? startOfDay(ctx.cursor.last) : startOfDay(ctx.since);
      const local = tableExists(db, "ZSOURCE") ? "LEFT JOIN ZSOURCE s ON s.Z_PK = o.ZSOURCE WHERE s.ZDEVICEID IS NULL AND" : "WHERE";
      const q = (stream) =>
        db
          .prepare(
            `SELECT o.ZVALUESTRING v, o.ZSTARTDATE s, o.ZENDDATE e FROM ZOBJECT o ${local} o.ZSTREAMNAME = ? AND o.ZSTARTDATE >= ?
             AND o.ZVALUESTRING IS NOT NULL ORDER BY o.ZSTARTDATE`,
          )
          .all(stream, toApple(from));
      rows = q("/app/usage");
      if (!rows.length) rows = q("/app/inFocus");
      web = [...q("/app/webUsage"), ...q("/safari/history")];
    } finally {
      db.close();
    }

    const days = new Map();
    const day = (ts) => {
      const k = dayKey(ts);
      if (!days.has(k)) days.set(k, { ts: startOfDay(ts), apps: new Map(), sites: new Map(), total: 0 });
      return days.get(k);
    };
    let last = ctx.cursor?.last || 0;
    for (const r of rows) {
      const s = appleTime(r.s),
        e = appleTime(r.e);
      if (!s || !e || e <= s) continue;
      const sec = Math.min((e - s) / 1000, DAY / 1000);
      const d = day(s);
      d.apps.set(r.v, (d.apps.get(r.v) || 0) + sec);
      d.total += sec;
      last = Math.max(last, s);
    }
    for (const r of web) {
      const s = appleTime(r.s),
        e = appleTime(r.e);
      if (!s) continue;
      const d = day(s);
      const dom = domainOf(r.v);
      d.sites.set(dom, (d.sites.get(dom) || 0) + Math.max(0, ((e || s) - s) / 1000));
      last = Math.max(last, s);
    }

    const names = await appNames(new Set([...days.values()].flatMap((d) => [...d.apps.keys()])), ctx);
    const items = [];
    for (const [k, d] of days) {
      if (d.total < 60 && !d.sites.size) continue;
      const apps = [...d.apps].map(([id, sec]) => ({ id, name: names[id] || prettyBundle(id), sec })).sort((a, b) => b.sec - a.sec);
      const sites = [...d.sites].sort((a, b) => b[1] - a[1]);
      const label = new Date(d.ts).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
      const lines = [`Total ${fmtDuration(d.total)}`, ...apps.filter((a) => a.sec >= 60).map((a) => `${a.name} ${fmtDuration(a.sec)}`)];
      if (sites.length) lines.push("", "Websites", ...sites.slice(0, 30).map(([dom, sec]) => (sec >= 60 ? `${dom} ${fmtDuration(sec)}` : dom)));
      items.push({
        ext_id: `day:${k}`,
        kind: "screentime",
        title: `Screen time · ${label}`,
        body: lines.join("\n"),
        ts: d.ts,
        people: [],
        meta: { day: k, totalSec: Math.round(d.total), top: apps.slice(0, 5).map((a) => a.name), apps: apps.length, sites: sites.length },
      });
    }
    for (const part of chunked(items)) ctx.upsert(part);
    ctx.setCursor({ last });
  },
};
