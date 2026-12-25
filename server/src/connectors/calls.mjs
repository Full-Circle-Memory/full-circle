// Phone and FaceTime call history (synced from iPhone via iCloud). One item per call. Read-only.
import path from "node:path";
import { LIB, PermissionError, appleTime, dayLabel, fileSize, fmtDuration, normHandle, openReadonly, probe, timeLabel, toApple } from "../util.mjs";
import { contactMap, prettyHandle } from "../contactbook.mjs";
import { chunked } from "./_chat.mjs";

const DB = path.join(LIB, "Application Support/CallHistoryDB/CallHistory.storedata");
const TYPE = { 1: "Phone", 8: "FaceTime video", 16: "FaceTime audio" };

export default {
  id: "calls",
  name: "Calls",
  catalog: "calls",
  kind: "Calls",
  unit: "calls",
  sensitive: true,
  permission: "fda",
  order: 17,
  window: 365,
  reads: ["Who you called and who called you", "Phone and FaceTime calls", "When, how long, and missed calls"],
  never: ["Never places calls", "No audio is ever recorded"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "No call history on this Mac" };
    return { state: "available", detail: "Phone and FaceTime history" };
  },

  async sync(ctx) {
    let db;
    try {
      db = openReadonly(DB);
    } catch (e) {
      if (e instanceof PermissionError || e.code === "EPERM") throw new PermissionError();
      throw e;
    }
    try {
      ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
      const last = ctx.cursor?.pk;
      const rows = db
        .prepare(
          `SELECT Z_PK pk, ZUNIQUE_ID uid, ZADDRESS addr, ZNAME name, ZDATE date, ZDURATION dur, ZORIGINATED out, ZANSWERED ans, ZCALLTYPE type,
             ZSERVICE_PROVIDER svc, ZLOCATION loc
           FROM ZCALLRECORD WHERE ${last == null ? "ZDATE >= ?" : "Z_PK > ?"} ORDER BY Z_PK`,
        )
        .all(last == null ? toApple(ctx.since) : last);
      const maxPk = Number(db.prepare("SELECT MAX(Z_PK) m FROM ZCALLRECORD").get().m || 0);
      const items = [];
      for (const r of rows) {
        const ts = appleTime(r.date);
        if (!ts) continue;
        const who = (r.addr && contactMap().get(normHandle(r.addr))) || (r.name && r.name.trim()) || (r.addr && prettyHandle(r.addr)) || "Unknown caller";
        const via = TYPE[r.type] || (/facetime/i.test(r.svc || "") ? "FaceTime" : "Phone");
        const dur = Number(r.dur) || 0;
        const missed = !r.out && !r.ans;
        const title = missed ? `Missed call from ${who}` : r.out && !dur ? `Call to ${who} (no answer)` : `Call with ${who}`;
        const body = [
          title,
          `${dayLabel(ts)} · ${timeLabel(ts)}`,
          `${r.out ? "Outgoing" : "Incoming"} ${via} call${dur ? ` · ${fmtDuration(dur)}` : ""}`,
          r.loc && `From ${r.loc}`,
        ].filter(Boolean);
        items.push({
          ext_id: r.uid || String(r.pk),
          kind: "call",
          title,
          body: body.join("\n"),
          ts,
          people: [who],
          meta: { direction: r.out ? "outgoing" : "incoming", answered: !!r.ans, missed, durationSec: Math.round(dur), type: via },
        });
      }
      for (const part of chunked(items)) ctx.upsert(part);
      ctx.setCursor({ pk: maxPk });
    } finally {
      db.close();
    }
  },
};
