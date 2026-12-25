// Health data in, one record a day out. Every reader (Apple's export, a synced folder) calls the same
// few methods, so a day looks the same wherever it came from. Days are the ones on the clock where
// they were: exports write the local time, and that's the part kept.
const MIN = 60_000;
const LB = 0.45359237;
const MI = 1.609344;

/** What each kind of reading is called, in Apple's export and in the apps that sync it. */
const METRIC = {
  stepcount: "steps", steps: "steps",
  distancewalkingrunning: "km", walkingrunningdistance: "km",
  activeenergyburned: "kcal", activeenergy: "kcal",
  appleexercisetime: "exercise", exercisetime: "exercise", exerciseminutes: "exercise",
  heartrate: "hr", restingheartrate: "restingHr",
  heartratevariabilitysdnn: "hrv", heartratevariability: "hrv",
  bodymass: "weight", weightbodymass: "weight", weight: "weight", bodyweight: "weight",
  mindfulsession: "mindful", mindfulminutes: "mindful", mindfulness: "mindful",
  sleepanalysis: "sleep",
};
export const metricOf = (name) => METRIC[String(name || "").replace(/^HK(Quantity|Category)TypeIdentifier/, "").toLowerCase().replace(/[^a-z]/g, "")] || null;
const SUMS = new Set(["steps", "km", "kcal", "exercise", "mindful"]);

/** "2024-02-06 14:30:00 -0800" or ISO → { at, wall, day }. wall is the clock's reading, as if it were UTC. */
export function when(s) {
  if (s == null || s === "") return null;
  if (typeof s === "number") {
    // Seconds since 2001, this Mac's clock.
    const at = (s + 978_307_200) * 1000;
    const wall = at - new Date(at).getTimezoneOffset() * MIN;
    return { at, wall, day: new Date(wall).toISOString().slice(0, 10) };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AP]M)?\s*(Z|[+-]\d{2}:?\d{2})?)?/i.exec(String(s).trim());
  if (!m) return null;
  const hour = m[7] ? (Number(m[4]) % 12) + (/p/i.test(m[7]) ? 12 : 0) : Number(m[4] || 0);
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], hour, +(m[5] || 0), +(m[6] || 0));
  const z = /([+-])(\d{2}):?(\d{2})/.exec(m[8] || "");
  const at = z ? wall - (z[1] === "-" ? -1 : 1) * (+z[2] * 60 + +z[3]) * MIN : m[8] ? wall : new Date(+m[1], +m[2] - 1, +m[3], hour, +(m[5] || 0), +(m[6] || 0)).getTime();
  return { at, wall, day: `${m[1]}-${m[2]}-${m[3]}` };
}
const dayOf = (wall) => new Date(wall).toISOString().slice(0, 10);
/** Going to bed at 10 PM belongs to the day they wake up. */
const nightOf = (wall) => dayOf(wall + 6 * 60 * MIN);

const convert = (metric, qty, unit) => {
  const u = String(unit || "").toLowerCase();
  if (metric === "km") return u === "mi" ? qty * MI : u === "m" ? qty / 1000 : u === "ft" ? qty * 0.0003048 : qty;
  if (metric === "kcal") return u === "kj" ? qty / 4.184 : u === "cal" && qty > 20_000 ? qty / 1000 : qty;
  if (metric === "weight") return /^lbs?$/.test(u) ? qty * LB : u === "st" ? qty * 6.35029 : u === "g" ? qty / 1000 : qty;
  if (metric === "exercise" || metric === "mindful") return /^(s|sec)$/.test(u) ? qty / 60 : /^(h|hr)$/.test(u) ? qty * 60 : qty;
  return qty;
};

const STAGE = (v) => {
  const s = String(v ?? "").replace(/^HKCategoryValueSleepAnalysis/, "").toLowerCase();
  return /inbed|in bed/.test(s) ? "inBed" : /awake/.test(s) ? "awake" : /deep/.test(s) ? "deep" : /rem/.test(s) ? "rem" : /core/.test(s) ? "core" : /asleep|unspecified/.test(s) ? "asleep" : null;
};
/** Minutes covered by these stretches, counting an overlap once. */
function covered(list) {
  let sum = 0;
  let end = -Infinity;
  for (const [a, b] of list.sort((x, y) => x[0] - y[0])) {
    if (b > end) sum += b - Math.max(a, end);
    end = Math.max(end, b);
  }
  return sum / MIN;
}

