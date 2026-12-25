// Clock math for any time zone. Everything else on this Mac's clock is in util.mjs.
import fs from "node:fs";
import { DAY } from "./util.mjs";

const MIN = 60_000;
const formats = new Map();
const format = (zone) => {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  return formats.get(zone);
};
export const isZone = (zone) => {
  try {
    return !!zone && !!format(zone);
  } catch {
    return false;
  }
};

function measure(zone, ms) {
  const p = {};
  for (const { type, value } of format(zone).formatToParts(ms)) p[type] = Number(value);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / MIN);
}
const days = new Map();
/** Minutes ahead of UTC in a zone at an instant. */
export function offsetAt(zone, ms) {
  const d = Math.floor(ms / DAY);
  const k = `${zone} ${d}`;
  let v = days.get(k);
  if (v === undefined) {
    const a = measure(zone, d * DAY);
    v = a === measure(zone, (d + 1) * DAY) ? a : null; // the clocks change that day
    if (days.size > 20_000) days.clear();
    days.set(k, v);
  }
  return v ?? measure(zone, ms);
}
/** Two names for the same clock, or two countries that share one. */
export const sameClock = (a, b, ms) => a === b || (offsetAt(a, ms) === offsetAt(b, ms) && offsetAt(a, ms + 182 * DAY) === offsetAt(b, ms + 182 * DAY));

/** A Date whose UTC fields read as the wall clock there. */
export const wall = (zone, ms) => new Date(ms + offsetAt(zone, ms) * MIN);
export const dayIn = (zone, ms) => wall(zone, ms).toISOString().slice(0, 10);
/** The day key n days later. */
export const stepDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The Monday of the week a day is in. */
export const monday = (day) => stepDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
/** When a day starts in a zone. */
export function midnightIn(zone, day) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const t = utc - offsetAt(zone, utc) * MIN;
  return utc - offsetAt(zone, t) * MIN;
}
/** "GMT+4", "GMT+5:30" */
export function gmt(zone, ms) {
  const o = offsetAt(zone, ms);
  const m = Math.abs(o) % 60;
  return `GMT${o < 0 ? "-" : "+"}${Math.floor(Math.abs(o) / 60)}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

/** The zone macOS is set to now. A running process can hold on to the one it started in. */
export function systemZone() {
  try {
    const z = /zoneinfo\/(.+)$/.exec(fs.readlinkSync("/etc/localtime"))?.[1];
    if (!process.env.TZ && isZone(z)) return z;
  } catch {}
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
