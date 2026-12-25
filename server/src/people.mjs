// People lately: who they really talk to. A name in a big group chat, a CC line or a newsletter
// doesn't count. Only days, calls and meetings where both sides took part do.
import { execFileSync } from "node:child_process";
import { CONNECTORS } from "./registry.mjs";
import { clock, metaOf, oneCopy } from "./daybook.mjs";
import { relevance } from "./relevance.mjs";
import { trackOf } from "./track.mjs";
import { daysBetween, stepDay } from "./zone.mjs";

const MIN_TIMES = 6;
const SMALL = 6; // people in a group chat, with them
const NOT_PEOPLE = /^(unknown|potential spam|scam likely|spam|no caller id|me|you)\b/i;
// Bee, ChatGPT and friends have contact cards and text back. They are apps.
const APPS = new Set([...CONNECTORS.map((c) => c.name.toLowerCase()), "claude", "chatgpt", "codex", "gemini", "siri"]);

/** Names worth showing: has a letter, not a phone number, email, id or a spam label. */
export function cleanPerson(n) {
  const s = String(n || "").replace(/[\u200e\u200f\u202a-\u202e]/g, "").trim(); // WhatsApp wraps names in direction marks
  if (!s || s.length > 40 || s.includes("@") || s.startsWith("+") || !/\p{L}/u.test(s) || NOT_PEOPLE.test(s)) return null;
  if (/^[A-Za-z0-9]{6,}$/.test(s) && /\d/.test(s)) return null; // opaque ids
  return s;
}

let macName;
function macFullName() {
  try {
    return (macName ??= execFileSync("id", ["-F"], { encoding: "utf8", timeout: 2000 }).trim());
  } catch {
    return "";
  }
}

/** The person this memory is about: the name they gave, else the one on this Mac. */
export const selfNameOf = (store) => store.getSetting("self_name", null) || macFullName();

export const isApp = (name) => APPS.has(name.toLowerCase());

/**
 * Everyone they were in touch with since a time: name -> { days, calls, meets, mails }, each a map of
 * what it was to when. One interaction is a day they texted each other (alone or in a group of up to
 * 6), a call that connected, a meeting of up to 5, or an email thread both wrote in.
 */
export function inTouch(store, { from, now = Date.now(), self = null }) {
  const track = trackOf(store, now);
  const rows = oneCopy(store.prep("SELECT * FROM items WHERE source IN ('imessage', 'whatsapp', 'calls', 'calendar', 'mail') AND ts >= ? AND ts <= ? AND kind NOT IN ('holiday', 'birthday')").all(from, now), store.deviceId);
  const lines = clock(rows);
  const rel = relevance(store, { now });
  const people = new Map();
  const add = (raw, kind, ts, key) => {
    const name = cleanPerson(raw);
    if (!name || name === self || isApp(name)) return;
    const p = people.get(name) || { days: new Map(), calls: new Map(), meets: new Map(), mails: new Map() };
    p[kind].set(key, ts);
    people.set(name, p);
  };
  const mine = new Map(); // mail threads they wrote in
  for (const r of rows) if (r.source === "mail" && /sent/i.test(metaOf(r).mailbox || "")) mine.set(metaOf(r).thread, r.people);

  for (const r of rows) {
    if (rel.why(r)) continue;
    const m = metaOf(r);
    const names = String(r.people || "").split(",").map((x) => x.trim()).filter(Boolean);
    if (r.source === "calls") {
      if (m.missed || (m.durationSec || 0) < (m.direction === "outgoing" ? 60 : 30)) continue; // rang out
      add(r.people, "calls", r.ts, r.ts);
    } else if (r.source === "calendar") {
      if (m.allDay || names.length > 4 || /\bcancell?ed\b/i.test(String(r.body || "").slice(0, 400))) continue;
      for (const p of names) add(p, "meets", r.ts, r.ts);
    } else if (r.source === "mail") {
      if (mine.has(m.thread) && names.length <= 5 && !/sent/i.test(m.mailbox || "")) add(names[0], "mails", r.ts, m.thread);
    } else {
      if (m.group && (m.members || names.length + 1) > SMALL) continue;
      const who = new Set();
      let me = false;
      const said = lines(r);
      for (const l of said) {
        const by = l.text.slice(0, l.text.indexOf(": "));
        if (by === "Me") me = true;
        else if (by) who.add(by);
      }
      if (me) for (const p of who) add(p, "days", r.ts, m.day || track.day(r.ts));
    }
  }
  return people;
}

const WEEKS = 12;
const mean = (list) => list.reduce((a, b) => a + b, 0) / (list.length || 1);
/**
 * The people they are most in touch with, and the ones who went quiet, a week at a time:
 * { on, close: [{ name, weeks: [days in touch, oldest first], usual }], quiet: [same] }. The last
 * week is the past seven days, so a Monday morning doesn't look like everyone left. usual is an
 * average week of the ones before it.
 */
export function peopleLately(store, { now = Date.now(), self = null, n = 5 } = {}) {
  const track = trackOf(store, now);
  const today = track.day(now);
  const all = [...inTouch(store, { from: track.dayStart(stepDay(today, 1 - 7 * WEEKS)), now, self })].map(([name, p]) => {
    const on = new Set([p.days, p.calls, p.meets, p.mails].flatMap((m) => [...m.values()].map((ts) => track.day(ts))));
    const weeks = Array(WEEKS).fill(0);
    for (const d of on) {
      const w = WEEKS - 1 - Math.floor(daysBetween(d, today) / 7);
      if (w >= 0 && w < WEEKS) weeks[w]++;
    }
    const first = weeks.findIndex(Boolean);
    const usual = Math.round(mean(weeks.slice(Math.min(first, WEEKS - 5), -1)) * 10) / 10;
    return { name, weeks, usual, times: on.size, score: weeks.reduce((s, d, i) => s + d * 0.8 ** (WEEKS - 1 - i), 0) };
  });
  const show = ({ name, weeks, usual }) => ({ name, weeks, usual });
  const recent = (p) => (p.weeks.at(-1) + p.weeks.at(-2)) / 2;
  const before = (p) => mean(p.weeks.slice(-8, -2));
  const quiet = all
    .filter((p) => before(p) >= 1.5 && recent(p) <= before(p) / 3)
    .sort((a, b) => before(b) - recent(b) - before(a) + recent(a))
    .slice(0, 3);
  const close = all.filter((p) => p.times >= MIN_TIMES && !quiet.includes(p)).sort((a, b) => b.score - a.score).slice(0, n);
  return { on: all.length > 0, close: close.map(show), quiet: quiet.map(show) };
}