export function collector() {
  const days = new Map(); // day -> metric -> source -> value
  const nights = new Map(); // day -> source -> [{ stage, a, b }]
  const summed = new Map(); // day -> a night that came already added up
  const workouts = new Map();
  const slot = (day, metric, source, make) => {
    const d = days.get(day) || days.set(day, {}).get(day);
    const m = (d[metric] ||= new Map());
    return m.get(source) || m.set(source, make()).get(source);
  };

  const self = {
    /** One reading. min, max and n come with averages that were already added up. */
    add(metric, start, qty, { unit, source = "", end = null, min, max } = {}) {
      const t = when(start);
      if (!metric || !t || !Number.isFinite(qty)) return;
      const v = convert(metric, qty, unit);
      if (SUMS.has(metric)) {
        const s = slot(t.day, metric, source, () => ({ sum: 0, seen: new Set() }));
        // The same reading in two overlapping files counts once.
        const key = `${t.at} ${end ?? ""} ${v}`;
        if (!s.seen.has(key)) s.seen.add(key), (s.sum += v);
      } else {
        const s = slot(t.day, metric, metric === "hr" ? "" : source, () => ({ sum: 0, n: 0, min: Infinity, max: -Infinity, last: null, at: 0 }));
        s.sum += v;
        s.n++;
        s.min = Math.min(s.min, Number.isFinite(min) ? min : v);
        s.max = Math.max(s.max, Number.isFinite(max) ? max : v);
        if (t.at >= s.at) (s.at = t.at), (s.last = v);
      }
    },
    /** One stretch of sleep at one stage. */
    sleep(start, end, value, source = "") {
      const a = when(start);
      const b = when(end);
      const stage = STAGE(value);
      if (!a || !b || !stage || b.wall <= a.wall || b.wall - a.wall > 24 * 60 * MIN) return;
      const day = nightOf(b.wall);
      const n = nights.get(day) || nights.set(day, new Map()).get(day);
      (n.get(source) || n.set(source, []).get(source)).push({ stage, a: a.wall, b: b.wall });
    },
    /** A night an app already added up, in minutes. */
    night(day, n) {
      if (day && n.asleep > 0 && !(summed.get(day)?.asleep > n.asleep)) summed.set(day, n);
    },
    workout({ id, name, start, end, minutes, kcal, km, hr, source }) {
      const a = when(start);
      if (!a || !name) return;
      const b = when(end);
      const min = minutes ?? (b ? (b.at - a.at) / MIN : null);
      const key = `${new Date(a.at).toISOString().slice(0, 16)} ${name}`;
      workouts.set(key, { ext_id: `workout:${key.replaceAll(" ", ":")}`, day: a.day, ts: a.at, end: b?.at || null, name, minutes: min ? Math.round(min) : null, kcal: kcal ? Math.round(kcal) : null, km: km ? Math.round(km * 100) / 100 : null, hr: hr ? Math.round(hr) : null, source: source || null });
    },

    /** [{ day, steps, km, kcal, exerciseMin, hrAvg, hrMin, hrMax, restingHr, hrv, weightKg, mindfulMin, sleep }] and the workouts. */
    done() {
      const out = [];
      for (const day of [...new Set([...days.keys(), ...nights.keys(), ...summed.keys()])].sort()) {
        const d = days.get(day) || {};
        // A phone and a watch both count the same walk, so the one that counted most speaks for the day.
        const most = (m) => (d[m] ? Math.max(...[...d[m].values()].map((s) => s.sum)) : null);
        const one = (m, pick) => {
          const s = d[m] && [...d[m].values()].sort((a, b) => b.at - a.at)[0];
          return s ? pick(s) : null;
        };
        const r = (v, k = 1) => (v == null ? undefined : Math.round(v * k) / k);
        const rec = {
          day,
          steps: r(most("steps")),
          km: r(most("km"), 100),
          kcal: r(most("kcal")),
          exerciseMin: r(most("exercise")),
          mindfulMin: r(most("mindful"), 10),
          hrAvg: r(one("hr", (s) => s.sum / s.n)),
          hrMin: r(one("hr", (s) => s.min)),
          hrMax: r(one("hr", (s) => s.max)),
          restingHr: r(one("restingHr", (s) => s.last)),
          hrv: r(one("hrv", (s) => s.sum / s.n)),
          weightKg: r(one("weight", (s) => s.last), 100),
          sleep: sleepOf(nights.get(day), summed.get(day)),
        };
        for (const k of Object.keys(rec)) if (rec[k] === undefined || rec[k] === null) delete rec[k];
        if (Object.keys(rec).length > 1) out.push(rec);
      }
      return { days: out, workouts: [...workouts.values()] };
    },
  };
  return self;
}

/** The night from the source that saw the most sleep: { asleepMin, inBedMin, deepMin, remMin, coreMin, awakeMin, from, to } (from and to as "23:10"). */
function sleepOf(sources, summed) {
  let best = null;
  for (const list of sources?.values() || []) {
    const of = (...stages) => list.filter((s) => stages.includes(s.stage)).map((s) => [s.a, s.b]);
    const asleep = of("asleep", "core", "deep", "rem");
    const min = covered(asleep);
    if (min <= 0 || (best && best.asleepMin >= min)) continue;
    const clock = (wall) => new Date(wall).toISOString().slice(11, 16);
    const staged = of("core", "deep", "rem").length > 0;
    best = {
      asleepMin: Math.round(min),
      inBedMin: Math.round(covered(of("inBed", "asleep", "core", "deep", "rem", "awake"))),
      ...(staged && { deepMin: Math.round(covered(of("deep"))), remMin: Math.round(covered(of("rem"))), coreMin: Math.round(covered(of("core"))), awakeMin: Math.round(covered(of("awake"))) }),
      from: clock(Math.min(...asleep.map((x) => x[0]))),
      to: clock(Math.max(...asleep.map((x) => x[1]))),
    };
  }
  if (summed && !(best?.asleepMin >= summed.asleep)) {
    const r = (v) => (v > 0 ? Math.round(v) : undefined);
    best = JSON.parse(JSON.stringify({ asleepMin: r(summed.asleep), inBedMin: r(Math.max(summed.inBed || 0, summed.asleep)), deepMin: r(summed.deep), remMin: r(summed.rem), coreMin: r(summed.core), awakeMin: r(summed.awake), from: summed.from || undefined, to: summed.to || undefined }));
  }
  return best;
}
