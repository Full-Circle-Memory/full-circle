import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { api, num, time, useLive, type LiveState } from "./api";
import { askNew } from "./chat";
import { SourceIcon } from "./common";
import { dates, fmt, plural, step } from "./format";
import { PlaceMap, type Point } from "./map";
import { Panel, Quiet, useSize, type Tip } from "./panel";

/** A widget with its own numbers. It keeps its height while they load. fit: then it is only as tall as what's in it. aside: a word at the end of the title row. */
export function Card<T>({ title, path, on, height, fit, hint, tip, aside, actions, children }: { title: string; path: string; on: string[]; height: number; fit?: boolean; hint?: string; tip?: Tip; aside?: (d: T) => ReactNode; actions?: ReactNode; children: (d: T) => ReactNode }) {
  const { data, error } = useLive<T>(`/api/widgets/${path}`, on, 5 * 60_000);
  return (
    <Panel title={title} hint={hint} tip={tip} aside={data && aside?.(data)} actions={actions}>
      <div className="flex flex-1 flex-col" style={{ minHeight: fit && data ? undefined : height }}>
        {data ? children(data) : error && <Quiet>This didn't load. It tries again on its own.</Quiet>}
      </div>
    </Panel>
  );
}
const ROW = "-mx-2 flex min-h-9 cursor-pointer items-center gap-3 rounded-[10px] px-2 text-start text-body-2-regular text-text-primary outline-none hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring";

export function SourceDot({ st, id, size = 18 }: { st: LiveState; id: string; size?: number }) {
  const s = st.sources.find((x) => x.id === id);
  return s ? <SourceIcon source={s} size={size} /> : <span className="shrink-0" style={{ width: size }} />;
}

/* ----------------------------------------------------------------- topics */

export interface Topic {
  name: string;
  n: number;
  score: number;
  /** The middle of when it came up, from 8 weeks ago (0) to now (7). */
  when: number;
}
export interface GraphStatus {
  runner: "off" | "claude" | "codex" | "ollama";
  claude: boolean;
  codex: boolean;
  running: boolean;
}

const CLOUD = 248;
const LINE = 1.25;
let pen: CanvasRenderingContext2D | null = null;
const wide = (text: string, size: number, weight: number) => {
  pen ||= document.createElement("canvas").getContext("2d");
  pen!.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return pen!.measureText(text).width * 0.985 + 12;
};
/** Words from fading on the left to rising on the right, the biggest nearest the middle line. One with no room is left out. */
function cloud(topics: Topic[], w: number) {
  const lo = Math.min(...topics.map((t) => t.score)),
    hi = Math.max(...topics.map((t) => t.score));
  const late = [...topics].sort((a, b) => a.when - b.when);
  const put: { t: Topic; k: number; size: number; x: number; y: number; w: number; h: number }[] = [];
  for (const t of topics) {
    const k = hi > lo ? Math.sqrt((t.score - lo) / (hi - lo)) : 0.5;
    const size = 13 + Math.round(k * (w > 420 ? 19 : 15));
    const box = { w: Math.min(w, wide(t.name, size, k > 0.45 ? 600 : 500)), h: Math.round(size * LINE) + 4 };
    const home = (late.indexOf(t) / Math.max(1, late.length - 1)) * (w - box.w);
    let best: { x: number; y: number; far: number } | null = null;
    for (let y = 0; y <= CLOUD - box.h; y += 4)
      for (let x = Math.max(0, home - 90) % 6; x <= w - box.w; x += 6) {
        const side = Math.abs(x - home);
        if (side > 90) continue;
        // Its place in time matters more than its height.
        const far = side * 1.6 + Math.abs(y + box.h / 2 - CLOUD / 2);
        if (best && far >= best.far) continue;
        if (put.some((p) => x < p.x + p.w + 2 && x + box.w + 2 > p.x && y < p.y + p.h && y + box.h > p.y)) continue;
        best = { x, y, far };
      }
    if (best) put.push({ t, k, size, x: best.x, y: best.y, ...box });
  }
  // What's left is centered, so a few topics don't hang from the top.
  const up = Math.min(...put.map((p) => p.y)),
    down = CLOUD - Math.max(...put.map((p) => p.y + p.h));
  return put.map((p) => ({ ...p, y: p.y + (down - up) / 2, late: late.indexOf(p.t) / late.length })).sort((a, b) => a.x - b.x);
}

/** Topics as words: how big says how much, how far right says how lately. Click one to ask about it. */
export function TopicsCard({ topics, status, reload, tip }: { topics: Topic[]; status: GraphStatus | null; reload: () => void; tip: Tip }) {
  const [ref, { w }] = useSize();
  const words = useMemo(() => (w ? cloud(topics, w) : []), [topics, w]);
  const off = status && status.runner === "off" && (status.claude || status.codex);
  const lately = (t: Topic) => (t.when >= 5 ? "mostly in the last 2 weeks" : t.when <= 2.5 ? "mostly over a month ago" : "all along");
  return (
    <Panel title="Topics lately" hint="From the last 8 weeks. Bigger words came up more in what you wrote, made and met about." tip={tip}>
      {topics.length > 0 && (
        <div className="flex flex-1 flex-col justify-between gap-2">
          <div ref={ref} className="relative -mx-1.5" style={{ height: CLOUD }}>
            {words.map(({ t, k, size, x, y, w, h, late }) => (
              <button
                key={t.name}
                type="button"
                onClick={() => askNew(`What's going on with ${t.name} lately? Keep it short.`)}
                style={{ fontSize: size, lineHeight: LINE, left: x, top: y, width: Math.ceil(w), height: h }}
                className={cx("absolute cursor-pointer truncate rounded-lg text-center outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring", k > 0.45 ? "font-semibold" : "font-medium", late >= 0.6 ? "text-text-primary" : late >= 0.25 ? "text-text-secondary" : "text-text-tertiary")}
                {...tip(`Came up ${plural(t.n, "time")}, ${lately(t)}`)}
              >
                {t.name}
              </button>
            ))}
          </div>
          {topics.length > 3 && (
            <p className="flex justify-between text-caption-1-regular">
              <span className="text-text-tertiary">Fading</span>
              <span className="text-text-primary">Rising</span>
            </p>
          )}
        </div>
      )}
      {off ? <Understand g={status} reload={reload} /> : !topics.length && <Quiet>{status?.running ? "Reading your apps now. Topics show up here soon." : "The topics that keep coming up show here."}</Quiet>}
    </Panel>
  );
}

/** Turn on the background understanding with the user's own AI. Off until they pick. */
function Understand({ g, reload }: { g: GraphStatus; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const pick = async (runner: "claude" | "codex") => {
    setBusy(true);
    await api("/api/graph/runner", { method: "PUT", body: { runner } }).finally(() => setBusy(false));
    reload();
  };
  const options = (["claude", "codex"] as const).filter((c) => g[c]);
  const name = (c: string) => (c === "claude" ? "Claude" : "Codex");
  return (
    <Quiet
      action={
        <span className="flex gap-2">
          {options.map((c) => (
            <Button key={c} size="small" variant="secondary" onClick={() => pick(c)} disabled={busy}>
              {`Use ${name(c)}`}
            </Button>
          ))}
        </span>
      }
    >
      Your own {options.map(name).join(" or ")} can read your apps in the background and find what keeps coming up. Full Circle never sees it.
    </Quiet>
  );
}

/* ----------------------------------------------------------------- people */

/** Days they were in touch in each of the last 12 weeks, the newest last, and how many are usual. */
interface Person {
  name: string;
  weeks: number[];
  usual: number;
}
/** Who they talk with, and whether that's more or less than it used to be. */
export function PeopleCard({ tip }: { tip: Tip }) {
  return (
    <Card<{ close: Person[]; quiet: Person[] }> title="People" hint="Days a week you texted, called or met, over 3 months. The blue bar is last week. Only people you talk with both ways." tip={tip} path="people" on={["items", "sources"]} height={CLOUD} aside={(d) => d.close.length > 0 && "Days in touch last week"}>
      {({ close, quiet }) =>
        close.length + quiet.length ? (
          <>
            {[...close].sort((a, b) => +(change(b) !== 0) - +(change(a) !== 0)).map((p) => (
              <PersonRow key={p.name} p={p} tip={tip} />
            ))}
            {quiet.length > 0 && <h4 className={cx("text-body-2-medium text-text-primary", close.length > 0 && "pt-3")}>Quieter than usual</h4>}
            {quiet.map((p) => (
              <PersonRow key={p.name} p={p} tip={tip} />
            ))}
          </>
        ) : (
          <Quiet>The people you talk with most show up here.</Quiet>
        )
      }
    </Card>
  );
}
/** Days in touch in the last full week, next to a usual one. This week isn't over, so it can't be compared. */
const change = (p: Person) => {
  const off = p.weeks.at(-2)! - p.usual;
  return Math.abs(off) < 1 ? 0 : Math.round(off);
};
function PersonRow({ p, tip }: { p: Person; tip: Tip }) {
  const last = p.weeks.at(-2)!;
  const by = change(p);
  return (
    <button type="button" onClick={() => askNew(`What have ${p.name} and I talked about lately? Keep it short.`)} className={cx(ROW, "min-h-11 max-h-14 flex-1")} {...tip(`${plural(last, "day")} last week, usually ${num(p.usual)}\n${plural(p.weeks.at(-1)!, "day")} so far this week`)}>
      <span className="min-w-0 flex-1 truncate">{p.name}</span>
      <span aria-hidden className="flex h-7 shrink-0 items-end gap-[3px]">
        {p.weeks.slice(0, -1).map((n, i) => (
          <span key={i} className={cx("w-[7px] rounded-t-[2px]", i === p.weeks.length - 2 ? "bg-data-1" : "bg-text-primary/20")} style={{ height: n ? Math.max(3, (n / 7) * 28) : 1 }} />
        ))}
      </span>
      <span className="w-[74px] shrink-0 text-end text-caption-1-regular text-text-secondary">{by ? `${plural(Math.abs(by), "day")} ${by > 0 ? "more" : "less"}` : "As usual"}</span>
    </button>
  );
}

/* ----------------------------------------------------------------- places */

interface Trip {
  label: string;
  day: string;
  days: number;
  current: boolean;
}
interface Year {
  from: string;
  to: string;
  away: number;
  trips: Trip[];
}
function Clock({ zone }: { zone: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 10_000);
    return () => clearInterval(t);
  }, []);
  return <span className="shrink-0 tabular-nums">{time(Date.now(), zone)}</span>;
}
function NoLocation({ children }: { children: ReactNode }) {
  return (
    <Quiet
      action={
        <Button size="small" variant="secondary" onClick={() => (location.hash = "#source/location")}>
          Turn on Location
        </Button>
      }
    >
      {children}
    </Quiet>
  );
}
/** A year of places on a map, with the same year under it as a line. Point at a trip to see it on the map, click it to open its first day. */
export function PlacesCard({ onDay, tip }: { onDay?: (d: string) => void; tip: Tip }) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [trip, setTrip] = useState<Trip | null>(null);
  return (
    <Card<{ now: { place: string; zone: string } | null; year: Year | null; points: Point[]; moves: [number, number][] }> title="Places" hint="Bigger dots are places you spent more days." tip={tip} path="places" on={["items", "sources"]} height={180} fit actions={<span ref={setBar} className="flex" />}>
      {({ now, year, points, moves }) => {
        if (!now || !year) return <NoLocation>The places you've been and the time there show up here.</NoLocation>;
        const during = (p: Point) => trip && !p.home && p.visits.some((v) => v.from < step(trip.day, trip.days) && v.to >= trip.day);
        return (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 pb-3">
              <p className="flex min-w-0 items-baseline gap-2.5 text-[20px] leading-7 font-semibold tracking-tight">
                <span className="truncate">{now.place}</span>
                <span className="font-normal text-text-secondary">
                  <Clock zone={now.zone} />
                </span>
              </p>
              {year.away > 0 && <p className="text-body-2-regular text-text-secondary">{plural(year.away, "day")} away in the last year</p>}
            </div>
            {points.length > 0 && <PlaceMap points={points} moves={moves} now={points.findIndex((p) => p.place === now.place)} lit={trip && points.flatMap((p, i) => (during(p) ? [i] : []))} bar={bar} />}
            {year.trips.length > 0 && <Strip {...year} onDay={onDay} lit={trip} light={setTrip} />}
          </>
        );
      }}
    </Card>
  );
}

