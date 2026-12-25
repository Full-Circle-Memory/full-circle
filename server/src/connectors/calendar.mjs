// Apple Calendar's local store. Every account synced into Calendar.app (iCloud, Google, Exchange,
// subscriptions) lands here, so Google Calendar arrives with zero extra login. Read-only.
import path from "node:path";
import { DAY, LIB, PermissionError, appleTime, dayKey, dayLabel, fileSize, openReadonly, probe, tableExists, timeLabel, toApple } from "../util.mjs";
import { isZone, offsetAt } from "../zone.mjs";
import { nameFor } from "../contactbook.mjs";
import { chunked } from "./_chat.mjs";

const DB = path.join(LIB, "Group Containers/group.com.apple.calendar/Calendar.sqlitedb");
const AHEAD = 60 * DAY;
const NOT_ACCOUNTS = new Set(["Default", "Other", "Subscribed Calendars", "Reminders", "Birthdays"]);

/** Floating times (all-day events, `_float` tz) are stored as UTC wall clock; read them as local wall clock. */
function floatToLocal(ms) {
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime();
}
const evTime = (v, tz) => {
  const ms = appleTime(v);
  if (ms == null) return null;
  return tz === "_float" || !tz ? floatToLocal(ms) : ms;
};

function openDb() {
  try {
    return openReadonly(DB);
  } catch (e) {
    if (e instanceof PermissionError || e.code === "EPERM") throw new PermissionError();
    throw e;
  }
}

function accounts(db) {
  return db
    .prepare(
      `SELECT s.name, s.type, COUNT(*) n FROM CalendarItem i JOIN Calendar c ON c.ROWID = i.calendar_id JOIN Store s ON s.ROWID = c.store_id
       GROUP BY s.ROWID ORDER BY n DESC`,
    )
    .all()
    .filter((s) => ![4, 5, 6].includes(Number(s.type)) && !NOT_ACCOUNTS.has(s.name))
    .map((s) => s.name);
}

const DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/**
 * Expand a simple recurrence rule (daily / weekly with day list / monthly by date / yearly) into
 * occurrence start times in (from, to]. Anything fancier (nth weekday of month) returns [] and we
 * rely on Calendar's own OccurrenceCache instead.
 */
function expand(ev, rule, from, to, skip) {
  const out = [];
  const freq = Number(rule.frequency),
    interval = Math.max(1, Number(rule.interval) || 1);
  const until = rule.end_date ? evTime(rule.end_date, ev.stz) : Infinity;
  const maxCount = Number(rule.count) || Infinity;
  const spec = rule.specifier || "";
  let days = null;
  const dm = /D=([^;]+)/.exec(spec);
  if (dm) {
    if (freq !== 2) return out; // "2nd Tuesday" style monthly/yearly rules: leave to OccurrenceCache
    days = dm[1].split(",").map((t) => DOW[t.replace(/^[-+]?\d*/, "")]).filter((x) => x != null);
  }
  if (/M=|Y=|W=/.test(spec)) return out;
  const start = new Date(ev.start);
  let n = 0;
  const emit = (d) => {
    const t = d.getTime();
    if (t < ev.start) return true;
    if (t > until || n >= maxCount || t > to) return false;
    n++;
    if (t > from && !skip.has(t)) out.push(t);
    return true;
  };
  for (let i = 0; i < 20000; i++) {
    if (freq === 1) {
      const d = new Date(start);
      d.setDate(start.getDate() + i * interval);
      if (!emit(d)) break;
    } else if (freq === 2) {
      const wk = new Date(start);
      wk.setDate(start.getDate() - start.getDay() + i * 7 * interval);
      let cont = true;
      for (const dow of (days || [start.getDay()]).sort()) {
        const d = new Date(wk);
        d.setDate(wk.getDate() + dow);
        if (!emit(d)) {
          cont = false;
          break;
        }
      }
      if (!cont) break;
    } else if (freq === 3) {
      const d = new Date(start);
      d.setDate(1);
      d.setMonth(start.getMonth() + i * interval);
      if (start.getDate() > new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()) continue;
      d.setDate(start.getDate());
      if (!emit(d)) break;
    } else if (freq === 4) {
      const d = new Date(start);
      d.setFullYear(start.getFullYear() + i * interval);
      if (!emit(d)) break;
    } else break;
  }
  return out;
}

function kindFor(ev) {
  if (ev.birthday_id > 0 || /birthday/i.test(ev.cal)) return "birthday";
  if (/holiday/i.test(ev.cal)) return "holiday";
  return "event";
}

