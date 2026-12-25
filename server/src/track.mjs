// Where they were and what the clock said there. Every source that knows something gives a "fix":
// at this moment, this place or time zone. The track is the line through the fixes, and every day,
// week and hour in the app is counted on it. All of it is worked out on this Mac.
//
//   photos       the place each one was taken             they were there
//   a Mac        its time zone, and when it changed        a change is news, staying put is a hint
//   flights      where each one leaves from and lands      unless a photo says they never left
//   trips        multi-day events that name a city         a plan, so anything above wins
//   events       a time zone or a city of their own        only next to other signs of being there
//   browsing     the clock a Mac wrote its history on      only right after it happened
import { clock, eventDays, metaOf, oneCopy } from "./daybook.mjs";
import { airport, cityIn, cityInTitle, cityNamed, countryName, countryOfZone, distance, placeAt } from "./geo.mjs";
import { DAY } from "./util.mjs";
import { dayIn, daysBetween, gmt, isZone, midnightIn, offsetAt, sameClock, stepDay, systemZone, wall } from "./zone.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NEARBY = 90; // km: a day out from home is still home
const NEXT_TOWN = 60; // on a trip, a shorter hop is a new place
const SURE = { photos: 0.95, mac: 0.9, flight: 0.7, trip: 0.5, event: 0.4, browsing: 0.3, home: 0.2 };
const SOURCES = ["location", "photos", "calendar"];

/* ----------------------------------------------------------- the fixes */

const fix = (by, ts, place, zone, r) => ({ by, ts, place, zone: place?.zone || zone, source: by === "mac" ? "location" : by === "photos" ? "photos" : by === "browsing" ? r.source : "calendar", device: r.device, sure: SURE[by] });
/** Could both be true at once? Same clock, and the same area when both know it. */
const agree = (a, b) => sameClock(a.zone, b.zone, a.ts) && (!a.place || !b.place || distance(a.place, b.place) < NEARBY);

