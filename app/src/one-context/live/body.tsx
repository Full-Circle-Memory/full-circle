// Health on one chart: sleep, steps, weight and workouts over the same two weeks.
import type { ReactNode } from "react";
import { RiBasketballFill, RiBoxingFill, RiFootballFill, RiHeartPulseFill, RiMentalHealthFill, RiRidingFill, RiRunFill, RiWalkFill, RiWaterFlashFill } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { num } from "./api";
import { Fed, type Props } from "./fed";
import { clockName, fmt, hours, local, plural } from "./format";
import { AXIS, Fact, Legend, line, Plot, Reading, runs, useRead, useSize, Views, type Key } from "./panel";
import { useView } from "./param";

interface Day {
  day: string;
  sleep: number | null;
  /** Bedtime and waking, in minutes from midnight. Before it is negative. */
  from: number | null;
  to: number | null;
  steps: number | null;
  kg: number | null;
  workouts: { name: string; minutes: number | null; km: number | null }[];
}
/** From server/src/health/summary.mjs. current: the days end today, not on an older export's last day. */
interface Health {
  current: boolean;
  today: string;
  days: Day[];
  goal: number;
  sleepAvg: number | null;
  stepsAvg: number | null;
  bed: number | null;
  wake: number | null;
  kgs: { day: string; kg: number }[];
}