const DAY = 864e5;
/** A year from left to right, with a block for every trip and its name above where there's room. */
function Strip({ from, to, trips, onDay, lit, light }: Year & { onDay?: (d: string) => void; lit: Trip | null; light: (t: Trip | null) => void }) {
  const [ref, { w }] = useSize();
  const total = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  const x = (day: string) => ((Date.parse(day) - Date.parse(from)) / DAY / total) * w;
  const months = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1 + i, 1)).toISOString().slice(0, 10)).filter((m) => m >= from && m <= to && x(m) < w - 24);
  // The trip they are on gets its name first, then the longest. A tight one is only its first city, or sits before its block.
  const placed: { trip: Trip; name: string; left: number; right: number }[] = [];
  for (const trip of [...trips].sort((a, b) => +b.current - +a.current || b.days - a.days)) {
    const names = [...new Set([trip.label, trip.label.split(" and ")[0]])];
    const spots = [false, true].flatMap((before) =>
      names.map((name) => {
        const wide = name.length * 6.4 + 4;
        const left = Math.max(0, Math.min(w - wide, before ? x(step(trip.day, trip.days)) - wide : x(trip.day)));
        return { trip, name, left, right: left + wide };
      }),
    );
    const free = spots.find((s) => !placed.some((p) => s.left < p.right + 8 && s.right > p.left - 8));
    if (free) placed.push(free);
  }
  return (
    <div ref={ref} className="relative mt-3 h-[60px]">
      {w > 0 && (
        <>
          {lit ? (
            <span role="status" className="absolute top-0 text-caption-1-medium whitespace-nowrap text-text-primary" style={x(lit.day) < w - 230 ? { left: x(lit.day) } : { right: 0 }}>
              {lit.label}, {dates(lit.day, step(lit.day, lit.days - 1))}
            </span>
          ) : (
            placed.map((p) => (
              <span key={p.trip.day} className="absolute top-0 text-caption-1-regular whitespace-nowrap text-text-primary" style={{ left: p.left }}>
                {p.name}
              </span>
            ))
          )}
          <span className="absolute inset-x-0 top-5 h-4 bg-background-tertiary-default" />
          {trips.map((t) => (
            <button
              key={t.day}
              type="button"
              disabled={!onDay}
              aria-label={`${t.label}, ${dates(t.day, step(t.day, t.days - 1))}`}
              onClick={() => onDay?.(t.day)}
              onPointerEnter={() => light(t)}
              onPointerLeave={() => light(null)}
              onFocus={() => light(t)}
              onBlur={() => light(null)}
              className={cx("absolute top-5 h-4 outline-none not-disabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-border-focus-ring", lit === t ? "bg-accent-800" : "bg-accent-500")}
              style={{ left: x(t.day), width: Math.max(4, (t.days / total) * w) }}
            />
          ))}
          {months.map(
            (m, i) =>
              (w > 420 || i % 2 === 0) && (
                <span key={m} className="absolute top-10 text-[11px] leading-4 text-text-tertiary" style={{ left: x(m) }}>
                  {fmt(m, { month: "short" })}
                </span>
              ),
          )}
        </>
      )}
    </div>
  );
}
