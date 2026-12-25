// Their week in one picture: seven days, midnight to midnight, by what the time went to. It joins
// the calendar, calls, recorded conversations, coding, sleep and workouts, so a quarter of an hour
// has one answer no matter how many apps saw it. The hours say how that compares with a usual week.
import { dayView, metaOf } from "./daybook.mjs";
import { financeOn, spentOn } from "./finance/summary.mjs";
import { HEALTH, health } from "./health/summary.mjs";
import { placeName, trackOf } from "./track.mjs";
import { DAY } from "./util.mjs";
import { monday, stepDay } from "./zone.mjs";

/** What time goes to, in the order the app shows it. */
export const KINDS = ["work", "people", "move", "sleep", "other"];
const SLOT = 15;
const SLOTS = 1440 / SLOT;
const BEFORE = 4; // weeks that make a usual one
const LONG = 7 * 60; // longer than this and it's a block on a calendar, not how the time went

const SLEEP = /\b(sleep|nap|bedtime)\b/i;
const MOVE = /\b(exercise|work ?out|gym|run(ning)?|walk(ing)?|jog|hike|hiking|yoga|pilates|stretch(ing)?|swim(ming)?|climb(ing)?|bike|cycling|lift(ing)?|basketball|hoops|soccer|tennis|pickleball|training|core|glutes|fitness)\b/i;
const TRAVEL = /\b(flight|fly|drive|train|bus|taxi|commute|layover|airport)\b/i;
const PEOPLE = /\b(hang( ?out)?|facetime|calls?|reservation|dinner|lunch|brunch|breakfast|coffee|drinks|party|wedding|date|visit|catch.?up|family|friends?|mom|dad)\b/i;
const WORK = /\b(work|office|focus|meeting|stand-?up|sync|1:1|1on1|interview|review|planning|sprint|retro|class|lecture|study|prep)\b/i;
/** What a calendar event is for. Its own words first, then the calendar it's on. */
export function kindOf(title, calendar = "") {
  if (SLEEP.test(title)) return "sleep";
  if (TRAVEL.test(title)) return "other";
  if (/\bdeep work\b/i.test(title)) return "work";
  if (MOVE.test(title)) return "move";
  if (/\b(meeting|stand-?up|sync|interview)\b/i.test(title)) return "work";
  if (PEOPLE.test(title)) return "people";
  return WORK.test(title) || /\b(work|job|office|company)\b/i.test(calendar) ? "work" : "other";
}

/** What a thing on the day view was, or null when it says nothing about where the time went. */
export const kindOfItem = (i) =>
  i.source === "calendar" ? kindOf(i.title, i.calendar) : i.source === "health" ? "move" : ["calls", "bee"].includes(i.source) ? "people" : i.type === "ai" || (i.type === "code" && !i.ai) ? "work" : null;

/** One day in quarter hours: { slots: [{ kind, title } or null], allDay }. The clock is the one where they were. */
function quarters(store, day, now) {
  const view = dayView(store, day, { now });
  const slots = Array(SLOTS).fill(null);
  const clock = (min) => {
    const p = view.parts.findLast((x) => x.min <= min) || view.parts[0];
    return p.clock + min - p.min;
  };
  // What surely happened goes over what was planned, and a short thing over the long one around it.
  const sure = { health: 3, calls: 3, calendar: 2 };
  const items = view.items.filter((i) => i.end !== null && kindOfItem(i) && (i.source !== "calendar" || i.end - i.start <= LONG)).sort((a, b) => (sure[a.source] || 1) - (sure[b.source] || 1) || b.end - b.start - (a.end - a.start));
  for (const i of items) {
    for (let m = Math.round(i.start / SLOT) * SLOT; m < Math.max(i.end, i.start + SLOT / 2) - SLOT / 3; m += SLOT) {
      const at = Math.floor(clock(m) / SLOT);
      if (at >= 0 && at < SLOTS) slots[at] = { kind: kindOfItem(i), title: i.title };
    }
  }
  return { slots, allDay: view.allDay };
}

const past = new WeakMap(); // store -> day -> quarters, for days that are over
/** The same, with a finished day worked out once an hour. */
function dayOf(store, day, today, now) {
  if (day >= today) return quarters(store, day, now);
  const kept = past.get(store) || past.set(store, new Map()).get(store);
  const hit = kept.get(day);
  if (hit && now - hit.at < 36e5 && now >= hit.at) return hit.v;
  const v = quarters(store, day, now);
  kept.set(day, { at: now, v });
  if (kept.size > 200) kept.delete(kept.keys().next().value);
  return v;
}

