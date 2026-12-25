// Apple Reminders from the local Core Data stores (one Data-*.sqlite per account). Read-only.
import fs from "node:fs";
import path from "node:path";
import { LIB, PermissionError, appleTime, dayLabel, fileSize, openReadonly, probe, tableExists, timeLabel } from "../util.mjs";
import { chunked } from "./_chat.mjs";

const DIR = path.join(LIB, "Group Containers/group.com.apple.reminders/Container_v1/Stores");

function stores() {
  try {
    return fs
      .readdirSync(DIR)
      .filter((f) => /^Data-.*\.sqlite$/.test(f))
      .map((f) => path.join(DIR, f));
  } catch {
    return [];
  }
}

const PRIORITY = { 1: "High", 5: "Medium", 9: "Low" };

export default {
  id: "reminders",
  name: "Reminders",
  catalog: "reminders",
  kind: "Tasks",
  unit: "reminders",
  order: 15,
  reads: ["Reminder titles and notes", "Lists, due dates, and priority", "What's done and when it was finished"],
  never: ["Never adds, completes, or deletes reminders"],

  async detect() {
    const s = probe(DIR);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    const files = stores();
    if (s === "missing" || !files.length) return { state: "not_found", detail: "Reminders isn't set up on this Mac" };
    if (files.every((f) => probe(f) === "denied")) return { state: "needs_permission", detail: "Needs Full Disk Access" };
    return { state: "available", detail: "Reminders on this Mac" };
  },

  async sync(ctx) {
    const files = stores();
    ctx.setSourceBytes(fileSize(...files.flatMap((f) => [f, f + "-wal"])));
    const cur = { ...(ctx.cursor || {}) };
    let denied = 0;
    for (const f of files) {
      let db;
      try {
        db = openReadonly(f);
      } catch (e) {
        if (e instanceof PermissionError) denied++;
        continue;
      }
      try {
        if (!tableExists(db, "ZREMCDREMINDER")) continue;
        const key = path.basename(f);
        const since = cur[key] ?? -1e12;
        const lists = tableExists(db, "ZREMCDBASELIST");
        const rows = db
          .prepare(
            `SELECT r.Z_PK pk, r.ZCKIDENTIFIER ck, r.ZDACALENDARITEMUNIQUEIDENTIFIER da, r.ZTITLE title, r.ZNOTES notes, r.ZDUEDATE due,
               r.ZDISPLAYDATEISALLDAY allDay, r.ZCOMPLETED done, r.ZCOMPLETIONDATE doneAt, r.ZCREATIONDATE created, r.ZLASTMODIFIEDDATE mod,
               r.ZPRIORITY prio, r.ZFLAGGED flagged, r.ZMARKEDFORDELETION del ${lists ? ", l.ZNAME list" : ""}
             FROM ZREMCDREMINDER r ${lists ? "LEFT JOIN ZREMCDBASELIST l ON l.Z_PK = r.ZLIST" : ""}
             WHERE COALESCE(r.ZLASTMODIFIEDDATE, r.ZCREATIONDATE, 0) > ?
             ORDER BY r.ZLASTMODIFIEDDATE`,
          )
          .all(since);
        let newest = since;
        const items = [];
        for (const r of rows) {
          newest = Math.max(newest, r.mod ?? r.created ?? 0);
          if (r.del || !r.title) continue;
          let due = appleTime(r.due);
          if (due && r.allDay) {
            // All-day due dates are stored as UTC midnight; show them as local midnight.
            const d = new Date(due);
            due = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
          }
          const
            doneAt = appleTime(r.doneAt),
            created = appleTime(r.created);
          const body = [
            r.title,
            r.list && `List: ${r.list}`,
            due && `Due: ${dayLabel(due)}${r.allDay ? "" : ` ${timeLabel(due)}`}`,
            r.done ? `Done${doneAt ? ` ${dayLabel(doneAt)}` : ""}` : "Not done",
            PRIORITY[r.prio] && `Priority: ${PRIORITY[r.prio]}`,
            r.flagged && "Flagged",
            r.notes && `\n${r.notes}`,
          ].filter(Boolean);
          items.push({
            ext_id: r.ck || r.da || `${key}:${r.pk}`,
            kind: "reminder",
            title: r.title,
            body: body.join("\n"),
            ts: due || created || appleTime(r.mod) || 978307200000,
            people: [],
            meta: { list: r.list || null, due, completed: !!r.done, completedAt: doneAt, priority: PRIORITY[r.prio] || null, flagged: !!r.flagged },
          });
        }
        for (const part of chunked(items)) ctx.upsert(part);
        cur[key] = newest;
      } finally {
        db.close();
      }
    }
    if (files.length && denied === files.length) throw new PermissionError();
    ctx.setCursor(cur);
  },
};