const AT = /\bat (-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/;
function fromPhotos(rows) {
  const lines = clock(rows);
  const seen = new Map();
  const out = [];
  for (const r of rows) {
    let last = null;
    for (const l of lines(r)) {
      const m = AT.exec(l.text);
      if (!m) continue;
      const k = `${m[1]},${m[2]}`;
      if (!seen.has(k)) seen.set(k, placeAt(+m[1], +m[2]));
      const place = seen.get(k);
      if (!place) continue;
      const f = fix("photos", l.ts, place, null, r);
      // The first and last photo in a place say as much as the hundred between them.
      if (last?.place.city !== place.city) out.push((last = f));
      else if (last.more) out[out.length - 1] = f;
      else last.more = out.push(f);
    }
  }
  return out;
}

/**
 * Libraries fill up with photos other people sent. Nobody is in Denver at noon and in Sydney ten
 * hours later, so keep the longest run of places a plane could link, and leave the rest out.
 */
const FAR = 3000;
const KMH = 850; // door to door, no faster than a direct flight
function theirs(photos) {
  // Every place counts once a day, however many photos it has.
  const key = (f) => `${dayIn(f.zone, f.ts)} ${f.place.city}`;
  const n = new Map();
  for (const f of photos) n.set(key(f), (n.get(key(f)) || 0) + 1);
  const best = [];
  const prev = [];
  let top = -1;
  photos.forEach((f, i) => {
    best[i] = 0;
    prev[i] = -1;
    for (let j = i - 1; j >= 0 && j > i - 400; j--) {
      if (best[j] <= best[i]) continue;
      const km = distance(photos[j].place, f.place);
      if (km < NEARBY || km / ((f.ts - photos[j].ts) / HOUR) < KMH) [best[i], prev[i]] = [best[j], j];
    }
    best[i] += 1 / n.get(key(f));
    if (top < 0 || best[i] > best[top]) top = i;
  });
  const line = [];
  for (let i = top; i >= 0; i = prev[i]) {
    const f = photos[i];
    const r = line[0];
    if (r && distance(r.place, f.place) < NEARBY) {
      r.start = f.ts;
      r.fixes.unshift(f);
    } else line.unshift({ start: f.ts, end: f.ts, place: f.place, fixes: [f] });
  }
  // Nor does anyone cross an ocean and come back for less time than the flights take.
  const hop = (x, i) => {
    const [a, b] = [line[i - 1], line[i + 1]];
    const km = a && distance(a.place, x.place);
    return a && b && km > FAR && distance(a.place, b.place) < NEARBY && x.end - x.start < ((2 * km) / KMH) * HOUR;
  };
  return line.filter((x, i) => !hop(x, i)).flatMap((x) => x.fixes);
}

const PORTABLE = /book/i;
/** Every stretch a Mac stayed in one zone. A Mac that never leaves the desk only speaks when there's no laptop. */
function fromMacs(rows, devices) {
  const laptop = new Set(devices.filter((d) => PORTABLE.test(`${d.icon} ${d.model}`)).map((d) => d.id));
  const some = rows.some((r) => laptop.has(r.device));
  const moved = [];
  const stayed = [];
  for (const r of rows) {
    const m = metaOf(r);
    if (!isZone(m.zone) || (some && !laptop.has(r.device))) continue;
    if (m.was) moved.push(fix("mac", m.from, null, m.zone, r));
    for (let t = m.from; t < m.to; t += DAY) stayed.push(fix("mac", t, null, m.zone, r));
    stayed.push(fix("mac", m.to, null, m.zone, r));
  }
  return { moved, stayed };
}

const FLIGHT = /\bflight\b/i;
const NUMBER = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?0*(\d{1,4})\b/;
const CODE = /\b([A-Z]{3})\b/g;
const codeIn = (s) => [...String(s || "").matchAll(CODE)].map((m) => airport(m[1])).find(Boolean) || null;
function flights(events, now) {
  const out = new Map();
  for (const r of events) {
    const m = metaOf(r);
    if (m.allDay || !FLIGHT.test(r.title) || !m.end || m.end - r.ts < 30 * MIN || m.end - r.ts > 26 * HOUR || r.ts > now) continue;
    const [, a, b] = /\bfrom ([A-Z]{3}) to ([A-Z]{3})\b/.exec(r.title) || [];
    const from = airport(a) || codeIn(m.location) || cityIn(m.location) || cityIn(String(m.location || "").replace(/\b(international|airport)\b/gi, ""));
    const to = airport(b) || cityInTitle(r.title.replace(/^flight:?/i, ""));
    if (!from || !to || distance(from, to) < NEARBY) continue;
    // Two calendars often hold the same flight, and one can be hours off. The earlier one is the
    // copy that wasn't read on another clock.
    const n = NUMBER.exec(r.title);
    const k = n ? `${n[1]}${n[2]}` : `${from.city} ${to.city}`;
    const twin = out.get(k)?.find((f) => Math.abs(f.start - r.ts) < DAY);
    if (twin && twin.end <= m.end) continue;
    const f = { start: r.ts, end: m.end, from, to, r };
    if (twin) Object.assign(twin, f);
    else out.set(k, [...(out.get(k) || []), f]);
  }
  return [...out.values()].flat().sort((a, b) => a.start - b.start);
}

const TRIP = /\b(trip|travel|visit|vacation|holiday|getaway|honeymoon|stay|hotel|airbnb|house ?sit|retreat|conference|flight)\b/i;
function trips(events, now) {
  const out = [];
  for (const r of events) {
    const m = metaOf(r);
    const days = m.lastDay ? daysBetween(m.day, m.lastDay) + 1 : m.end ? Math.round((m.end - r.ts) / DAY) : 0;
    if (!m.allDay || m.recurring || days < 2 || days > 60 || !TRIP.test(r.title)) continue;
    const place = cityInTitle(r.title) || cityIn(m.location);
    if (!place) continue;
    const first = eventDays(r)[0];
    const points = [];
    for (let i = 0; i < days; i++) {
      const noon = midnightIn(place.zone, stepDay(first, i)) + 12 * HOUR;
      if (noon <= now) points.push(fix("trip", noon, place, null, r));
    }
    out.push({ days, points });
  }
  return out.sort((a, b) => a.days - b.days).flatMap((t) => t.points); // the hotel says more than the whole tour
}

/** Timed events that say where they are: a city in the address, or a time zone picked on purpose. */
function events(rows, home, now) {
  const out = [];
  const day = new Map();
  for (const r of rows) {
    const m = metaOf(r);
    if (m.allDay || m.recurring || r.ts > now || !isZone(m.tz) || /^(GMT|UTC|Etc)/.test(m.tz)) continue;
    const place = m.location && cityIn(m.location);
    if (place && sameClock(place.zone, m.tz, r.ts)) out.push(fix("event", r.ts, place, null, r));
    const d = dayIn(m.tz, r.ts);
    (day.get(d) || day.set(d, []).get(d)).push(r);
  }
  // Someone else's invite can carry their zone. A whole day in one zone is theirs.
  for (const list of day.values()) {
    const zone = metaOf(list[0]).tz;
    if (list.length < 2 || sameClock(zone, home, list[0].ts) || !list.every((r) => sameClock(metaOf(r).tz, zone, r.ts))) continue;
    for (const r of list) if (!String(r.people || "").trim()) out.push(fix("event", r.ts, null, zone, r));
  }
  return out;
}

/* ------------------------------------------------------------ the line */

function homeOf(photos, eventRows, macs, sys, desk) {
  if (desk) return desk;
  const days = new Map();
  for (const f of photos) {
    const k = dayIn(f.zone, f.ts);
    (days.get(f.zone) || days.set(f.zone, new Set()).get(f.zone)).add(k);
  }
  const n = new Map([...days].map(([z, s]) => [z, s.size]));
  for (const r of eventRows) {
    const { tz, allDay } = metaOf(r);
    if (!allDay && isZone(tz) && !/^(GMT|UTC|Etc)/.test(tz)) n.set(tz, (n.get(tz) || 0) + 0.2);
  }
  const top = [...n].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 10 ? top[0] : macs[0]?.zone || sys;
}

function build(store, now, only) {
  const sys = systemZone();
  const on = (id) => store.source(id).enabled === 1 && (!only || only.has(id));
  if (!on("location")) return flatTrack(now);

  const read = (source, more = "") => (on(source) ? store.prep(`SELECT * FROM items WHERE source = '${source}' ${more} ORDER BY ts`).all() : []);
  const devices = store.prep("SELECT id, icon, model FROM devices").all();
  const zones = read("location");
  const { moved, stayed } = fromMacs(zones, devices);
  const photos = theirs(fromPhotos(oneCopy(read("photos"), store.deviceId)).filter((f) => f.ts <= now).sort((a, b) => a.ts - b.ts));
  const cal = oneCopy(read("calendar", "AND kind = 'event'"), store.deviceId);
  const desk = zones.findLast((r) => devices.some((d) => d.id === r.device && !PORTABLE.test(`${d.icon} ${d.model}`)));
  const home = homeOf(photos, cal, stayed, sys, desk && metaOf(desk).zone);

  // Fixes to trust first: photos, a Mac's clock moving, and flights they seem to have been on. A
  // family calendar has everyone's flights, so one has to start or end near their own photos.
  const flown = flights(cal, now).filter((f) => {
    const before = photos.findLast((p) => p.ts <= f.start && f.start - p.ts < 10 * DAY);
    const after = photos.find((p) => p.ts > f.end && p.ts - f.end < 10 * DAY);
    if (after && after.ts - f.end < DAY && distance(after.place, f.from) < NEARBY) return false;
    return (!before && !after) || (before && distance(before.place, f.from) < 2 * NEARBY) || (after && distance(after.place, f.to) < 2 * NEARBY);
  });
  const hard = [...photos, ...moved, ...flown.filter((f) => f.end <= now).map((f) => fix("flight", f.end, f.to, null, f.r))];

  const kept = [];
  const against = (f, list) => list.some((h) => Math.abs(h.ts - f.ts) < DAY && !agree(h, f));
  const near = (f, list) => list.some((h) => h !== f && Math.abs(h.ts - f.ts) < 3 * DAY && h.source + h.ts !== f.source + f.ts && agree(h, f));
  const offer = (list, ok = () => true) => {
    const good = list.filter((f) => ok(f, list) && !against(f, hard));
    for (const f of good) if (!against(f, kept)) kept.push(f);
  };
  offer(stayed);
  offer(flown.map((f) => fix("flight", f.start, f.from, null, f.r)));
  offer(trips(cal, now));
  const abroad = events(cal, home, now);
  offer(abroad, (f, list) => sameClock(f.zone, home, f.ts) || near(f, [...hard, ...kept, ...list]));
  offer(browsing(store, [...hard, ...kept], home, devices).filter((f) => !only || only.has(f.source)));

  const all = [...hard, ...kept].sort((a, b) => a.ts - b.ts || b.sure - a.sure);
  return line(join(all, home, now), home, now, true);
}

/** The clock a laptop wrote its history on, taken as a sign of place only for things kept as they happened. */
function browsing(store, known, home, devices) {
  const laptop = devices.filter((d) => PORTABLE.test(`${d.icon} ${d.model}`)).map((d) => d.id);
  if (!laptop.length) return [];
  const rows = store.prep(`SELECT * FROM items WHERE kind = 'browsing' AND updated_at - ts BETWEEN 0 AND ? AND device IN (${laptop.map(() => "?").join(",")}) ORDER BY ts`).all(6 * HOUR, ...laptop);
  const lines = clock(rows);
  const out = [];
  const day = new Set();
  for (const r of rows) {
    const { day: d, visits, pages } = metaOf(r);
    const l = visits === pages && !day.has(`${r.device} ${d}`) && lines(r).at(-1);
    if (!l) continue;
    // What their clock said, less the instant, is how far ahead of UTC it was.
    const off = Math.round((Date.parse(`${d}T00:00:00Z`) / MIN + l.min - r.ts / MIN) / 15) * 15;
    const zone = [...known].sort((a, b) => Math.abs(a.ts - r.ts) - Math.abs(b.ts - r.ts)).find((f) => Math.abs(f.ts - r.ts) < 10 * DAY && offsetAt(f.zone, r.ts) === off)?.zone || (offsetAt(home, r.ts) === off ? home : null);
    if (!zone) continue;
    day.add(`${r.device} ${d}`);
    out.push(fix("browsing", r.ts, null, zone, r));
  }
  return out;
}

/** From fixes to stretches: they stay where they were until something says they moved. */
function join(all, home, now) {
  const out = [{ start: -Infinity, zone: home, fixes: [], anchor: null }];
  const go = (start, zone, f) => out.push({ start, zone, fixes: f ? [f] : [], anchor: f?.place || null });
  let last = null;
  for (const f of all) {
    const cur = out.at(-1);
    const away = !sameClock(cur.zone, home, f.ts);
    const here = sameClock(cur.zone, f.zone, f.ts) && (!f.place || !cur.anchor || distance(cur.anchor, f.place) < (away ? NEXT_TOWN : NEARBY));
    if (here) {
      cur.fixes.push(f);
      if (f.place) cur.anchor ||= f.place;
    } else if (last && away && sameClock(f.zone, home, f.ts) && f.by !== "flight" && f.by !== "mac" && f.ts - last.ts > 1.5 * DAY) {
      // Back home some days later, nobody said when. The last day away is the best guess.
      go(midnightIn(cur.zone, stepDay(dayIn(cur.zone, last.ts), 1)), f.zone, f);
    } else go(f.by === "trip" ? Math.max(midnightIn(f.zone, dayIn(f.zone, f.ts)), (last?.ts ?? -Infinity) + 1) : f.ts, f.zone, f);
    last = f;
  }
  // Nothing for ten days: a trip nobody closed. They are home until something says otherwise.
  if (last && now - last.ts > 10 * DAY && !sameClock(out.at(-1).zone, home, now)) go(last.ts + DAY, home, null);

  return out.map((s, i) => {
    const place = mostly(s.fixes);
    const by = [...new Map(s.fixes.map((f) => [`${f.by} ${f.device}`, { by: f.by, source: f.source, device: f.device }])).values()];
    return { start: s.start, end: out[i + 1]?.start ?? Infinity, seen: s.fixes[0]?.ts ?? null, zone: place?.zone || s.zone, place, by, sure: s.fixes.length ? Math.max(...s.fixes.map((f) => f.sure)) : SURE.home };
  });
}

/** The city they were in on most days of a stretch. */
function mostly(fixes) {
  const days = new Map();
  for (const f of fixes) if (f.place) {
    const e = days.get(f.place.city) || days.set(f.place.city, { place: f.place, on: new Set() }).get(f.place.city);
    e.on.add(dayIn(f.zone, f.ts));
  }
  return [...days.values()].sort((a, b) => b.on.size - a.on.size)[0]?.place || null;
}

/* ----------------------------------------------------------- the track */

const cityOfZone = (zone) => zone.split("/").at(-1).replaceAll("_", " ");

const nameOf = (s) => `${s.city || cityOfZone(s.zone)} time`;

/**
 * The stretches, and the clock on them. A day starts at the first moment its date shows up where
 * they are and ends when the next one does. So days never overlap or leave a gap, and a day in the
 * air can be 13 hours or 32.
 */
function line(segments, home, now, on) {
  let top = "";
  for (const s of segments) {
    s.floor = top;
    if (s.end !== Infinity) {
      const last = dayIn(s.zone, s.end - 1);
      if (last > top) top = last;
    }
    s.city = s.place?.city || null;
    s.cc = s.place?.cc || (on ? countryOfZone(s.zone) : null);
    s.country = countryName(s.cc);
  }
  const at = (ms) => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].start <= ms) lo = mid;
      else hi = mid - 1;
    }
    return segments[lo];
  };
  const t = {
    on,
    home,
    segments,
    at,
    zone: (ms) => at(ms).zone,
    current: at(now),
    /** The day something belongs to, by the clock where they were. */
    day(ms) {
      const s = at(ms);
      const d = dayIn(s.zone, ms);
      return d < s.floor ? s.floor : d;
    },
    /** Weekday (Monday 0) and hour on that clock. */
    hour(ms) {
      const d = wall(at(ms).zone, ms);
      return { weekday: (d.getUTCDay() + 6) % 7, hour: d.getUTCHours() };
    },
    dayStart(day) {
      for (const s of segments) {
        const from = Math.max(s.start, midnightIn(s.zone, day));
        if (from < s.end) return from;
      }
    },
    /**
     * The clock through a day: [{ min, clock, zone, label }]. min counts from the start of the day,
     * clock is minutes past midnight there. A day on more than one clock names every one of them.
     */
    parts(day) {
      const from = t.dayStart(day);
      const to = t.dayStart(stepDay(day, 1));
      const out = [];
      const add = (ms, s) => {
        const w = wall(s.zone, ms);
        const off = offsetAt(s.zone, ms);
        if (out.length && out.at(-1).off === off) return;
        out.push({ min: Math.round((ms - from) / MIN), clock: w.getUTCHours() * 60 + w.getUTCMinutes(), off, zone: s.zone, label: t.zoneLabel(ms), name: nameOf(s) });
      };
      for (const s of segments) {
        const a = Math.max(from, s.start);
        const b = Math.min(to, s.end);
        if (a >= b) continue;
        add(a, s);
        // The clocks change on the hour, at most twice a day.
        for (let h = Math.ceil(a / HOUR) * HOUR; h < b; h += HOUR) add(h, s);
      }
      return { from, to, len: Math.round((to - from) / MIN), parts: out.map(({ off, name, ...p }) => (out.some((o) => o.name !== name) ? { ...p, label: name } : p)) };
    },
    /** "Lisbon time" when the clock there isn't the one they are on now, else null. */
    zoneLabel(ms) {
      const s = at(ms);
      return offsetAt(s.zone, ms) === offsetAt(t.current.zone, ms) ? null : nameOf(s);
    },
    dayLabel: (ms) => new Date(ms).toLocaleDateString("en-US", { timeZone: at(ms).zone, weekday: "short", month: "short", day: "numeric", year: "numeric" }),
    timeLabel: (ms) => new Date(ms).toLocaleTimeString("en-US", { timeZone: at(ms).zone, hour: "numeric", minute: "2-digit" }),
    gmt: (ms) => gmt(at(ms).zone, ms),
  };
  return t;
}