/** Quarters next to each other for the same thing are one block: [{ kind, from, to, titles }], in minutes on the clock. */
function blocks(slots) {
  const out = [];
  slots.forEach((s, i) => {
    if (!s) return;
    const b = out.at(-1);
    if (b && b.kind === s.kind && b.to === i * SLOT) {
      b.to += SLOT;
      if (!b.titles.includes(s.title)) b.titles.push(s.title);
    } else out.push({ kind: s.kind, from: i * SLOT, to: (i + 1) * SLOT, titles: [s.title] });
  });
  return out;
}

/**
 * This week, or one some weeks back: { start, today, now, first, days: [{ day, place, spent, steps, blocks, allDay }],
 * hours: [{ kind, min, usual }], currency }. now is minutes on the clock today, and blocks after it are
 * plans, which the hours leave out. first is true when nothing is kept from before. usual is the same stretch of the week, the
 * middle of the four before, and null when there isn't enough to say. Money and health are there only
 * when those sources are on. Sleep comes from Health when it's kept, else from the calendar.
 */
export function yourWeek(store, { now = Date.now(), back = 0 } = {}) {
  const track = trackOf(store, now);
  const today = track.day(now);
  const start = stepDay(monday(today), -7 * back);
  const keys = Array.from({ length: 7 }, (_, i) => stepDay(start, i));
  const slept = store.source(HEALTH[0]).enabled === 1 ? new Map(health(store, { now, n: 7 * (BEFORE + 1) + 7 })?.days.map((d) => [d.day, d]) || []) : new Map();
  const spent = financeOn(store).length ? spentOn(store, { from: start, to: keys[6] }) : null;

  const get = (d) => {
    const { slots, allDay } = dayOf(store, d, today, now);
    const mine = [...slots];
    // A night belongs to the day they woke up on, and its evening to the day before.
    const put = (from, to) => {
      for (let m = Math.max(0, from); m < Math.min(1440, to); m += SLOT) mine[Math.floor(m / SLOT)] = { kind: "sleep", title: "Sleep" };
    };
    const [night, next] = [slept.get(d), slept.get(stepDay(d, 1))];
    if (night?.to != null && night.from != null) put(night.from, night.to);
    if (next?.from != null && next.from < 0) put(1440 + next.from, 1440);
    return { slots: mine, allDay };
  };
  const nowSlot = Math.floor(minuteOf(track, now) / SLOT);
  const count = (first, upTo) => {
    const by = Object.fromEntries(KINDS.map((k) => [k, 0]));
    for (let i = 0; i < 7; i++) {
      const d = stepDay(first, i);
      if (d > today || i > upTo.day) break;
      get(d).slots.forEach((s, k) => {
        if (s && (i < upTo.day || k <= upTo.slot)) by[s.kind] += SLOT;
      });
    }
    return by;
  };
  const upTo = keys.includes(today) ? { day: keys.indexOf(today), slot: nowSlot } : { day: 6, slot: SLOTS };
  const hours = count(start, upTo);
  const before = Array.from({ length: BEFORE }, (_, i) => count(stepDay(start, -7 * (i + 1)), upTo)).filter((w) => Object.values(w).some(Boolean));
  const middle = (list) => {
    const s = [...list].sort((a, b) => a - b);
    return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
  };
  const oldest = store.prep("SELECT MIN(ts) ts FROM items WHERE source IN ('calendar', 'calls', 'bee')").get().ts;
  return {
    start,
    today,
    now: minuteOf(track, now),
    first: !oldest || oldest >= track.dayStart(start),
    currency: spent?.currency || null,
    days: keys.map((d) => {
      const { slots, allDay } = get(d);
      if (d > today) return { day: d, place: null, spent: null, steps: null, blocks: blocks(slots), allDay };
      const at = Math.min(now, track.dayStart(d) + DAY / 2);
      return { day: d, place: track.on ? placeName(track.at(at)) : null, spent: spent ? spent.by.get(d) ?? 0 : null, steps: slept.get(d)?.steps ?? null, blocks: blocks(slots), allDay };
    }),
    hours: KINDS.map((kind) => ({ kind, min: hours[kind], usual: before.length >= 3 ? middle(before.map((w) => w[kind])) : null })).filter((h) => h.min || h.usual),
  };
}

const minuteOf = (track, now) => {
  const { from, parts } = track.parts(track.day(now));
  const min = Math.floor((now - from) / 6e4);
  const p = parts.findLast((x) => x.min <= min) || parts[0];
  return p.clock + min - p.min;
};
