// What the health widgets and the AI tools say. Reads only what's kept on this Mac.
import { dayKey, fmtDuration } from "../util.mjs";
import { daysBetween, stepDay } from "../zone.mjs";

export const HEALTH = ["health"];
/** Steps that make a day count toward the streak. */
export const STEP_GOAL = 8000;

const lb = (kg) => Math.round((kg / 0.45359237) * 10) / 10;
const hm = (min) => fmtDuration(min * 60);

/** A day in plain lines, for search and for an AI. */
export function sayDay(d) {
  return [
    d.steps != null && `${d.steps.toLocaleString("en-US")} steps${d.km ? `, ${d.km} km` : ""}`,
    (d.exerciseMin || d.kcal) && [d.exerciseMin && `${d.exerciseMin} min exercise`, d.kcal && `${d.kcal} kcal active`].filter(Boolean).join(", "),
    d.sleep && `Slept ${hm(d.sleep.asleepMin)}${d.sleep.from ? `, ${d.sleep.from} to ${d.sleep.to}` : ""}${d.sleep.deepMin ? ` (deep ${hm(d.sleep.deepMin)}${d.sleep.remMin ? `, REM ${hm(d.sleep.remMin)}` : ""})` : ""}`,
    d.weightKg && `Weight ${d.weightKg} kg (${lb(d.weightKg)} lb)`,
    (d.restingHr || d.hrAvg) && [d.restingHr && `resting ${d.restingHr}`, d.hrAvg && `average ${d.hrAvg}`, d.hrMax && `highest ${d.hrMax}`].filter(Boolean).join(", ").replace(/^/, "Heart rate "),
    d.hrv && `Heart rate variability ${d.hrv} ms`,
    d.mindfulMin && `${d.mindfulMin} mindful minutes`,
  ].filter(Boolean);
}

const IN = HEALTH.map((s) => `'${s}'`).join(",");
/** This Mac's copy of each day first, then a paired Mac's. */
function metas(store, kind, from) {
  const seen = new Set();
  return store
    .prep(`SELECT ext_id, meta FROM items WHERE source IN (${IN}) AND kind = ? AND json_extract(meta, '$.day') >= ? ORDER BY device = ? DESC`)
    .all(kind, from, store.deviceId)
    .filter((r) => !seen.has(r.ext_id) && seen.add(r.ext_id))
    .map((r) => JSON.parse(r.meta))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}
export const healthDays = (store, from) => metas(store, "health-day", from);
export const workouts = (store, from) => metas(store, "workout", from);
const mean = (list) => (list.length ? Math.round(list.reduce((s, v) => s + v, 0) / list.length) : null);

/** The last n nights, empty ones included: { nights: [{ day, asleepMin, deepMin, remMin, from, to }], avg, before } or null. */
export function sleepNights(store, { now = Date.now(), n = 7 } = {}) {
  const today = dayKey(now);
  const by = new Map(healthDays(store, stepDay(today, -4 * n)).filter((d) => d.sleep).map((d) => [d.day, d.sleep]));
  const keys = Array.from({ length: n }, (_, i) => stepDay(today, i - n + 1));
  const nights = keys.map((day) => ({ day, ...(by.get(day) || { asleepMin: null }) }));
  if (!nights.some((x) => x.asleepMin)) return null;
  return { nights, avg: mean(nights.flatMap((x) => x.asleepMin || [])), before: mean(keys.flatMap((d) => by.get(stepDay(d, -n))?.asleepMin || [])) };
}

/** { days: [{ day, steps }], today, avg, goal, streak, best } or null. Today only helps the streak, it can't break it. */
export function steps(store, { now = Date.now(), n = 14, goal = STEP_GOAL } = {}) {
  const today = dayKey(now);
  const by = new Map(healthDays(store, stepDay(today, -400)).filter((d) => d.steps != null).map((d) => [d.day, d.steps]));
  const days = Array.from({ length: n }, (_, i) => stepDay(today, i - n + 1)).map((day) => ({ day, steps: by.get(day) ?? null }));
  if (!days.some((d) => d.steps != null)) return null;
  const hit = (day) => (by.get(day) || 0) >= goal;
  let streak = 0;
  for (let d = hit(today) ? today : stepDay(today, -1); hit(d); d = stepDay(d, -1)) streak++;
  let best = 0;
  let run = 0;
  let last = null;
  for (const day of [...by.keys()].sort()) {
    run = hit(day) ? (last && daysBetween(last, day) === 1 ? run + 1 : 1) : 0;
    last = day;
    best = Math.max(best, run);
  }
  return { days, today: by.get(today) ?? null, avg: mean(days.filter((d) => d.day !== today).flatMap((d) => d.steps ?? [])), goal, streak, best };
}