/** The track for an AI that may not know where they are: this Mac's clock, and no places. */
export const flatTrack = (now = Date.now()) => line([{ start: -Infinity, end: Infinity, zone: systemZone(), place: null, by: [], sure: 0 }], systemZone(), now, false);

const kept = new WeakMap();
/**
 * The track for a store. Worked out again only when one of its sources changed.
 * only: a Set of source ids to work it out from, for an AI that may not read them all.
 */
export function trackOf(store, now = Date.now(), only = null) {
  const hour = Math.floor(now / (15 * MIN));
  const who = only ? [...only].sort().join() : "";
  if (!kept.has(store)) kept.set(store, new Map());
  const mine = kept.get(store);
  const hit = mine.get(who);
  if (hit?.hour === hour && Date.now() - hit.at < 5000 && store.prep("SELECT total_changes() n").get().n === hit.n) return hit.track;
  const sign = JSON.stringify([
    systemZone(),
    SOURCES.map((id) => store.source(id).enabled),
    store.prep(`SELECT source, COUNT(*) n, MAX(updated_at) u FROM items WHERE source IN (${SOURCES.map((s) => `'${s}'`).join(",")}) GROUP BY source`).all(),
  ]);
  const track = hit?.hour === hour && hit.sign === sign ? hit.track : build(store, now, only);
  if (mine.size > 20) mine.clear();
  mine.set(who, { track, sign, hour, at: Date.now(), n: store.prep("SELECT total_changes() n").get().n });
  return track;
}

