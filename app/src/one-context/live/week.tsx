// Seven days, midnight to midnight, by what the time went to.
import { useState } from "react";
import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { num, useLive } from "./api";
import { clockName, dates, fmt, hours, step } from "./format";
import { Fact, Legend, MiniButton, Panel, Quiet, type Tip } from "./panel";

export type Kind = "work" | "people" | "move" | "sleep" | "other";
/** From server/src/week.mjs. Minutes are on the clock where they were. */
interface Week {
  start: string;
  today: string;
  now: number;
  /** Nothing is kept from before it. */
  first: boolean;
  currency: string | null;
  days: { day: string; place: string | null; spent: number | null; steps: number | null; blocks: { kind: Kind; from: number; to: number; titles: string[] }[]; allDay: string[] }[];
  hours: { kind: Kind; min: number; usual: number | null }[];
}
/** The day view uses the same colors, so a meeting is one color all over the page. */
export const KINDS: Record<Kind, { name: string; color: string; more: string; less: string }> = {
  work: { name: "Work", color: "bg-data-1", more: "more work than usual", less: "less work than usual" },
  people: { name: "With people", color: "bg-data-2", more: "more with people than usual", less: "less with people than usual" },
  move: { name: "Exercise", color: "bg-data-3", more: "more exercise than usual", less: "less exercise than usual" },
  sleep: { name: "Sleep", color: "bg-text-primary/12", more: "more sleep than usual", less: "less sleep than usual" },
  other: { name: "Other plans", color: "bg-text-primary/35", more: "", less: "" },
};
const TALL = 232;
const y = (min: number) => (min / 1440) * TALL;

