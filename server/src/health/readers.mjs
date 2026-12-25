// Reads health files into the day collector. Apple's own export (zip or xml, often over a gigabyte, so
// it streams), and what iPhone export apps drop in a synced folder: JSON, CSV, or Health Auto Export's
// own sync files.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { run } from "../util.mjs";
import { metricOf, when } from "./days.mjs";

const attrs = (line) => Object.fromEntries([...line.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const words = (s) => String(s || "Workout").replace(/^HKWorkoutActivityType/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim();
const xml = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n));

/** Apple's Health export: Health app, profile picture, Export All Health Data. */
export async function readExport(file, into) {
  const zip = /\.zip$/i.test(file);
  let child = null;
  if (zip) child = spawn("/usr/bin/unzip", ["-p", file, "*.xml", "-x", "*cda*.xml"], { stdio: ["ignore", "pipe", "ignore"] });
  const input = child ? child.stdout : fs.createReadStream(file);
  const failed = new Promise((_, no) => (child || input).on("error", no));
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let isHealth = false;
  let w = null;
  let n = 0;
  await Promise.race([
    failed,
    (async () => {
      for await (const line of lines) {
        if (!isHealth && /<HealthData\b/.test(line)) isHealth = true;
        if (line.includes("<Record ")) {
          const metric = metricOf(/\btype="([^"]+)"/.exec(line)?.[1]);
          if (!metric) continue;
          const a = attrs(line);
          n++;
          if (metric === "sleep") into.sleep(a.startDate, a.endDate, a.value, xml(a.sourceName));
          else if (metric === "mindful") into.add(metric, a.startDate, (when(a.endDate)?.at - when(a.startDate)?.at) / 60_000, { source: xml(a.sourceName), end: a.endDate });
          else into.add(metric, a.startDate, Number(a.value), { unit: a.unit, source: xml(a.sourceName), end: a.endDate });
        } else if (line.includes("<Workout ")) {
          const a = attrs(line);
          const per = { s: 1 / 60, min: 1, hr: 60 }[a.durationUnit] ?? 1;
          w = { name: words(a.workoutActivityType), start: a.startDate, end: a.endDate, minutes: a.duration ? Number(a.duration) * per : null, kcal: Number(a.totalEnergyBurned) || null, km: a.totalDistance ? toKm(Number(a.totalDistance), a.totalDistanceUnit) : null, source: xml(a.sourceName) };
          n++;
          if (/\/>\s*$/.test(line)) into.workout(w), (w = null);
        } else if (w && line.includes("<WorkoutStatistics ")) {
          const a = attrs(line);
          if (/ActiveEnergyBurned/.test(a.type)) w.kcal = toKcal(Number(a.sum), a.unit) || w.kcal;
          else if (/Distance/.test(a.type)) w.km = toKm(Number(a.sum), a.unit) || w.km;
          else if (/HeartRate$/.test(a.type)) w.hr = Number(a.average) || null;
        } else if (w && line.includes("</Workout>")) into.workout(w), (w = null);
      }
    })(),
  ]);
  if (!isHealth) throw new Error("That file isn't a Health export. In the Health app, tap your picture, then Export All Health Data");
  return n;
}

const toKm = (v, unit) => (Number.isFinite(v) ? { mi: v * 1.609344, m: v / 1000 }[String(unit).toLowerCase()] ?? v : null);
const toKcal = (v, unit) => (Number.isFinite(v) ? (/^kj$/i.test(unit) ? v / 4.184 : v) : null);
const qty = (v) => (v && typeof v === "object" ? { n: Number(v.qty), unit: v.units } : { n: v == null || v === "" ? NaN : Number(v), unit: null });
const clock = (s) => {
  const t = when(s);
  return t ? new Date(t.wall).toISOString().slice(11, 16) : null;
};
const wake = (d) => when(d.sleepEnd || d.inBedEnd || d.date)?.day;

/** { data: { metrics, workouts } }, the shape Health Auto Export documents. */
export function readJson(json, into) {
  const data = json?.data || json || {};
  let n = 0;
  for (const m of data.metrics || []) {
    const metric = metricOf(m.name);
    if (!metric) continue;
    for (const d of m.data || []) {
      n++;
      if (metric === "sleep") {
        if (d.value !== undefined && (d.startDate || d.start)) into.sleep(d.startDate || d.start, d.endDate || d.end, d.value, d.source);
        else {
          const per = /^min/i.test(m.units) ? 1 : 60;
          const mins = (v) => (Number(v) || 0) * per;
          const staged = mins(d.core) + mins(d.deep) + mins(d.rem);
          into.night(wake(d), { asleep: mins(d.totalSleep) || staged || mins(d.asleep), inBed: mins(d.inBed), deep: mins(d.deep), rem: mins(d.rem), core: mins(d.core), awake: mins(d.awake), from: clock(d.sleepStart), to: clock(d.sleepEnd) });
        }
      } else into.add(metric, d.date || d.startDate || d.start, Number(d.qty ?? d.Avg ?? d.avg), { unit: d.units || m.units, source: d.source || "", end: d.endDate || d.end, min: Number(d.Min ?? d.min ?? NaN), max: Number(d.Max ?? d.max ?? NaN) });
    }
  }
  for (const w of data.workouts || []) {
    n++;
    const kcal = qty(w.activeEnergyBurned ?? w.activeEnergy);
    const km = qty(w.distance);
    const hr = qty(w.heartRate?.avg ?? w.avgHeartRate);
    into.workout({ id: w.id, name: words(w.name), start: w.start, end: w.end, minutes: w.start && w.end ? null : Number(w.duration) / 60 || null, kcal: toKcal(kcal.n, kcal.unit), km: toKm(km.n, km.unit), hr: hr.n || null, source: w.source });
  }
  return n;
}