/* ------------------------------------------------------ places and trips */

export const placeName = (s) => s.city || s.country || cityOfZone(s.zone);

/** Leaving in the small hours isn't another day there. */
const lastDay = (s, to) => dayIn(s.zone, Math.max(s.start, to === s.end ? to - 6 * HOUR : to));
/**
 * Where they stayed, newest first: [{ city, country, cc, zone, from, to, first, last, current, home }],
 * from and to in ms, first and last as days there. An hour somewhere on the way isn't a stay.
 */
export function stays(track, now = Date.now()) {
  const out = [];
  for (const s of track.segments) {
    if (s.start > now || (!s.by.length && s.start !== -Infinity && s.end !== Infinity)) continue;
    const to = Math.min(s.end, now);
    const current = s === track.current;
    if (!current && to - s.start < 5 * HOUR) continue;
    const last = out.at(-1);
    if (last && last.zone === s.zone && last.city === s.city) Object.assign(last, { to, last: lastDay(s, to), current });
    else if (s.by.length || current) out.push({ city: s.city, country: s.country, cc: s.cc, zone: s.zone, from: s.start, to, first: s.start === -Infinity ? null : dayIn(s.zone, s.start), last: lastDay(s, to), current, home: sameClock(s.zone, track.home, to), sure: s.sure, by: s.by });
  }
  return out.reverse();
}