/** The zone an event was set in, when it says. */
const zoneOf = (ev) => (!ev.allDay && ev.stz !== "_float" && isZone(ev.stz) ? ev.stz : null);

function rangeLabel(start, end, allDay, tz) {
  if (allDay) {
    const days = Math.round((end - start) / DAY);
    return days > 1 ? `${dayLabel(start)} to ${dayLabel(end - DAY)} · all day` : `${dayLabel(start)} · all day`;
  }
  // Set on another clock than this Mac's: say it on its own.
  if (tz && !/^(GMT|UTC|Etc)/.test(tz) && offsetAt(tz, start) !== -new Date(start).getTimezoneOffset()) {
    const o = { timeZone: tz };
    const [day, last] = [start, end].map((t) => new Date(t).toLocaleDateString("en-US", { ...o, weekday: "short", month: "short", day: "numeric", year: "numeric" }));
    const [a, b] = [start, end].map((t) => new Date(t).toLocaleTimeString("en-US", { ...o, hour: "numeric", minute: "2-digit" }));
    return `${day} · ${a} to ${day === last ? "" : `${last} `}${b} (${tz.split("/").at(-1).replaceAll("_", " ")} time)`;
  }
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  return sameDay ? `${dayLabel(start)} · ${timeLabel(start)} to ${timeLabel(end)}` : `${dayLabel(start)} ${timeLabel(start)} to ${dayLabel(end)} ${timeLabel(end)}`;
}

