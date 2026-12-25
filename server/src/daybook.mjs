// What happened on a day, minute by minute, as one list. Only what involved them: relevance.mjs
// decides. Two paired Macs keep a copy of the same chats
// and calendars, sometimes in different time zones, so everything here reads one copy. Days and
// hours are the ones where they were at the time (track.mjs), not this Mac's.
import { connector } from "./registry.mjs";
import { isApp } from "./people.mjs";
import { relevance, subject } from "./relevance.mjs";
import { typeOf } from "./types.mjs";
import { trackOf } from "./track.mjs";
import { DAY, dayKey } from "./util.mjs";
import { isZone, offsetAt, stepDay } from "./zone.mjs";

const MIN = 60_000;
// Standing records, not things that happened that day.
export const NOT_EVENTS = ["contact", "holiday", "birthday", "zone"];
/** Balances and lists that are only ever true today. They have no place on a day. */
export const STANDING = ["account", "networth", "recurring"];
const CHATS = new Set(["imessage", "whatsapp", "slack"]);
const BY_ID = new Set(["reminders", "notes", "bee", "git", "voicememos", "spark", "lunchmoney", "health"]);
const LINE = /^(\d{1,2}):(\d{2})\s?([AP])M\s+(.*)$/;
/** Titles that say something. "👣5,466", "🪜 6 flights" and "39°F / 54°F" from step and weather calendars don't. */
export const hasWords = (s) => /\p{L}{3,}/u.test(String(s || "")) && !/^[^\p{L}\d]+\d/u.test(String(s));
/** The day of an all-day event. The other Mac's copy sits at its own midnight, up to half a day off. */
export const allDayKey = (ts) => dayKey(ts + DAY / 2);
/** [first, last] day of an all-day event. */
export function eventDays(r) {
  const m = metaOf(r);
  if (m.day) return [m.day, m.lastDay || m.day];
  // It ends a second before midnight, on the clock of the Mac that read it.
  return [allDayKey(r.ts), allDayKey(Math.max(r.ts, (m.end || r.ts) - DAY + 1000))];
}
export const metaOf = (r) => (typeof r.meta === "string" ? JSON.parse(r.meta || "{}") : r.meta || {});
export const typeOfRow = (r) => typeOf(r.source, connector(r.source)?.kind);
const midnight = (day) => new Date(`${day}T00:00:00`).getTime();

/* ------------------------------------------------------------ one copy */