export function csvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === ";" || c === "\t") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** One row per moment, one column per metric: "Step Count (count)", "Heart Rate [Avg] (bpm)", "Sleep Analysis [Total] (hr)". */
export function readCsv(text, into) {
  const [head, ...rows] = csvRows(String(text).replace(/^﻿/, ""));
  if (!head) return 0;
  const cols = head.map((h) => {
    const m = /^\s*([^[(]+?)\s*(?:\[([^\]]+)\])?\s*(?:\(([^)]*)\))?\s*$/.exec(h) || [null, h];
    return { name: m[1].trim(), part: (m[2] || "").toLowerCase(), unit: m[3] || "" };
  });
  const at = (re) => cols.findIndex((c) => re.test(c.name));
  const date = at(/^(date|date\/time|start|start date|timestamp)$/i);
  if (date < 0) return 0;
  const get = (r, i) => (i < 0 ? undefined : r[i]);
  const val = (r, i) => (i < 0 || !String(r[i] ?? "").trim() ? NaN : Number(String(r[i]).replace(/,(?=\d{3})/g, "")));
  const kind = at(/^(workout type|workout|activity|name)$/i);
  let n = 0;
  if (kind >= 0) {
    const end = at(/^(end|end date)$/i);
    const kcal = at(/^active energy/i);
    const km = at(/^distance/i);
    const hr = cols.findIndex((c) => /avg|average/i.test(`${c.name} ${c.part}`) && /heart rate/i.test(c.name));
    for (const r of rows) {
      n++;
      into.workout({ name: words(r[kind]), start: r[date], end: get(r, end), kcal: toKcal(val(r, kcal), cols[kcal]?.unit), km: toKm(val(r, km), cols[km]?.unit), hr: val(r, hr) || null });
    }
    return n;
  }
  const source = at(/^sources?$/i);
  const known = cols.map((c, i) => ({ ...c, i, metric: metricOf(c.name) })).filter((c) => c.metric && c.i !== date);
  for (const r of rows) {
    n++;
    const night = {};
    for (const c of known) {
      const v = val(r, c.i);
      if (!Number.isFinite(v)) continue;
      if (c.metric === "sleep") night[{ total: "total", asleep: "asleep", "in bed": "inBed", core: "core", rem: "rem", deep: "deep", awake: "awake" }[c.part] || "asleep"] = v * (/^min/i.test(c.unit) ? 1 : 60);
      else if (c.part === "min" || c.part === "max") continue;
      else {
        const side = (part) => val(r, known.find((k) => k.name === c.name && k.part === part)?.i ?? -1);
        into.add(c.metric, r[date], v, { unit: c.unit, source: get(r, source) || "", min: side("min"), max: side("max") });
      }
    }
    if (night.total || night.asleep || night.core) into.night(when(r[date])?.day, { ...night, asleep: night.total || (night.core || 0) + (night.deep || 0) + (night.rem || 0) || night.asleep });
  }
  return n;
}

/** Health Auto Export's own iCloud sync files: one metric, one day, squeezed with Apple's compression. */
export async function readHae(file, into) {
  const json = JSON.parse(await run("/usr/bin/compression_tool", ["-decode", "-i", file], { timeout: 30_000 }));
  const metric = metricOf(json.metric || path.basename(path.dirname(file)));
  let n = 0;
  for (const d of metric ? json.data || [] : []) {
    n++;
    const source = (d.sources || []).map((s) => s.name || s).join(", ");
    if (metric === "sleep") into.sleep(d.start, d.end, d.value ?? d.stage, source);
    else into.add(metric, d.start ?? d.date, Number(d.qty ?? d.avg ?? d.Avg), { unit: d.unit, source, end: d.end, min: Number(d.min ?? NaN), max: Number(d.max ?? NaN) });
  }
  return n;
}

export const FOLDER_FILE = /\.(json|csv|hae)$/i;
export async function readFile(file, into) {
  if (/\.hae$/i.test(file)) return readHae(file, into);
  const text = fs.readFileSync(file, "utf8");
  return /\.csv$/i.test(file) ? readCsv(text, into) : readJson(JSON.parse(text), into);
}
