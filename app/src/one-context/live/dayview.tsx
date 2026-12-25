import { useEffect, useRef } from "react";
import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { dayKey, useLive, type LiveState } from "./api";
import { SourceDot } from "./cards";
import { clockName, fmt, hours, step } from "./format";
import { MiniButton, Panel, Quiet, type Tip } from "./panel";
import { KINDS, type Kind } from "./week";

/** From server/src/daybook.mjs. start and end are minutes since the day began; no end means a moment. */
interface Item {
  source: string;
  type: string;
  title: string;
  note: string;
  n: number;
  start: number;
  end: number | null;
  /** What the time went to, as in Your week. */
  kind: Kind | null;
}
/** The clock from a minute on. A flight moves it, so a day can hold more than one. label: whose time it is, when it isn't the time where they are now. */
interface Part {
  min: number;
  clock: number;
  zone: string;
  label: string | null;
}
interface Day {
  day: string;
  today: string;
  /** Minutes in the day: 1440, unless they flew or the clocks changed. */
  len: number;
  now: number | null;
  parts: Part[];
  allDay: string[];
  items: Item[];
}

/** One line of the day: something with a length, or what one app saw within the hour. */
interface Row {
  items: Item[];
  start: number;
  end: number | null;
}
function rowsOf(items: Item[]) {
  const rows: Row[] = [];
  const open = new Map<string, Row>(); // by app, until something with a length comes between
  for (const i of items) {
    if (i.end !== null) {
      open.clear();
      rows.push({ items: [i], start: i.start, end: i.end });
      continue;
    }
    const last = open.get(i.source);
    if (last && i.source !== "calendar" && i.start - last.start < 60) {
      last.items.push(i);
      continue;
    }
    const row = { items: [i], start: i.start, end: null };
    open.set(i.source, row);
    rows.push(row);
  }
  for (const r of rows) r.items.sort((a, b) => b.n - a.n);
  return rows;
}