export default {
  id: "calendar",
  name: "Calendar",
  catalog: "applecalendar",
  kind: "Calendar",
  unit: "events",
  order: 13,
  window: 365,
  reads: ["Events from every account in Calendar (iCloud, Google, Exchange)", "Times, locations, and attendees", "Event notes and video links"],
  never: ["Never creates, edits, or RSVPs to events"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "Calendar isn't set up on this Mac" };
    let db;
    try {
      db = openDb();
    } catch (e) {
      if (e instanceof PermissionError) return { state: "needs_permission", detail: "Needs Full Disk Access" };
      return { state: "not_found", detail: "Calendar isn't set up on this Mac" };
    }
    try {
      const acc = accounts(db);
      if (!acc.length) return { state: "available", detail: "Calendars on this Mac" };
      return { state: "available", detail: `${acc.length} account${acc.length === 1 ? "" : "s"} · ${acc.join(", ")}`, accounts: acc };
    } finally {
      db.close();
    }
  },

  async sync(ctx) {
    const db = openDb();
    try {
      ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
      const from = ctx.since,
        to = Date.now() + AHEAD;

      // Attendees per event.
      const parts = new Map();
      const hasIdentity = tableExists(db, "Identity");
      const prow = db
        .prepare(
          `SELECT p.ROWID id, p.owner_id owner, p.email, p.is_self self, p.status ${hasIdentity ? ", idn.display_name dn, idn.address addr" : ""}
           FROM Participant p ${hasIdentity ? "LEFT JOIN Identity idn ON idn.rowid = p.identity_id" : ""}`,
        )
        .all();
      const byId = new Map();
      for (const p of prow) {
        const email = p.email || String(p.addr || "").replace(/^mailto:/, "");
        const name = (p.dn && p.dn.trim()) || (email ? nameFor(email) : "");
        const rec = { name, email, self: !!p.self };
        byId.set(p.id, rec);
        if (!parts.has(p.owner)) parts.set(p.owner, []);
        parts.get(p.owner).push(rec);
      }

      const evs = db
        .prepare(
          `SELECT i.ROWID id, i.UUID uuid, i.summary, i.description notes, i.start_date s, i.start_tz stz, i.end_date e, i.end_tz etz,
             i.all_day allDay, i.has_recurrences rec, i.orig_item_id orig, i.orig_date odate, i.status, i.birthday_id, i.organizer_id org,
             i.conference_url conf, i.url, i.hidden, c.title cal, s.name store, s.type stype, l.title loc, l.address addr
           FROM CalendarItem i JOIN Calendar c ON c.ROWID = i.calendar_id JOIN Store s ON s.ROWID = c.store_id
           LEFT JOIN Location l ON l.ROWID = i.location_id
           WHERE i.entity_type = 2 AND s.type != 6 AND (i.hidden IS NULL OR i.hidden = 0)
             AND (i.has_recurrences = 1 OR (i.start_date <= ? AND COALESCE(i.end_date, i.start_date) >= ?))`,
        )
        .all(toApple(to + DAY), toApple(from - DAY));

      const build = (ev, start, end, occ) => {
        const people = [];
        const org = ev.org ? byId.get(ev.org) : null;
        for (const p of parts.get(ev.id) || []) if (!p.self && (p.name || p.email)) people.push(p.name || p.email);
        const account = [4, 5].includes(Number(ev.stype)) || NOT_ACCOUNTS.has(ev.store) ? null : ev.store;
        const loc = [ev.loc, ev.addr && ev.addr !== ev.loc ? ev.addr : ""].filter(Boolean).join(", ");
        const body = [
          ev.summary || "(No title)",
          rangeLabel(start, end, !!ev.allDay, zoneOf(ev)),
          `Calendar: ${ev.cal}${account ? ` (${account})` : ""}`,
          loc && `Location: ${loc}`,
          org && !org.self && (org.name || org.email) && `Organizer: ${org.name || org.email}`,
          people.length && `With: ${people.join(", ")}`,
          ev.conf && `Video: ${ev.conf}`,
          ev.status === 3 && "Cancelled",
          ev.notes && `\n${String(ev.notes).slice(0, 4000)}`,
        ].filter(Boolean);
        return {
          ext_id: occ ? `${ev.uuid || ev.id}:${start}` : String(ev.uuid || ev.id),
          kind: kindFor(ev),
          title: ev.summary || "(No title)",
          body: body.join("\n"),
          ts: start,
          people,
          meta: { calendar: ev.cal, account, start, end, allDay: !!ev.allDay, location: loc || null, recurring: !!occ, ...(zoneOf(ev) && { tz: ev.stz }), ...(ev.allDay && { day: dayKey(start), lastDay: dayKey(Math.max(start, end - DAY / 2)) }) },
        };
      };

      const items = [];
      const masters = new Map();
      for (const ev of evs) {
        const s = evTime(ev.s, ev.stz);
        const e = evTime(ev.e, ev.etz || ev.stz) ?? s;
        if (s == null) continue;
        ev.start = s;
        ev.dur = Math.max(0, e - s);
        if (ev.rec) masters.set(ev.id, ev);
        else if (s <= to && e >= from) items.push(build(ev, s, e, false));
      }

      // Recurring events: Calendar's own expansion first, then simple rules past the cache horizon.
      let cacheMax = from;
      if (tableExists(db, "OccurrenceCache") && masters.size) {
        cacheMax = appleTime(db.prepare("SELECT MAX(occurrence_date) m FROM OccurrenceCache").get().m) || from;
        const occ = db
          .prepare(
            `SELECT event_id ev, COALESCE(occurrence_start_date, occurrence_date) d FROM OccurrenceCache
             WHERE occurrence_date >= ? AND occurrence_date <= ?`,
          )
          .all(toApple(from - DAY), toApple(to));
        const seen = new Set();
        for (const o of occ) {
          const ev = masters.get(o.ev);
          if (!ev) continue;
          const s = appleTime(o.d); // the cache stores real instants, even for floating events
          if (s == null || s < from || s > to || seen.has(`${o.ev}:${s}`)) continue;
          seen.add(`${o.ev}:${s}`);
          items.push(build(ev, s, s + ev.dur, true));
        }
      }
      if (cacheMax < to && masters.size && tableExists(db, "Recurrence")) {
        const skip = new Map();
        const add = (k, t) => {
          if (!skip.has(k)) skip.set(k, new Set());
          skip.get(k).add(t);
        };
        if (tableExists(db, "ExceptionDate"))
          for (const x of db.prepare("SELECT owner_id o, date d FROM ExceptionDate").all()) {
            const ev = masters.get(x.o);
            if (ev) add(x.o, evTime(x.d, ev.stz)), add(x.o, appleTime(x.d));
          }
        for (const x of db.prepare("SELECT orig_item_id o, orig_date d FROM CalendarItem WHERE orig_item_id > 0").all()) {
          const ev = masters.get(x.o);
          if (ev) add(x.o, evTime(x.d, ev.stz)), add(x.o, appleTime(x.d));
        }
        for (const r of db.prepare("SELECT owner_id o, frequency, interval, count, end_date, specifier FROM Recurrence").all()) {
          const ev = masters.get(r.o);
          if (!ev) continue;
          for (const s of expand(ev, r, Math.max(cacheMax, from), to, skip.get(r.o) || new Set())) items.push(build(ev, s, s + ev.dur, true));
        }
      }
      for (const part of chunked(items)) ctx.upsert(part);
      ctx.setCursor({ syncedAt: Date.now(), cacheMax });
    } finally {
      db.close();
    }
  },
};