/** Stretches in another zone or country, one per country in a row: { day, days, label, cc }. */
export function tripsOn(track, now = Date.now()) {
  const homeCc = countryOfZone(track.home);
  const out = [];
  for (const s of stays(track, now).reverse()) {
    if (s.first === null || (s.home && s.cc === homeCc)) {
      out.push(null);
      continue;
    }
    const prev = out.at(-1);
    const name = s.city || s.country;
    if (prev && prev.cc === s.cc) {
      if (name !== prev.names.at(-1)) prev.names.push(name);
      prev.last = s.last;
      prev.current = s.current;
    } else out.push({ cc: s.cc, names: [name], first: s.first, last: s.last, from: s.from, current: s.current });
  }
  return out
    .filter((t) => t && t.first !== t.last)
    .map((t) => {
      const names = [...new Set(t.names)];
      const label = names.length > 2 ? countryName(t.cc) || names[0] : names.join(" and ");
      return { id: `trip:${t.first}:${t.cc || names[0]}`, label, day: t.first, days: daysBetween(t.first, t.last) + 1, cc: t.cc, from: t.from, current: t.current };
    });
}

/** Where on the map a stretch was. A clock alone says that for a trip, but not for home. */
function spot(s, home) {
  const city = cityNamed(s.city || cityOfZone(s.zone), 0);
  // The middle of the city, not the street a photo was taken on.
  if (s.place) return city && distance(city, s.place) < NEARBY ? city : s.place;
  return sameClock(s.zone, home, s.start) ? null : city;
}
/**
 * Every place they stayed, most days first: [{ place, country, zone, lat, lon, days, home, visits: [{ from, to }] }],
 * visits newest first. moves are the hops between them, [index, index], each pair once.
 */