/** One day as one line from top to bottom: what happened, where it is now, and what's planned. */
export function DayView({ st, day, setDay, tip }: { st: LiveState; day: string; setDay: (d: string) => void; tip: Tip }) {
  const { data: d, error } = useLive<Day>(`/api/day?d=${day}`, ["items", "sources"], 60_000);
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLLIElement>(null);
  const today = d?.today || dayKey(Date.now(), st.zone);
  const partOf = (min: number) => d!.parts.findLast((x) => x.min <= min) || d!.parts[0];
  const at = (min: number) => {
    const p = partOf(min);
    return clockName(p.clock + min - p.min);
  };

  // Open on now, with a little of what just happened above it and the rest of the day below. Any other day opens at its start.
  useEffect(() => {
    if (box.current) {
      const list = box.current.querySelector("ol");
      if (!list) return;
      list.style.paddingBottom = "";
      const room = box.current.scrollHeight - box.current.clientHeight;
      const from = mark.current ? Math.min(room, mark.current.offsetTop - box.current.clientHeight * 0.35) : 0;
      // On a whole row, so the first line isn't cut in half, with room added below when it's near the end.
      const top = from > 0 ? ([...list.querySelectorAll("li")].find((r) => r.offsetTop >= from)?.offsetTop ?? 0) : 0;
      if (top > room) list.style.paddingBottom = `${top - room}px`;
      box.current.scrollTop = top;
    }
    // Only when the day changes, so new items don't move what they're reading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.day]);

  const name = day === today ? "Today" : day === step(today, -1) ? "Yesterday" : day === step(today, 1) ? "Tomorrow" : fmt(day, { weekday: "long", month: "short", day: "numeric", ...(day.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }) });
  const rows = d ? rowsOf(d.items) : [];
  const now = d?.now ?? null;
  // Where the red line goes: before the first thing still to come.
  const next = now === null ? -1 : rows.findIndex((r) => r.start > now);
  const split = next < 0 ? rows.length : next;
  // In the middle of something, now is a line across it.
  const during = now !== null && split > 0 && (rows[split - 1].end ?? 0) > now ? split - 1 : -1;
  const planned = (r: Row) => day > today || (now !== null && r.start > now);

  return (
    <Panel
      title={name}
      aside={d?.day === day && d.parts.length === 1 && d.parts[0].label}
      actions={
        <>
          {day !== today && (
            <button type="button" onClick={() => setDay(today)} className="-my-1.5 h-8 cursor-pointer rounded-[9px] px-2.5 text-body-2-medium text-text-secondary outline-none hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
              Today
            </button>
          )}
          <MiniButton label="Day before" icon={RiArrowLeftSLine} onClick={() => setDay(step(day, -1))} />
          <MiniButton label="Day after" icon={RiArrowRightSLine} onClick={() => setDay(step(day, 1))} />
        </>
      }
    >
      <div className="flex min-h-[440px] flex-1 flex-col gap-3">
        {d && d.allDay.length > 0 && (
          <ul className="flex shrink-0 flex-wrap gap-1.5">
            {d.allDay.slice(0, 2).map((t) => (
              <li key={t} title={t} className="max-w-full truncate rounded-lg bg-background-tertiary-default px-2.5 py-1 text-caption-1-regular text-text-primary">
                {t}
              </li>
            ))}
            {d.allDay.length > 2 && (
              <li className="py-1 text-caption-1-regular text-text-secondary" {...tip(d.allDay.slice(2).join("\n"))}>
                {d.allDay.length - 2} more all day
              </li>
            )}
          </ul>
        )}
        {error && !d ? (
          <Quiet>This day didn't load. It tries again on its own.</Quiet>
        ) : d && !rows.length ? (
          <Quiet>{day > today ? "Nothing planned." : "Nothing kept on this day."}</Quiet>
        ) : (
          d && (
            <div className="relative min-h-0 flex-1">
              <div ref={box} className="absolute inset-0 -mx-2 overflow-y-auto [scrollbar-width:thin]">
                <ol className="relative">
                  {rows.map((r, i) => {
                    const p = partOf(r.start);
                    const before = rows[i - 1];
                    const shift = d.parts.length > 1 && p.label && (!before || partOf(before.start) !== p) ? p.label : null;
                    const quiet = before ? r.start - Math.max(...rows.slice(0, i).map((x) => x.end ?? x.start)) > 120 : false;
                    return [
                      shift && (
                        <li key={`zone ${p.min}`} className="px-2 py-2 text-caption-1-medium text-text-secondary">
                          {shift}
                        </li>
                      ),
                      i === split && now !== null && during < 0 && <Now key="now" ref={mark} time={at(now)} />,
                      quiet && (
                        <li key={`quiet ${r.start}`} aria-hidden className="relative h-4">
                          <Spine />
                        </li>
                      ),
                      <Line key={`${r.start} ${r.items[0].source} ${r.items[0].title}`} ref={i === during ? mark : undefined} now={i === during ? now : null} r={r} st={st} tip={tip} at={at} plan={planned(r)} same={!!before && i !== split && !shift && at(before.start) === at(r.start)} />,
                    ];
                  })}
                  {split === rows.length && now !== null && during < 0 && <Now ref={mark} time={at(now)} />}
                </ol>
              </div>
            </div>
          )
        )}
      </div>
    </Panel>
  );
}

const TIME = "flex h-8 w-[62px] shrink-0 items-center justify-end text-caption-1-regular tabular-nums";
/** The line the whole day hangs on. */
const Spine = () => <span aria-hidden className="absolute inset-y-0 start-[89px] w-px bg-text-primary/15" />;

const Now = ({ time, ref }: { time: string; ref: React.Ref<HTMLLIElement> }) => (
  <li ref={ref} aria-label={`Now, ${time}`} className="relative flex h-8 items-center gap-3 px-2">
    <Spine />
    <NowLine time={time} />
  </li>
);
const NowLine = ({ time }: { time: string }) => (
  <>
    <span className={cx(TIME, "font-medium text-status-rose-text")}>{time}</span>
    <span className="z-1 mx-1 size-[7px] rounded-full bg-status-rose-text ring-3 ring-background-secondary-default" />
    <span className="h-px flex-1 bg-status-rose-text/60" />
  </>
);

function Line({ ref, now, r, st, tip, at, plan, same }: { ref?: React.Ref<HTMLLIElement>; now: number | null; r: Row; st: LiveState; tip: Tip; at: (min: number) => string; plan: boolean; same: boolean }) {
  const [top] = r.items;
  const long = r.end === null ? 0 : r.end - r.start;
  const names = [...new Set(r.items.map((i) => i.title))];
  const say = r.end !== null ? [top.title, `${at(r.start)} to ${at(r.end)}`, top.note] : [...r.items.slice(0, 8).map((i) => [i.title, i.note].filter(Boolean).join(", ")), r.items.length > 8 && `${r.items.length - 8} more`];
  // Longer things are taller, up to a point, so an afternoon of work looks like one.
  const tall = Math.max(now === null ? 32 : 76, Math.min(96, 24 + long * 0.5));
  return (
    <li ref={ref} className="relative">
      <Spine />
      <button
        type="button"
        onClick={() => (location.hash = `#source/${top.source}`)}
        style={{ minHeight: tall }}
        className="flex w-full cursor-pointer items-stretch gap-3 rounded-[10px] px-2 text-start text-body-2-regular outline-none hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        {...tip(say.filter(Boolean).join("\n"))}
      >
        <span className={cx(TIME, "text-text-secondary")}>{!same && at(r.start)}</span>
        <span aria-hidden className="relative z-1 flex w-[15px] shrink-0 justify-center">
          {long ? (
            <span className="my-1 flex w-[7px] rounded-full bg-background-secondary-default">
              <span className={cx("flex-1 rounded-full", KINDS[top.kind || "other"].color, plan && "opacity-45")} />
            </span>
          ) : <span className={cx("mt-[12.5px] size-[7px] rounded-full ring-3 ring-background-secondary-default", plan ? "border-[1.5px] border-text-tertiary bg-background-secondary-default" : "bg-text-tertiary")} />}
        </span>
        <span className="flex h-8 min-w-0 flex-1 items-center gap-2">
          <SourceDot st={st} id={top.source} size={16} />
          <span className={cx("min-w-0 truncate", top.source === "calendar" && "text-body-2-medium", plan ? "text-text-secondary" : "text-text-primary")}>{names[0]}</span>
          {names.length > 1 && <span className="shrink-0 text-caption-1-regular text-text-tertiary">+{names.length - 1}</span>}
          {long > 0 && <span className="ms-auto shrink-0 ps-1 text-caption-1-regular text-text-tertiary tabular-nums">{hours(long)}</span>}
        </span>
      </button>
      {now !== null && (
        <span aria-label={`Now, ${at(now)}`} className="pointer-events-none absolute inset-x-0 z-2 flex h-8 items-center gap-3 px-2" style={{ top: 28 + ((now - r.start) / long) * (tall - 60) }}>
          <NowLine time={at(now)} />
        </span>
      )}
    </li>
  );
}
