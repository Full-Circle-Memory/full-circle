// The Overview page: what each widget draws, and which widgets show and in what order. Everything
// comes from this Mac's own store.
import { dayView } from "../daybook.mjs";
import { finance, financeOn } from "../finance/summary.mjs";
import { HEALTH, health } from "../health/summary.mjs";
import { openLoops, setDone } from "../loops.mjs";
import { peopleLately, selfNameOf } from "../people.mjs";
import { leftOut } from "../relevance.mjs";
import { mapOf, placeName, stays, trackOf, tripsOn } from "../track.mjs";
import { kindOfItem, yourWeek } from "../week.mjs";
import { daysBetween, stepDay } from "../zone.mjs";

/** A year of trips on one line: { from, to, away, countries, trips: [{ label, day, days, cc, current }] }. */
function yearOf(track, now) {
  const to = track.day(now);
  const from = stepDay(to, -364);
  const trips = tripsOn(track, now)
    .filter((t) => stepDay(t.day, t.days - 1) >= from)
    .map(({ label, day, days, cc, current }) => (day < from ? { label, day: from, days: days - daysBetween(day, from), cc, current } : { label, day, days, cc, current }));
  const away = new Set(trips.flatMap((t) => Array.from({ length: t.days }, (_, i) => stepDay(t.day, i))));
  return { from, to, away: away.size, countries: new Set(trips.map((t) => t.cc).filter(Boolean)).size, trips };
}

/** Where they are and a year of trips: { on, now: { place, country, zone }, year, points, moves }. The last two are the map (see mapOf). */
export function places(store, { now = Date.now() } = {}) {
  const track = trackOf(store, now);
  if (!track.on) return { on: false, now: null, year: null, points: [], moves: [] };
  const [cur] = stays(track, now);
  return { on: true, now: { place: placeName(cur), country: cur.country, zone: cur.zone }, year: yearOf(track, now), ...mapOf(track, now) };
}

/** [{ id, on }] in the order they show. The app knows what each widget is; this only remembers. */
export function cleanLayout(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  return list.filter((w) => typeof w?.id === "string" && /^[a-z-]{1,24}$/.test(w.id) && !seen.has(w.id) && seen.add(w.id)).slice(0, 40).map((w) => ({ id: w.id, on: !!w.on }));
}

/** What became one widget, by version: the first of these that was on holds its place. */
const MERGED = {
  3: { finance: ["net-worth", "spending", "subscriptions", "bills"], body: ["sleep", "steps", "workouts", "weight"] },
  4: {
    loops: ["loops", "waiting", "mail-reply", "slack-waiting"],
    week: ["stream", "compare", "heatmap", "hours", "week-ahead", "apps", "streaks"],
    topics: ["topics", "projects"],
    places: ["places", "travel", "clocks"],
  },
};
/** Widgets that are gone, with nothing in their place. */
const GONE = ["looked", "read", "this-day", "sites", "new-people", "birthdays", "resurface", "recent", "growth", "asked", "health"];

function merge(widgets, into) {
  for (const [id, old] of Object.entries(into)) {
    const at = widgets.find((w) => old.includes(w.id) && w.on) || widgets.find((w) => old.includes(w.id));
    widgets = widgets.flatMap((w) => (w === at ? { id, on: w.on } : old.includes(w.id) || w.id === id ? [] : w));
  }
  return widgets;
}

/** The widgets that only make sense with their source connected, and whether it is. */
export const connected = (store) => ({ finance: financeOn(store).length > 0, body: HEALTH.some((s) => store.source(s).enabled === 1) });

/**
 * Their layout, brought up to date once per version; what they switch after that is theirs. Version 2
 * put the map in. Version 3 made one Finance and one Health widget out of eight. Version 4 cut the page
 * to nine: old ones went into Open loops, Your week, Topics and Places, or went away.
 */
export function savedLayout(store) {
  const saved = store.getSetting("overview_layout", null);
  const v = store.getSetting("overview_layout_v", 1);
  if (!saved || v >= 4) return saved;
  let moved = v >= 2 ? saved : saved.map((w) => (w.id === "places" ? { ...w, on: true } : w));
  if (v < 3) moved = merge(moved, MERGED[3]);
  const has = connected(store);
  moved = merge(moved, MERGED[4])
    .filter((w) => !GONE.includes(w.id))
    .map((w) => (w.id === "week" || has[w.id] ? { ...w, on: true } : w));
  saveLayout(store, moved);
  return moved;
}
function saveLayout(store, widgets) {
  store.setSetting("overview_layout", widgets);
  store.setSetting("overview_layout_v", 4);
}

export default function ({ on, store, emit, httpError }) {
  // Some of these read months of messages, and every open window asks again when something syncs.
  const kept = new Map();
  const soon = (key, fn, ms = 45_000) => {
    const hit = kept.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.v;
    if (kept.size > 60) kept.clear();
    const v = fn();
    kept.set(key, { at: Date.now(), v });
    return v;
  };
  on("GET", "/api/day", (p, q) => {
    const day = q.get("d") || trackOf(store).day(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T00:00:00`).getTime())) throw httpError(400, "Send a day like 2026-01-31");
    return soon(`day ${day}`, () => {
      const view = dayView(store, day);
      return { ...view, items: view.items.map(({ calendar, ...i }) => ({ ...i, kind: kindOfItem(i.source === "calendar" ? { ...i, calendar } : i) })) };
    });
  });
  on("GET", "/api/widgets/week", (p, q) => {
    const back = Math.max(0, Math.min(520, Number.parseInt(q.get("back")) || 0));
    return soon(`week ${back}`, () => yourWeek(store, { back }), 5 * 60_000);
  });
  const loops = () => ({ loops: openLoops(store, { self: selfNameOf(store) }) });
  on("GET", "/api/widgets/loops", () => soon("loops", loops));
  on("POST", "/api/widgets/loops", (p, q, body) => {
    if (typeof body?.id !== "string" || !body.id || body.id.length > 200) throw httpError(400, "Send { id, done }");
    setDone(store, body.id, body.done !== false);
    kept.delete("loops");
    emit("loops");
    return soon("loops", loops);
  });
  on("GET", "/api/widgets/people", () => soon("people", () => peopleLately(store, { self: selfNameOf(store) })));
  on("GET", "/api/widgets/places", () => soon("places", () => places(store)));
  // null means nothing kept yet, and the widget says so.
  on("GET", "/api/widgets/finance", () => soon("finance", () => ({ data: finance(store) })));
  on("GET", "/api/widgets/body", () => soon("body", () => ({ data: health(store) })));
  on("GET", "/api/relevance", () => soon("relevance", () => ({ reasons: leftOut(store) }), 5 * 60_000));

  on("GET", "/api/layout", () => ({ widgets: savedLayout(store), connected: connected(store) }));
  on("PUT", "/api/layout", (p, q, body) => {
    const widgets = cleanLayout(body?.widgets);
    if (!widgets) throw httpError(400, "Send { widgets: [{ id, on }] }");
    saveLayout(store, widgets);
    emit("layout");
    return { widgets };
  });
}
