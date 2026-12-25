// Health data that left the iPhone on purpose: Apple's own export, or a folder an export app keeps in
// sync. There is no way to ask Apple Health on a Mac, so nothing here talks to the phone.
import fs from "node:fs";
import path from "node:path";
import { roots } from "../folders.mjs";
import { collector } from "../health/days.mjs";
import { FOLDER_FILE, readExport, readFile } from "../health/readers.mjs";
import { sayDay } from "../health/summary.mjs";
import { HOME, dayLabel, probe, walk } from "../util.mjs";
import { mtime, upsertChunked } from "./_common.mjs";

const MAX_FILE = 200 * 1024 * 1024;
const MAX_FILES = 20_000;
const AUTO_EXPORT = "Library/Mobile Documents/iCloud~com~ifunography~HealthExport/Documents";

const noon = (day) => new Date(`${day}T12:00:00`).getTime();
/** A whole day has no hour. Noon in UTC is the same day nearly anywhere they go. */
const dayTime = (day) => Date.parse(`${day}T12:00:00Z`);
const ADDS_UP = ["steps", "km", "kcal", "exerciseMin", "mindfulMin"];
/** A day read twice, once half way through. Totals only grow, the rest takes the newer reading. */
export function mergeDay(old, now) {
  const out = { ...old, ...now };
  for (const k of ADDS_UP) if (old?.[k] != null && now[k] != null) out[k] = Math.max(old[k], now[k]);
  if (old?.sleep && now.sleep && old.sleep.asleepMin > now.sleep.asleepMin) out.sleep = old.sleep;
  return out;
}

export default {
  id: "health",
  name: "Apple Health",
  catalog: "applehealth",
  kind: "Health",
  unit: "days",
  sensitive: true,
  private: true,
  setup: "health",
  order: 31,
  minInterval: 30,
  timeout: 60 * 60_000,
  window: 3650,
  reads: ["Steps, distance, exercise, and active energy by day", "Sleep, workouts, weight, heart rate, and mindful minutes", "Only the export or folder you pick"],
  never: ["Never talks to your iPhone or iCloud account", "Medical records and other vitals stay out", "Never read by background AI. Only an AI you connect can ask"],

  /** Places worth offering before anything is picked. */
  suggest() {
    const dir = path.join(HOME, AUTO_EXPORT);
    return probe(dir) === "ok" ? [{ kind: "folder", path: dir, name: "Health Auto Export in iCloud" }] : [];
  },

  async detect(ctx) {
    const dirs = roots(ctx.config);
    const file = ctx.config?.path;
    if (!dirs.length && !file) return { state: "needs_setup", detail: "Add a Health export or a synced folder" };
    const states = [...dirs, ...(file ? [file] : [])].map(probe);
    if (states.includes("ok")) return { state: "available", detail: [file && "Health export", dirs.length && `${dirs.length} folder${dirs.length === 1 ? "" : "s"}`].filter(Boolean).join(", ") };
    if (states.includes("denied")) return { state: "needs_permission", detail: "Needs Full Disk Access" };
    // The export was read once. Nothing is lost when the download is thrown away.
    if (file && ctx.cursor?.export?.path === file) return { state: "available", detail: "Health export" };
    return { state: "needs_setup", detail: "That export or folder is gone. Pick it again" };
  },

  async sync(ctx) {
    const cur = ctx.cursor || {};
    const file = ctx.config?.path;
    let exported = cur.export || null;
    if (file && probe(file) === "ok" && !(exported?.path === file && exported.at === mtime(file))) {
      const into = collector();
      const n = await readExport(file, into);
      save(ctx, into.done());
      exported = { path: file, at: mtime(file) };
      ctx.setCursor({ ...cur, export: exported });
      ctx.log(`${n} readings from the export`);
    }

    const was = cur.files || {};
    const files = {};
    const changed = [];
    let unread = 0;
    for (const root of roots(ctx.config))
      for (const f of probe(root) === "ok" ? walk(root, { filter: (p) => FOLDER_FILE.test(p), maxDepth: 8, maxFiles: MAX_FILES }) : []) {
        let st;
        try {
          st = fs.statSync(f);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE) continue;
        if (was[f]?.at === st.mtimeMs) files[f] = was[f];
        else changed.push({ f, at: st.mtimeMs });
      }
    if (changed.length) {
      // A day can be spread over files, so everything that shares a day with a changed file is read with it.
      const one = async (f, into) => {
        try {
          await readFile(f, into);
          return true;
        } catch {
          unread++; // still in iCloud, half written, or some other app's file
          return false;
        }
      };
      const touched = new Set();
      const all = collector();
      for (const c of changed) {
        const own = collector();
        if (!(await one(c.f, own))) continue;
        const { days, workouts } = own.done();
        const list = [...new Set([...days.map((d) => d.day), ...workouts.map((w) => w.day)])].sort();
        files[c.f] = { at: c.at, days: list.length ? [list[0], list.at(-1)] : null };
        for (const d of list) touched.add(d);
        await one(c.f, all);
      }
      const fresh = new Set(changed.map((c) => c.f));
      const span = [...touched].sort();
      for (const [f, { days }] of Object.entries(files)) if (!fresh.has(f) && days && span.length && days[0] <= span.at(-1) && days[1] >= span[0]) await one(f, all);
      const { days, workouts } = all.done();
      save(ctx, { days: days.filter((d) => touched.has(d.day)), workouts });
    }
    ctx.setCursor({ export: exported, files });
    ctx.log(`${changed.length} new files${unread ? `, ${unread} not readable yet` : ""}`);
  },
};

function save(ctx, { days, workouts }) {
  const old = ctx.store.prep("SELECT meta FROM items WHERE source = ? AND device = ? AND ext_id = ?");
  const now = Date.now();
  upsertChunked(ctx, days.map((d) => {
    const was = old.get(ctx.id, ctx.store.deviceId, `day:${d.day}`);
    const meta = mergeDay(was ? JSON.parse(was.meta) : null, d);
    return { ext_id: `day:${d.day}`, kind: "health-day", title: `Health, ${dayLabel(noon(d.day))}`, body: sayDay(meta).join("\n"), ts: Math.min(dayTime(d.day), now), people: [], meta };
  }));
  upsertChunked(ctx, workouts.map(({ ext_id, ts, ...w }) => ({ ext_id, kind: "workout", title: w.name, body: [w.minutes && `${w.minutes} min`, w.km && `${w.km} km`, w.kcal && `${w.kcal} kcal`, w.hr && `${w.hr} bpm average`].filter(Boolean).join(" · "), ts, people: [], meta: w })));
}