const DAY_KEY = /:?(\d{4}-\d{2}-\d{2})$/;
/** Rows with the other Mac's copy of the same thing left out. This Mac's copy wins, the longer call wins. */
export function oneCopy(rows, device) {
  const own = (r) => r.device === device;
  const seen = new Map();
  const near = (key, r, gap) => {
    const list = seen.get(key) || [];
    const hit = list.find((x) => Math.abs(x.at - r.at) <= gap && (x.gapAny || x.r.device !== r.r.device || x.r.source !== r.r.source));
    if (!hit) seen.set(key, [...list, r]);
    return hit;
  };
  const out = [];
  for (const r of [...rows].sort((a, b) => own(b) - own(a) || a.ts - b.ts)) {
    if (r.source === "calls") {
      const hit = near(`call ${r.people}`, { at: r.ts, r, gapAny: true }, 3 * MIN);
      if (!hit) out.push(r);
      else if ((metaOf(r).durationSec || 0) > (metaOf(hit.r).durationSec || 0)) {
        out[out.indexOf(hit.r)] = r;
        hit.r = r;
      }
    } else if (r.source === "calendar") {
      // An all-day event sits at each Mac's own midnight.
      if (!near(`event ${r.title}`, { at: r.ts, r }, metaOf(r).allDay ? 1.2 * DAY : 0)) out.push(r);
    } else if (CHATS.has(r.source) || r.source === "photos") {
      const day = DAY_KEY.exec(r.ext_id)?.[1];
      if (!near(`${r.source} ${day ? r.ext_id.replace(DAY_KEY, "") : r.ext_id}`, { at: day ? midnight(day) : 0, r }, day ? 1.2 * DAY : 0)) out.push(r);
    } else if (BY_ID.has(r.source) || r.source === "mail") {
      if (near(`${r.source} ${r.ext_id}`, { at: 0, r }, 0)) continue;
      // Mail and Spark can both hold the same inbox.
      if ((r.source === "spark" || r.source === "mail") && near(`email ${r.title}`, { at: r.ts, r }, MIN)) continue;
      out.push(r);
    } else out.push(r);
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/* ------------------------------------------------- times inside an item */

const stamps = (body) => {
  const out = [];
  for (const l of String(body || "").split("\n")) {
    const m = LINE.exec(l);
    if (m) out.push({ min: ((m[1] % 12) + (m[3] === "P" ? 12 : 0)) * 60 + Number(m[2]), text: m[4] });
  }
  return out;
};
/**
 * Lines carry the clock of the Mac that wrote them. An item's last line happened at its ts, so
 * the gap between the two is that Mac's time zone. The nearest item that knows it answers for the
 * ones that don't.
 */
export function clock(rows) {
  const anchors = new Map();
  for (const r of rows) {
    const { day, visits, pages, photos = 0, videos = 0 } = metaOf(r);
    // A site's last line is its last visit only when no page was opened twice. A photo day lists its first 600.
    if (!CHATS.has(r.source) && r.source !== "git" && !(r.source === "photos" && photos + videos <= 600) && !(r.kind === "browsing" && visits === pages)) continue;
    const last = stamps(r.body).at(-1);
    if (!day || !last) continue;
    const off = Math.round(((r.ts - midnight(day)) / MIN - last.min) / 15) * 15;
    if (Math.abs(off) <= 26 * 60) (anchors.get(r.device) || anchors.set(r.device, []).get(r.device)).push({ ts: r.ts, off });
  }
  /** Every timed line of an item: [{ ts, text }]. */
  return (r) => {
    const { day } = metaOf(r);
    if (!day) return [];
    let best = null;
    for (const a of anchors.get(r.device) || []) if (!best || Math.abs(a.ts - r.ts) < Math.abs(best.ts - r.ts)) best = a;
    const off = best && Math.abs(best.ts - r.ts) < 4 * DAY ? best.off : 0;
    return stamps(r.body).map((l) => ({ ts: midnight(day) + (l.min + off) * MIN, text: l.text }));
  };
}

/** An item's text with its times moved to the clock where they were. */
export function localBody(rows, track) {
  const lines = clock(rows);
  return (r) => {
    if (!metaOf(r).day || r.kind === "event") return String(r.body || "");
    const at = lines(r);
    let i = 0;
    return String(r.body || "")
      .split("\n")
      .map((l) => (LINE.test(l) ? `${track.timeLabel(at[i].ts)} ${at[i++].text}` : l))
      .join("\n");
  };
}

/** Times close together read as one stretch. */
function bursts(times, gap) {
  const out = [];
  for (const t of times.sort((a, b) => a.ts - b.ts)) {
    const b = out.at(-1);
    if (b && t.ts - b.end <= gap * MIN) {
      b.end = t.ts;
      b.n++;
      b.texts.push(t.text);
    } else out.push({ start: t.ts, end: t.ts, n: 1, texts: [t.text] });
  }
  return out;
}

/* ------------------------------------------------------------- the day */

const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const bare = (title) => String(title || "").replace(/ · \d+ (visit|commit)s?$/, "");

const who = (people) => {
  const list = String(people || "").split(",").map((p) => p.trim()).filter(Boolean);
  return list.length > 3 ? count(list.length, "person", "people") : list.join(", ");
};

/** "6:30 PM Lisbon time", when an event was set on another clock than the one they were on. */
function ownTime(r, tz, track) {
  if (!isZone(tz) || /^(GMT|UTC|Etc)/.test(tz) || offsetAt(tz, r.ts) === offsetAt(track.zone(r.ts), r.ts)) return "";
  return `${new Date(r.ts).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" })} ${tz.split("/").at(-1).replaceAll("_", " ")} time`;
}

/** Rows this far apart in one chat, or one sitting at the browser, are one row on the day. */
const CHAT_GAP = 180;
const WEB_GAP = 45;
/** Less than this and it's a passing moment, not part of the day. */
const LEAST = { talk: 10, pages: 3, photos: 3, commits: 3 };
const PLUMBING = ["contacts", "screentime", "location"];
/** Who an email is with: the first name on it that isn't theirs. */
const other = (r) => {
  const m = metaOf(r);
  const list = String(r.people).split(",").map((p) => p.trim()).filter((p) => p && p !== m.account);
  return (m.sent ? list[1] : list[0]) || "";
};
const NAMES = 3;
const listed = (names, n = NAMES) => (names.length > n ? `${names.slice(0, n).join(", ")} and ${names.length - n} more` : names.join(", "));

/**
 * The day as one timeline: { day, today, len, parts, now, allDay: [title], items: [{ source, type,
 * title, note, n, start, end }] }, in order. start and end count minutes since the day began, and len
 * is how many it has: fewer than 1440 when they flew east. parts turns those into the time on the
 * clock there (see track.parts). now is the minute it is, on today only. end is null for a moment,
 * set for something that took a while. A chat, a sitting at the browser, a run of commits or photos
 * is one row, and what never involved them isn't here. ai marks commits an AI wrote on its own,
 * and calendar is the one an event is on.
 */
export function dayView(store, day, { now = Date.now() } = {}) {
  const track = trackOf(store, now);
  const rel = relevance(store, { now });
  const { from, to, len, parts } = track.parts(day);
  const rows = oneCopy(
    [
      ...store.prep(`SELECT * FROM items WHERE ts >= ? AND ts < ? AND source NOT IN ('calendar', ${PLUMBING.map((s) => `'${s}'`)}) AND kind NOT IN ('fact', 'transaction', ${STANDING.map((k) => `'${k}'`)}) LIMIT 8000`).all(from - DAY, to + DAY),
      ...store.prep("SELECT * FROM items WHERE source = 'calendar' AND ts >= ? AND ts < ?").all(from - 40 * DAY, to + DAY),
      ...store.prep("SELECT * FROM items WHERE source = 'reminders' AND json_extract(meta, '$.completedAt') >= ? AND json_extract(meta, '$.completedAt') < ? AND NOT (ts >= ? AND ts < ?)").all(from, to, from - DAY, to + DAY),
    ],
    store.deviceId,
  );
  const lines = clock(rows);
  const today = (r) => lines(r).filter((l) => l.ts >= from && l.ts < to);
  const items = [];
  const allDay = [];
  const pages = [];
  const loose = { files: [], mail: [], photos: [] };
  const add = (r, start, end, title, note = "", n = 1, more = {}) => {
    if (end !== null ? end <= from || start >= to : start < from || start >= to) return;
    const at = (t) => Math.max(0, Math.min(len, Math.round((t - from) / MIN)));
    items.push({ source: r.source, type: typeOfRow(r), title: String(title || "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "A link", note, n, start: at(start), end: end === null ? null : at(end), ...more });
  };
  for (const r of rows) {
    const m = metaOf(r);
    if (rel.why(r)) continue;
    if (r.source === "calendar") {
      if (NOT_EVENTS.includes(r.kind)) {
        if (r.kind !== "contact" && eventDays(r)[0] === day) allDay.push(r.kind === "birthday" && !/birthday/i.test(r.title) ? `${r.title}'s birthday` : r.title);
      } else if (m.allDay) {
        const [first, last] = eventDays(r);
        if (hasWords(r.title) && first <= day && last >= day) allDay.push(r.title);
      } else if (r.title) {
        const end = Math.max(m.end || 0, r.ts + 5 * MIN);
        add(r, r.ts, end, r.title, [ownTime(r, m.tz, track), who(r.people)].filter(Boolean).join(", "), 1, { calendar: m.calendar || "" });
      }
    } else if (r.source === "calls") {
      const sec = m.durationSec || 0;
      if (sec >= 60) add(r, r.ts, r.ts + sec * 1000, `Call with ${r.people}`);
      else add(r, r.ts, null, m.missed ? `Missed call from ${r.people}` : `Called ${r.people}`, m.missed ? "" : "No answer");
    } else if (r.kind === "workout") {
      add(r, r.ts, Math.max(m.end || 0, r.ts + MIN), r.title, m.km ? `${m.km} km` : "");
    } else if (r.kind === "health-day") {
      continue;
    } else if (r.source === "slack" && (m.bot || (m.chat !== "dm" && !m.mine))) {
      continue; // apps, and channels that talked past them
    } else if (r.source === "slack" && m.thread) {
      add(r, m.mine || r.ts, null, r.title, count(m.messages, "message"), m.messages);
    } else if (CHATS.has(r.source)) {
      if (isApp(r.people)) continue;
      const said = today(r);
      // A group that only talked past them that day is noise on it.
      if ((m.group || r.people.includes(",")) && !said.some((l) => l.text.startsWith("Me: "))) continue;
      for (const b of bursts(said, CHAT_GAP)) add(r, b.start, null, r.title.replace(/\+(?=\w*[A-Za-z])[\w=/+]+,?\s*/g, ""), count(b.n, "message"), b.n);
    } else if (r.kind === "browsing") {
      for (const l of today(r)) pages.push({ ts: l.ts, r, text: m.domain.replace(/^www\./, "") });
    } else if (r.source === "git") {
      const by = new Map(rel.commits(r).map((c) => [c.hash, c.by]));
      const hashes = (texts) => texts.map((t) => by.get(t.trim().slice(0, 7)));
      const mine = today(r).filter((l) => ["hand", "agent"].includes(hashes([l.text])[0]));
      for (const b of bursts(mine, CHAT_GAP)) if (b.n >= LEAST.commits || hashes(b.texts).includes("hand")) {
        const own = hashes(b.texts).includes("hand");
        add(r, b.start, b.end - b.start >= 10 * MIN ? b.end : null, bare(r.title), `${count(b.n, "commit")}${own ? "" : ", written by an AI"}`, b.n, own ? {} : { ai: true });
      }
    } else if (r.source === "photos") {
      for (const l of today(r)) loose.photos.push({ ts: l.ts, r, text: "" });
    } else if (r.kind === "coding-session" || (r.source === "bee" && r.kind === "conversation")) {
      const start = m.started || r.ts;
      const end = m.ended || m.end || null;
      // A session left open all day says when it ended, not that the whole day went into it.
      if (end && end - start >= (r.source === "bee" ? LEAST.talk : 2) * MIN && end - start <= 5 * 60 * MIN) add(r, start, end, r.title, m.agentName || "");
      else if (r.source !== "bee") add(r, end || r.ts, null, r.title, m.agentName || "");
    } else if (r.source === "bee") {
      continue; // facts, to-dos and summaries come from the conversations already here
    } else if (r.source === "reminders") {
      if (m.completedAt) add(r, m.completedAt, null, r.title, "Done");
    } else if (r.source === "mail" || r.source === "spark") {
      loose.mail.push({ ts: r.ts, r, text: subject(r.title) && r.title.replace(/^\s*((re|fwd?)\s*:\s*)+/i, "") });
    } else if (r.source === "files" || r.source === "recentfiles") {
      if (r.title) loose.files.push({ ts: r.ts, r, text: r.title });
    } else if (r.title) add(r, r.ts, null, r.title);
  }
  for (const b of bursts(pages, WEB_GAP)) {
    if (b.n < LEAST.pages) continue;
    const sites = [...Map.groupBy(b.texts, (t) => t)].sort((x, y) => y[1].length - x[1].length).map(([t]) => t);
    const src = [...Map.groupBy(pages.filter((p) => p.ts >= b.start && p.ts <= b.end), (p) => p.r.source).values()].sort((x, y) => y.length - x.length)[0][0].r;
    add(src, b.start, b.end - b.start >= 10 * MIN ? b.end : null, listed(sites), count(b.n, "page"), b.n);
  }
  for (const b of bursts(loose.photos, CHAT_GAP)) if (b.n >= LEAST.photos) add(loose.photos[0].r, b.start, null, count(b.n, "photo"), "", b.n);
  // One email a thread and one file a name, however often it was touched.
  for (const [kind, unit] of [["mail", "email"], ["files", "file"]])
    for (const b of bursts(loose[kind], CHAT_GAP)) {
      const names = [...new Set(b.texts)];
      const first = loose[kind].find((x) => x.ts === b.start).r;
      add(first, b.start, null, listed(names, 2), names.length > 1 || kind === "files" ? count(names.length, unit) : other(first), names.length);
    }
  items.sort((a, b) => a.start - b.start || (b.end ?? 0) - (a.end ?? 0));
  return { day, today: track.day(now), len, parts, now: now >= from && now < to ? Math.floor((now - from) / MIN) : null, allDay: [...new Set(allDay)], items: once(items) };
}

/**
 * The same thing told twice is one row: a meeting on two calendars, what Bee heard during a meeting
 * (its name becomes the meeting's note), two recorders in one room, a call that rang out and then got through.
 */
function once(items) {
  const out = [];
  const shared = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const planned = items.filter((i) => i.source === "calendar");
  for (const i of [...planned, ...items.filter((x) => x.source !== "calendar")]) {
    const twin = out.find((o) => {
      if (o.type === "life" && i.type === "life" && /call/i.test(o.title) && o.title.split(" ").slice(-2).join() === i.title.split(" ").slice(-2).join()) return Math.abs(o.start - i.start) <= 30;
      if (i.end === null || o.end === null) return false;
      if (o.source === "calendar" && i.source === "calendar") return plain(o.title) === plain(i.title) && Math.abs(o.start - i.start) <= 5;
      return i.source === "bee" && ["bee", "calendar"].includes(o.source) && o.end - o.start <= 180 && shared(o, i) >= 0.6 * (i.end - i.start);
    });
    if (!twin) out.push({ ...i });
    else if (twin.source === "calendar" && i.source === "bee") {
      if (!twin.heard) twin.note = twin.heard = i.title;
    } else if (i.source === "bee" && i.end - i.start > twin.end - twin.start) Object.assign(twin, i);
    else if (twin.end === null && i.end !== null) Object.assign(twin, i);
  }
  return out.map(({ heard, ...i }) => i).sort((a, b) => a.start - b.start || (b.end ?? 0) - (a.end ?? 0));
}

export const plain = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
