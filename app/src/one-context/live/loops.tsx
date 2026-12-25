// What's open between them and other people, and what they said they'd do.
import { useEffect, useState } from "react";
import { RiCheckLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { ago, api, dayKey, useLive, type LiveState } from "./api";
import { SourceDot } from "./cards";
import { askNew } from "./chat";
import { fmt, plural, step } from "./format";
import { Panel, Quiet, type Tip } from "./panel";

/** From server/src/loops.mjs, the ones that matter most first. */
interface Loop {
  id: string;
  /** them: a person is waiting. you: something they said or wrote down. */
  side: "them" | "you";
  kind: "reply" | "call" | "follow-up" | "promise" | "reminder";
  source: string;
  who: string | null;
  title: string;
  text: string;
  due: string | null;
  ts: number;
  url: string | null;
  /** Other messages about the same thing. */
  more: number;
}
const SIDES = [
  { id: "them", name: "People waiting on you", first: 4 },
  { id: "you", name: "Things you said you'd do", first: 6 },
] as const;

export function LoopsCard({ st, tip }: { st: LiveState; tip: Tip }) {
  const { data, error, setData, reload } = useLive<{ loops: Loop[] }>("/api/widgets/loops", ["items", "sources"], 5 * 60_000);
  const [all, setAll] = useState<string[]>([]);
  const [done, setDone] = useState<Loop | null>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 8000);
    return () => clearTimeout(t);
  }, [done]);
  const mark = (l: Loop, on: boolean) => {
    setDone(on ? l : null);
    if (on) setData((d) => d && { loops: d.loops.filter((x) => x.id !== l.id) });
    api<{ loops: Loop[] }>("/api/widgets/loops", { method: "POST", body: { id: l.id, done: on } }).then(setData).catch(reload);
  };
  const today = dayKey(Date.now(), st.zone);
  const loops = data?.loops || [];
  return (
    <Panel
      title="Open loops"
      hint="Real people you haven't answered, things you promised out loud, and your reminders."
      tip={tip}
      aside={
        done && (
          <button type="button" onClick={() => mark(done, false)} className="-my-1.5 h-8 cursor-pointer rounded-[9px] px-2.5 text-body-2-medium text-text-secondary outline-none hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
            Undo
          </button>
        )
      }
    >
      <div className="-mx-2 flex min-h-[440px] flex-1 flex-col">
        {!data ? (
          error && <Quiet>This didn't load. It tries again on its own.</Quiet>
        ) : !loops.length ? (
          <div className="flex flex-1 px-2">
            <Quiet>Nothing open. Messages to answer, promises and reminders show up here.</Quiet>
          </div>
        ) : (
          SIDES.map((side) => {
            const list = loops.filter((l) => l.side === side.id);
            if (!list.length) return null;
            const open = all.includes(side.id);
            return (
              <section key={side.id} className="pb-3 last:pb-0">
                <h4 className="px-2 pb-1 text-body-2-medium text-text-primary">{side.name}</h4>
                <ul>
                  {(open ? list : list.slice(0, side.first)).map((l) => (
                    <Row key={l.id} l={l} st={st} today={today} tip={tip} done={() => mark(l, true)} />
                  ))}
                </ul>
                {list.length > side.first && (
                  <button type="button" onClick={() => setAll(open ? all.filter((x) => x !== side.id) : [...all, side.id])} className="ms-7 h-7 cursor-pointer rounded-lg px-2 text-caption-1-medium text-text-secondary outline-none hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                    {open ? "Show less" : `Show ${list.length - side.first} more`}
                  </button>
                )}
              </section>
            );
          })
        )}
      </div>
    </Panel>
  );
}

function Row({ l, st, today, tip, done }: { l: Loop; st: LiveState; today: string; tip: Tip; done: () => void }) {
  const late = l.due !== null && l.due < today;
  const when = !l.due ? ago(l.ts) : `Due ${l.due === today ? "today" : l.due === step(today, 1) ? "tomorrow" : l.due === step(today, -1) ? "yesterday" : fmt(l.due, { month: "short", day: "numeric" })}`;
  const about = l.who ? l.title : "";
  const said = l.text || about;
  const open = () => {
    if (l.url) window.open(l.url, "_blank", "noreferrer");
    else askNew(l.who ? `${l.who} is waiting on me${l.title ? ` about "${l.title}"` : ""}. What did they ask, and what should I say back?` : `Help me with "${l.title}". What's the next step?`);
  };
  return (
    <li className="group flex items-start rounded-[10px] hover:bg-background-secondary-hover">
      <button type="button" aria-label={`Done: ${l.who || l.title}`} onClick={done} className="mt-0.5 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring [&:hover>span]:border-text-primary [&:hover_svg]:opacity-100" {...tip("Mark it done here. Nothing is sent, and the app it came from stays the same.")}>
        <span className="flex size-4 items-center justify-center rounded-full border border-text-tertiary">
          <RiCheckLine className="size-3 opacity-0" aria-hidden />
        </span>
      </button>
      <button type="button" onClick={open} className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-[10px] py-2 ps-1 pe-2 text-start text-body-2-regular text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        <span className="min-w-0 flex-1">
          <span className="block truncate" title={l.who || l.title}>
            {l.who || l.title}
          </span>
          {said && (
            <span className="flex gap-2 text-caption-1-regular text-text-secondary">
              <span className="truncate" title={[about, l.text].filter(Boolean).join("\n")}>
                {said}
              </span>
              {l.more > 0 && <span className="shrink-0 text-text-tertiary">and {plural(l.more, "more email")}</span>}
            </span>
          )}
        </span>
        <span className={cx("shrink-0 text-caption-1-regular leading-5", late ? "text-status-orange-text" : "text-text-tertiary")}>{when}</span>
        <span className="flex h-5 items-center">
          <SourceDot st={st} id={l.source} size={16} />
        </span>
      </button>
    </li>
  );
}