const US = /-US$/.test(navigator.language);
const distance = (km: number) => (US ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`);
const weighs = (kg: number) => (US ? `${(kg * 2.20462).toFixed(1)} lb` : `${kg.toFixed(1)} kg`);
/** Remix has no dumbbell. */
const Dumbbell = ({ size, ...rest }: { size?: number | string; x?: number; y?: number; className?: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} {...rest}>
    <path d="M5 4h4v16H5zM15 4h4v16h-4zM1 8h3v8H1zM20 8h3v8h-3zM9 10h6v4H9z" />
  </svg>
);
const ICONS: [RegExp, typeof RiRunFill | typeof Dumbbell][] = [
  [/run|jog/i, RiRunFill],
  [/walk|hik/i, RiWalkFill],
  [/cycl|bik|ride|riding|spin/i, RiRidingFill],
  [/swim|row|paddl|surf|water/i, RiWaterFlashFill],
  [/basketball/i, RiBasketballFill],
  [/soccer|football/i, RiFootballFill],
  [/box|martial/i, RiBoxingFill],
  [/yoga|pilates|mind|stretch|flex/i, RiMentalHealthFill],
  [/strength|weight|lift|core/i, Dumbbell],
];
const iconOf = (name: string) => ICONS.find(([is]) => is.test(name))?.[1] || RiHeartPulseFill;

const VIEWS = ["all", "sleep", "activity", "weight"] as const;
const NAMES = { all: "Together", sleep: "Sleep", activity: "Activity", weight: "Weight" };

export function BodyCard({ st, tip }: Props) {
  return (
    <Fed<Health> st={st} tip={tip} id="health" title="Health" path="body" height={400} hint="Sleep counts on the day you woke up. Usual is your average over the 4 weeks before." invite="Connect Apple Health and your sleep, steps, weight and workouts show up here." empty="Your Health folder has no days in it yet. Sync it from your iPhone, or pick another export.">
      {(d) => <Body {...d} />}
    </Fed>
  );
}

function Body(d: Health) {
  const has = VIEWS.filter((v) => (v === "sleep" ? d.days.some((x) => x.from !== null && x.to !== null) : v === "activity" ? d.days.some((x) => x.steps !== null || x.workouts.length) : v === "weight" ? d.kgs.length > 1 : true));
  const [view, pick] = useView("health", has);
  const Shown = { all: Together, sleep: Sleep, activity: Activity, weight: Weight }[view];
  return (
    <>
      <Views label="What Health shows" value={view} onChange={pick} options={has.map((v) => [v, NAMES[v]])}>
        <Said {...d} view={view} />
      </Views>
      <Shown {...d} />
    </>
  );
}

const mean = (list: number[]) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
/** The top line: the newest number in the view, next to what's normal. */
function Said({ view, current, today, days, goal, sleepAvg, stepsAvg, bed, wake, kgs }: Health & { view: (typeof VIEWS)[number] }) {
  const end = days.at(-1)!;
  const day = (d: string) => fmt(d, { month: "short", day: "numeric" });
  if (view === "weight") {
    const by = kgs.at(-1)!.kg - kgs[0].kg;
    return (
      <Fact big n={weighs(kgs.at(-1)!.kg)}>
        {Math.abs(by) < 0.05 ? "the same as" : `${by > 0 ? "up" : "down"} ${weighs(Math.abs(by))} since`} {day(kgs[0].day)}
      </Fact>
    );
  }
  if (view === "sleep" && sleepAvg !== null)
    return (
      <Fact big n={hours(sleepAvg)}>
        on a usual night{bed !== null && wake !== null && `, ${clockName(bed)} to ${clockName(wake)}`}
      </Fact>
    );
  if (view === "activity" && stepsAvg !== null) {
    const over = days.filter((d) => (d.steps || 0) >= goal).length;
    return (
      <Fact big n={num(stepsAvg)}>
        steps on a usual day, past {num(goal)} on {over} of the last {days.length}
      </Fact>
    );
  }
  if (current && end.day === today && end.sleep) {
    const off = sleepAvg === null ? 0 : Math.round(end.sleep - sleepAvg);
    return (
      <Fact big n={hours(end.sleep)}>
        asleep last night{sleepAvg !== null && (Math.abs(off) < 5 ? ", the same as usual" : `, ${hours(Math.abs(off))} ${off < 0 ? "less" : "more"} than usual`)}
      </Fact>
    );
  }
  const last = days.findLast((d) => d.sleep) || days.findLast((d) => d.steps !== null);
  if (last)
    return (
      <Fact big n={last.sleep ? hours(last.sleep) : num(last.steps!)}>
        {last.sleep ? "asleep" : "steps"} on {day(last.day)}
      </Fact>
    );
  const done = days.flatMap((d) => d.workouts).length;
  return done ? <Fact big n={num(done)}>{done === 1 ? "workout" : "workouts"} in two weeks</Fact> : null;
}

const MARK = 18;
const SLEEP = "bg-data-1";
const STEPS = "bg-data-2";
const WEIGHT = "bg-text-tertiary";
const LEFT = 48;

/** Two weeks, a column a day, with the workouts under the line. draw gets where each day sits. */
function Days({ days, today, height, right = 0, label, sleep, children }: { days: Day[]; today: string; height: number; right?: number; label: string; sleep?: boolean; children: (p: { x: number[]; w: number; bw: number }) => ReactNode }) {
  const [ref, { w }] = useSize();
  const gutter = w > 560 ? right : 0;
  const slot = (w - LEFT - gutter) / days.length;
  const x = days.map((_, i) => LEFT + slot * (i + 0.5));
  const { at, bind } = useRead(x, ref);
  const stack = sleep ? 0 : Math.min(2, Math.max(0, ...days.map((d) => d.workouts.length)));
  const H = height + stack * (MARK + 3) + (stack ? 6 : 0) + 22;
  const seen = at === null ? null : days[at];
  return (
    <div ref={ref} className="relative mt-3" style={{ height: H }}>
      {w > 0 && (
        <Plot w={w} h={H} bind={bind} label={label}>
          {at !== null && <rect x={x[at] - slot / 2} width={slot} y={0} height={H} rx={6} className="fill-text-primary" opacity={0.06} />}
          {children({ x, w: w - gutter, bw: Math.min(20, slot - 8) })}
          {stack > 0 &&
            days.map((d, i) =>
              d.workouts.slice(0, 2).map((o, k) => {
                const Icon = iconOf(o.name);
                return (
                  <g key={`${d.day} ${k}`} transform={`translate(${x[i] - MARK / 2} ${height + 6 + k * (MARK + 3)})`}>
                    <rect width={MARK} height={MARK} rx={5} className="fill-text-primary" />
                    <Icon x={3} y={3} size={MARK - 6} className="fill-background-secondary-default" />
                  </g>
                );
              }),
            )}
          {days.map((d, i) => {
            const last = i === days.length - 1;
            return (
              <text key={d.day} x={x[i]} y={H - 5} textAnchor="middle" className={cx("text-[11px]", last ? "fill-text-primary" : "fill-text-tertiary")}>
                {last && d.day === today && slot > 34 ? "Today" : fmt(d.day, slot > 34 ? { weekday: "short" } : { weekday: "narrow" })}
              </text>
            );
          })}
        </Plot>
      )}
      {seen && at !== null && (
        <Reading
          x={x[at]}
          width={w}
          gap={slot / 2 + 6}
          title={fmt(seen.day, { weekday: "long", month: "short", day: "numeric" })}
          rows={[
            ...(seen.sleep ? [{ name: "Asleep", value: hours(seen.sleep), mark: SLEEP }] : []),
            ...(sleep && seen.from !== null && seen.to !== null ? [{ name: `${clockName(seen.from)} to ${clockName(seen.to)}` }] : []),
            ...(!sleep && seen.steps != null ? [{ name: "Steps", value: num(seen.steps), mark: STEPS }] : []),
            ...(!sleep && seen.kg != null ? [{ name: "Weight", value: weighs(seen.kg), mark: WEIGHT }] : []),
            ...(sleep ? [] : seen.workouts.map((o) => ({ name: o.name, value: [o.km && distance(o.km), o.minutes && hours(o.minutes)].filter(Boolean).join(", "), mark: "bg-text-primary" }))),
            ...(seen.sleep || (!sleep && (seen.steps != null || seen.kg != null || seen.workouts.length)) ? [] : [{ name: "Nothing kept for this day" }]),
          ]}
        />
      )}
    </div>
  );
}
/** A column with a round top, sitting on the floor. */
const column = (x: number, y: number, bw: number, floor: number) => `M${x - bw / 2} ${floor}V${Math.min(floor - 4, y) + 4}q0-4 4-4h${bw - 8}q4 0 4 4V${floor}z`;
const Usual = ({ y, w, name = "Usual" }: { y: number; w: number; name?: string }) => (
  <>
    <line x1={LEFT} x2={w} y1={y} y2={y} className="stroke-text-secondary" strokeDasharray="3 4" />
    <text x={0} y={y + 4} className="fill-text-secondary text-[11px]">
      {name}
    </text>
  </>
);

const BAND = 56; // room above the bars for the weight line
const TALL = 236;
/**
 * Everything on one picture. Hours and steps don't share a unit, so each is drawn against its own usual:
 * the dashed line is a normal night and a normal day, and twice as high is twice as much.
 */
function Together({ days, today, sleepAvg, stepsAvg }: Health) {
  const usual = { sleep: sleepAvg ?? mean(days.flatMap((d) => d.sleep ?? [])), steps: stepsAvg ?? mean(days.flatMap((d) => d.steps ?? [])) };
  const part = (d: Day, k: "sleep" | "steps") => (d[k] === null || !usual[k] ? null : d[k] / usual[k]);
  const weighed = days.filter((d) => d.kg !== null);
  const top = weighed.length ? BAND : 8;
  const most = Math.min(2.5, Math.max(1.3, ...days.flatMap((d) => [part(d, "sleep") ?? 0, part(d, "steps") ?? 0])));
  const y = (v: number) => TALL - (Math.min(most, v) / most) * (TALL - top);
  const kgs = weighed.map((d) => d.kg!);
  const mid = (Math.min(...kgs) + Math.max(...kgs)) / 2;
  // At least 2 kg from top to bottom, so a normal wobble looks like one.
  const span = Math.max(2, Math.max(...kgs) - Math.min(...kgs));
  const scale = (kg: number) => BAND / 2 - 2 - ((kg - mid) / span) * (BAND - 24);
  // Today still has steps to come, so the way to it is dotted.
  const ongoing = days.at(-1)!.day === today;
  const last = (k: "sleep" | "steps") => days.findLast((d) => d[k] !== null);
  const [sleep, steps] = [last("sleep"), last("steps")];
  // What each one is, written where it ends. Two that end close together are pushed apart.
  const ends = [
    sleep && { name: "Sleep", value: hours(sleep.sleep!), y: y(part(sleep, "sleep") ?? 0) },
    steps && { name: steps.day === today ? "Steps so far" : "Steps", value: num(steps.steps!), y: y(part(steps, "steps") ?? 0) },
    weighed.length > 0 && { name: "Weight", value: weighs(kgs.at(-1)!), y: scale(kgs.at(-1)!) },
  ]
    .filter((e) => !!e)
    .sort((a, b) => a.y - b.y);
  ends.forEach((e, i) => (e.y = Math.max(e.y, i ? ends[i - 1].y + 34 : 12)));
  for (let i = ends.length - 1, floor = TALL - 16; i >= 0; i--) floor = (ends[i].y = Math.min(ends[i].y, floor)) - 34;
  return (
    <>
      <Legend
        keys={[
          usual.sleep !== null && { name: "Sleep", note: `usually ${hours(usual.sleep)}`, mark: SLEEP },
          usual.steps !== null && { name: "Steps", note: `usually ${num(Math.round(usual.steps))}`, mark: STEPS, line: true },
          weighed.length > 0 && { name: "Weight", mark: WEIGHT, line: true },
          days.some((d) => d.workouts.length) && { name: "Workout", mark: "bg-text-primary" },
        ].filter((k): k is Key => !!k)}
      />
      <Days days={days} today={today} height={TALL} right={76} label="Two weeks of sleep, steps, weight and workouts.">
        {({ x, w, bw }) => (
          <>
            <line x1={LEFT} x2={w} y1={TALL + 0.5} y2={TALL + 0.5} className="stroke-text-tertiary" />
            {days.map((d, i) => {
              const v = part(d, "sleep");
              return v && <path key={d.day} d={column(x[i], y(v), bw, TALL)} className="fill-data-1" />;
            })}
            {(usual.sleep !== null || usual.steps !== null) && <Usual y={y(1)} w={w} />}
            {(() => {
              const walk = runs(
                days.map((d, i) => {
                  const v = part(d, "steps");
                  return v === null ? null : ([x[i], y(v)] as [number, number]);
                }),
              );
              return (
                <g fill="none" strokeLinejoin="round" strokeLinecap="round">
                  {walk.map((r) => (
                    <g key={r[0][0]}>
                      <path d={line(r)} className="stroke-background-secondary-default" strokeWidth={6} />
                      <path d={line(r.filter(([cx0]) => !ongoing || cx0 !== x.at(-1)))} className="stroke-data-2" strokeWidth={2.5} />
                      {ongoing && r.length > 1 && r.at(-1)![0] === x.at(-1) && <path d={line(r.slice(-2))} className="stroke-data-2" strokeWidth={2.5} strokeDasharray="1 6" />}
                    </g>
                  ))}
                  {walk.flat().map(([cx0, cy]) => (
                    <circle key={cx0} cx={cx0} cy={cy} r={4} className="fill-data-2 stroke-background-secondary-default" strokeWidth={2} />
                  ))}
                </g>
              );
            })()}
            {weighed.length > 0 && (
              <g className="text-text-tertiary">
                {/* Nobody steps on a scale every day, so this goes from one reading to the next. */}
                <path d={line(days.flatMap((d, i) => (d.kg === null ? [] : [[x[i], scale(d.kg)] as [number, number]])))} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
                {days.map((d, i) => d.kg !== null && <circle key={d.day} cx={x[i]} cy={scale(d.kg)} r={2.5} fill="currentColor" />)}
              </g>
            )}
            {w > 560 - 76 &&
              ends.map((e) => (
                <text key={e.name} x={w + 10} y={e.y - 2} className="fill-text-secondary text-[11px]">
                  {e.name}
                  <tspan x={w + 10} dy={15} className="fill-text-primary text-[13px] font-medium">
                    {e.value}
                  </tspan>
                </text>
              ))}
          </>
        )}
      </Days>
    </>
  );
}

/** Each night from bedtime down to waking, over the hours that are usual. */
function Sleep({ days, today, bed, wake }: Health) {
  const nights = days.filter((d) => d.from !== null && d.to !== null);
  const from = Math.floor((Math.min(bed ?? 0, ...nights.map((d) => d.from!)) - 15) / 60) * 60;
  const to = Math.ceil((Math.max(wake ?? 0, ...nights.map((d) => d.to!)) + 15) / 60) * 60;
  const y = (min: number) => 8 + ((min - from) / (to - from)) * (TALL - 8);
  const every = to - from > 720 ? 180 : 120;
  const lines = Array.from({ length: 12 }, (_, i) => Math.ceil(from / every) * every + i * every).filter((m) => m <= to);
  return (
    <>
      <Legend
        keys={[
          { name: "In bed", mark: SLEEP },
          ...(bed !== null && wake !== null ? [{ name: "Your usual hours", mark: "bg-text-primary/10" }] : []),
        ]}
      />
      <Days days={days} today={today} height={TALL} label="Two weeks of bedtimes and waking times." sleep>
        {({ x, w, bw }) => (
          <>
            {bed !== null && wake !== null && <rect x={LEFT} width={w - LEFT} y={y(bed)} height={Math.max(0, y(wake) - y(bed))} className="fill-text-primary" opacity={0.07} />}
            {lines.map((m) => (
              <g key={m}>
                <line x1={LEFT} x2={w} y1={y(m)} y2={y(m)} className="stroke-separator-border" />
                <text x={0} y={y(m) + 4} className={AXIS}>
                  {clockName(m, true)}
                </text>
              </g>
            ))}
            {days.map((d, i) => d.from !== null && d.to !== null && <rect key={d.day} x={x[i] - bw / 2} width={bw} y={y(d.from)} height={Math.max(4, y(d.to) - y(d.from))} rx={4} className="fill-data-1" />)}
          </>
        )}
      </Days>
    </>
  );
}

function Activity({ days, today, goal }: Health) {
  const most = Math.max(goal * 1.2, ...days.map((d) => d.steps || 0));
  const y = (v: number) => TALL - (v / most) * (TALL - 8);
  const done = days.flatMap((d) => d.workouts).length;
  return (
    <>
      <Legend keys={[{ name: "Steps", mark: STEPS }, ...(done ? [{ name: plural(done, "workout"), mark: "bg-text-primary" }] : [])]} />
      <Days days={days} today={today} height={TALL} label="Two weeks of steps and workouts.">
        {({ x, w, bw }) => (
          <>
            {days.map((d, i) => !!d.steps && <path key={d.day} d={column(x[i], y(d.steps), bw, TALL)} className="fill-data-2" />)}
            <line x1={LEFT} x2={w} y1={TALL + 0.5} y2={TALL + 0.5} className="stroke-text-tertiary" />
            <Usual y={y(goal)} w={w} name={num(goal)} />
          </>
        )}
      </Days>
    </>
  );
}

/** Up to 90 days, one dot a reading. */
function Weight({ kgs, today }: Health) {
  const [ref, { w }] = useSize();
  const H = TALL + 22;
  const t = kgs.map((k) => local(k.day).getTime());
  const x = t.map((v) => LEFT + ((v - t[0]) / Math.max(1, t.at(-1)! - t[0])) * (w - LEFT - 6));
  const { at, bind } = useRead(x, ref);
  const unit = US ? 2.20462 : 1;
  const v = kgs.map((k) => k.kg * unit);
  const mid = (Math.min(...v) + Math.max(...v)) / 2;
  const half = Math.max(US ? 3 : 1.5, (Math.max(...v) - Math.min(...v)) / 2) * 1.15;
  const y = (n: number) => 8 + ((mid + half - n) / (2 * half)) * (TALL - 16);
  const by = [1, 2, 5, 10, 20].find((s) => (2 * half) / s <= 5) || 50;
  const lines = Array.from({ length: 7 }, (_, i) => (Math.ceil((mid - half) / by) + i) * by).filter((n) => n <= mid + half);
  const day = (d: string) => fmt(d, { month: "short", day: "numeric" });
  return (
    <div ref={ref} className="relative mt-3" style={{ height: H }}>
      {w > 0 && (
        <Plot w={w} h={H} bind={bind} label={`${kgs.length} weight readings.`}>
          {lines.map((n) => (
            <g key={n}>
              <line x1={LEFT} x2={w} y1={y(n)} y2={y(n)} className="stroke-separator-border" />
              <text x={0} y={y(n) + 4} className={AXIS}>
                {n} {US ? "lb" : "kg"}
              </text>
            </g>
          ))}
          {at !== null && <line x1={x[at]} x2={x[at]} y1={0} y2={TALL} className="stroke-text-tertiary" />}
          <path d={line(v.map((n, i) => [x[i], y(n)]))} fill="none" className="stroke-text-primary" strokeWidth={2} strokeLinejoin="round" />
          {kgs.map((k, i) => (kgs.length < 40 || i === at || i === kgs.length - 1) && <circle key={k.day} cx={x[i]} cy={y(v[i])} r={i === at || i === kgs.length - 1 ? 5 : 3} className="fill-text-primary stroke-background-secondary-default" strokeWidth={2} />)}
          {[0, kgs.length - 1].map((i) => (
            <text key={i} x={x[i]} y={H - 5} textAnchor={i ? "end" : "start"} className={AXIS}>
              {kgs[i].day === today ? "Today" : day(kgs[i].day)}
            </text>
          ))}
        </Plot>
      )}
      {at !== null && w > 0 && <Reading x={x[at]} width={w} title={day(kgs[at].day)} rows={[{ name: "Weight", value: weighs(kgs[at].kg), mark: "bg-text-primary" }]} />}
    </div>
  );
}