export function WeekCard({ onDay, tip }: { onDay?: (d: string) => void; tip: Tip }) {
  const [back, setBack] = useState(0);
  const { data, error } = useLive<Week>(`/api/widgets/week?back=${back}`, ["items", "sources"], 5 * 60_000);
  return (
    <Panel
      title="Your week"
      hint="From your calendar, calls, recorded conversations, code, AI chats, sleep and workouts. Lighter blocks are plans. Usual is the same part of the 4 weeks before."
      tip={tip}
      aside={data && dates(data.start, step(data.start, 6))}
      actions={
        <>
          <MiniButton label="Week before" icon={RiArrowLeftSLine} onClick={() => setBack(back + 1)} disabled={!data || data.first} />
          <MiniButton label="Week after" icon={RiArrowRightSLine} onClick={() => setBack(back - 1)} disabled={!back} />
        </>
      }
    >
      <div style={{ minHeight: TALL + 120 }}>{data ? <Grid {...data} onDay={onDay} tip={tip} /> : error && <Quiet>This didn't load. It tries again on its own.</Quiet>}</div>
    </Panel>
  );
}

const COLS = "grid grid-cols-[44px_repeat(7,minmax(0,1fr))] gap-x-1";
function Grid({ start, today, now, currency, days, hours: spent, onDay, tip }: Week & { onDay?: (d: string) => void; tip: Tip }) {
  const live = today >= start && today <= days[6].day;
  // The part of the week that moved the most from a usual one. Under half an hour is the same week.
  const apart = spent.filter((h) => h.kind !== "other" && h.usual !== null).map((h) => ({ kind: h.kind, by: h.min - h.usual! })).sort((a, b) => Math.abs(b.by) - Math.abs(a.by))[0];
  const most = [...spent].filter((h) => h.kind !== "sleep").sort((a, b) => b.min - a.min)[0];
  // Days in a row in one place are one word.
  const places = days.reduce<{ name: string | null; n: number }[]>((all, d) => {
    if (all.length && all.at(-1)!.name === d.place) all.at(-1)!.n++;
    else all.push({ name: d.place, n: 1 });
    return all;
  }, []);
  const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: currency!, notation: Math.abs(n) >= 1000 ? "compact" : "standard", minimumFractionDigits: 0, maximumFractionDigits: Math.abs(n) >= 1000 ? 1 : 0 });
  const label = "self-center text-[11px] leading-4 text-text-tertiary";
  const cell = "truncate text-center text-caption-1-regular text-text-secondary tabular-nums";
  return (
    <>
      {apart && Math.abs(apart.by) >= 30 ? (
        <Fact big n={hours(Math.round(Math.abs(apart.by) / 30) * 30)}>
          {KINDS[apart.kind][apart.by > 0 ? "more" : "less"]}
          {live && " so far"}
        </Fact>
      ) : (
        most && (
          <Fact big n={hours(most.min)}>
            {{ work: "of work", people: "with people", move: "of exercise", sleep: "", other: "of other plans" }[most.kind]}
            {live && " so far"}
            {apart && ", a usual week"}
          </Fact>
        )
      )}
      <div className="pt-2 pb-4">
        <Legend keys={spent.filter((h) => h.min || h.kind === "work" || days.some((d) => d.blocks.some((b) => b.kind === h.kind))).map((h) => ({ name: KINDS[h.kind].name, mark: KINDS[h.kind].color, note: h.min || h.kind !== "other" ? `${h.min ? hours(h.min) : "none"}${h.usual === null || h.kind === "other" ? "" : `, usually ${hours(Math.round(h.usual / 15) * 15)}${live ? " by now" : ""}`}` : undefined })).concat(live ? [{ name: "Paler is planned", mark: "bg-linear-to-r from-text-secondary from-50% to-text-secondary/40 to-50%", note: undefined }] : [])} />
      </div>
      <div className={COLS}>
        <span />
        {days.map((d) => (
          <button key={d.day} type="button" disabled={!onDay} onClick={() => onDay?.(d.day)} aria-label={`Show ${fmt(d.day, { weekday: "long", month: "long", day: "numeric" })}`} className={cx("rounded-lg pt-0.5 pb-1.5 text-center text-caption-1-regular outline-none not-disabled:cursor-pointer not-disabled:hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring", d.day === today ? "font-semibold text-text-primary" : "text-text-secondary")} {...(d.allDay.length ? tip(d.allDay.slice(0, 6).join("\n")) : {})}>
            <span className="flex flex-col justify-center sm:flex-row sm:gap-1">
              <span>{fmt(d.day, { weekday: "short" })}</span>
              <span>{Number(d.day.slice(8))}</span>
            </span>
          </button>
        ))}
      </div>
      <div className={cx(COLS, "relative")} style={{ height: TALL }}>
        {[0, 360, 720, 1080, 1440].map((m) => (
          <span key={m} aria-hidden className="pointer-events-none absolute inset-x-0 border-t border-separator-border" style={{ top: y(m) }} />
        ))}
        <span className="relative">
          {[360, 720, 1080].map((m) => (
            <span key={m} className="absolute start-0 bg-background-secondary-default pe-1.5 text-[11px] leading-4 text-text-tertiary tabular-nums" style={{ top: y(m) - 8 }}>
              {clockName(m, true)}
            </span>
          ))}
        </span>
        {days.map((d) => (
          <div key={d.day} className="relative h-full">
            {d.blocks.map((b) => {
              const plan = d.day > today || (d.day === today && b.from >= now);
              return (
                <button
                  key={b.from}
                  type="button"
                  tabIndex={-1}
                  disabled={!onDay}
                  aria-label={`${b.titles[0]}, ${clockName(b.from)} to ${clockName(b.to)}`}
                  onClick={() => onDay?.(d.day)}
                  className={cx("absolute inset-x-0 outline-offset-1 not-disabled:cursor-pointer hover:outline-[1.5px] hover:outline-text-secondary", b.to - b.from > 30 ? "rounded-[4px]" : "rounded-[2px]", KINDS[b.kind].color, plan && "opacity-45")}
                  style={{ top: y(b.from) + 0.5, height: Math.max(3, y(b.to - b.from) - 1) }}
                  {...tip([...b.titles.slice(0, 5), ...(b.titles.length > 5 ? [`${b.titles.length - 5} more`] : []), `${clockName(b.from)} to ${clockName(b.to)}${plan ? ", planned" : ""}`].join("\n"))}
                />
              );
            })}
            {d.day === today && (
              <span aria-hidden className="pointer-events-none absolute inset-x-0 flex -translate-y-1/2 items-center" style={{ top: y(now) }}>
                <span className="-ms-1 size-[7px] rounded-full bg-status-rose-text ring-2 ring-background-secondary-default" />
                <span className="h-0.5 flex-1 bg-status-rose-text" />
              </span>
            )}
          </div>
        ))}
      </div>
      <div className={cx(COLS, "gap-y-1 pt-2")}>
        {places.some((p) => p.name) && (
          <>
            <span className={label}>Place</span>
            {places.map((p, i) => (
              <span key={i} className={cx(cell, p.name && "rounded-md bg-background-tertiary-default px-1.5 text-text-primary")} style={{ gridColumn: `span ${p.n}` }} title={p.name || undefined}>
                {p.name}
              </span>
            ))}
          </>
        )}
        {currency && (
          <>
            <span className={label}>Spent</span>
            {days.map((d) => (
              <span key={d.day} className={cell}>
                {d.spent === null ? "" : money(d.spent)}
              </span>
            ))}
          </>
        )}
        {days.some((d) => d.steps !== null) && (
          <>
            <span className={label}>Steps</span>
            {days.map((d) => (
              <span key={d.day} className={cell}>
                {d.steps === null ? "" : num(d.steps)}
              </span>
            ))}
          </>
        )}
      </div>
    </>
  );
}