/** { points: [{ day, kg }], now, change } over the last n days, or null. One reading a day. */
export function weight(store, { now = Date.now(), n = 90 } = {}) {
  const points = healthDays(store, stepDay(dayKey(now), -n)).filter((d) => d.weightKg).map((d) => ({ day: d.day, kg: d.weightKg }));
  if (!points.length) return null;
  return { points, now: points.at(-1), change: points.length > 1 ? Math.round((points.at(-1).kg - points[0].kg) * 10) / 10 : null };
}

/** "11:42 PM" or "23:42" as minutes from midnight, before it as a negative number. Afternoon and evening are the night before. */
function clockMin(s) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP])?/i.exec(s || "");
  if (!m) return null;
  const min = (m[3] ? (m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0) : Number(m[1])) * 60 + Number(m[2]);
  return min >= 15 * 60 ? min - 1440 : min;
}

/**
 * Everything the Health widget draws, one entry a day for n days, empty ones included:
 * { current, today, days: [{ day, sleep: minutes, from, to, steps, kg, workouts: [{ name, minutes, km }] }],
 * goal, sleepAvg, stepsAvg, bed, wake, kgs: [{ day, kg }] }. from and to are minutes from midnight, negative
 * before it. The averages are the 28 days before the last one shown, and bed and wake their middle.
 * kgs is 90 days of weight. It ends today, or on the last day kept when that's older (an export is only
 * as new as the day it was made), and current says which. Null with nothing kept.
 */
export function health(store, { now = Date.now(), n = 14 } = {}) {
  const today = dayKey(now);
  const last = store.prep(`SELECT max(json_extract(meta, '$.day')) AS d FROM items WHERE source IN (${IN}) AND kind IN ('health-day', 'workout') AND json_extract(meta, '$.day') <= ?`).get(today)?.d;
  if (!last) return null;
  const current = daysBetween(last, today) <= 1;
  const end = current ? today : last;
  const from = stepDay(end, 1 - n);
  const all = healthDays(store, stepDay(end, -90)).filter((d) => d.day <= end);
  const by = new Map(all.map((d) => [d.day, d]));
  const done = workouts(store, from);
  const days = Array.from({ length: n }, (_, i) => stepDay(from, i)).map((day) => {
    const d = by.get(day);
    return {
      day,
      sleep: d?.sleep?.asleepMin ?? null,
      from: clockMin(d?.sleep?.from),
      to: clockMin(d?.sleep?.to),
      steps: d?.steps ?? null,
      kg: d?.weightKg ?? null,
      workouts: done.filter((w) => w.day === day).map(({ name, minutes, km }) => ({ name, minutes: minutes ?? null, km: km ?? null })),
    };
  });
  if (!days.some((d) => d.sleep != null || d.steps != null || d.kg != null || d.workouts.length)) return null;
  // Today isn't over, so it doesn't count toward a usual day.
  const usual = all.filter((d) => d.day !== today && d.day > stepDay(end, -29));
  const middle = (key) => {
    const list = usual.map((d) => clockMin(d.sleep?.[key])).filter((v) => v !== null).sort((a, b) => a - b);
    return list.length ? list[list.length >> 1] : null;
  };
  return {
    current,
    today,
    days,
    goal: STEP_GOAL,
    sleepAvg: mean(usual.flatMap((d) => d.sleep?.asleepMin ?? [])),
    stepsAvg: mean(usual.flatMap((d) => d.steps ?? [])),
    bed: middle("from"),
    wake: middle("to"),
    kgs: all.filter((d) => d.weightKg).map((d) => ({ day: d.day, kg: d.weightKg })),
  };
}