export function mapOf(track, now = Date.now()) {
  const spots = new Map();
  const moves = new Map();
  let last = null;
  for (const s of track.segments) {
    const from = s.start === -Infinity ? s.seen : s.start; // the first one began before anything is known
    const to = Math.min(s.end, now);
    if (from === null || from > now || (s !== track.current && to - from < 5 * HOUR)) continue;
    const at = spot(s, track.home);
    if (!at) continue;
    const name = placeName(s);
    const k = `${name} ${s.cc}`;
    const p = spots.get(k) || spots.set(k, { place: name, country: s.country, zone: s.zone, lat: at.lat, lon: at.lon, on: new Set(), home: false, visits: [] }).get(k);
    const [first, end] = [dayIn(s.zone, from), lastDay(s, to)];
    for (let d = first; d <= end; d = stepDay(d, 1)) p.on.add(d);
    p.home ||= sameClock(s.zone, track.home, to);
    const v = p.visits.at(-1);
    if (last === p && v) v.to = end;
    else p.visits.push({ from: first, to: end });
    if (last && last !== p) moves.set([last, p].map((x) => x.place).sort().join(" "), [last, p]);
    last = p;
  }
  const list = [...spots.values()].sort((a, b) => b.on.size - a.on.size);
  return { points: list.map(({ on, ...p }) => ({ ...p, days: on.size, visits: p.visits.reverse() })), moves: [...moves.values()].map((m) => m.map((x) => list.indexOf(x))) };
}
