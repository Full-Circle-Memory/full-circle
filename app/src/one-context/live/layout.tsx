import { useRef, useState } from "react";
import { RiArrowUpDownLine, RiCheckLine, RiCloseLine, RiDraggable } from "@remixicon/react";
import { Switch } from "@/components/base/switch/switch";
import { cx } from "@/utils/cx";
import { api, num, useLive } from "./api";
import { MiniButton } from "./panel";

/** Every overview widget, in the order a new install shows them. half: two fit side by side. about: one line in the panel. */
export const WIDGETS = [
  { id: "ask", group: "Your days", name: "Ask", about: "Ask about anything you've kept", half: false, on: true },
  { id: "loops", group: "Your days", name: "Open loops", about: "Who's waiting, and what you owe", half: true, on: true },
  { id: "day", group: "Your days", name: "Day view", about: "One day, top to bottom", half: true, on: true },
  { id: "week", group: "Your days", name: "Your week", about: "Where the hours went", half: false, on: true },
  { id: "body", group: "Money and health", name: "Health", about: "Sleep, steps and workouts together", half: false, on: false },
  { id: "finance", group: "Money and health", name: "Finance", about: "Income, spending and what's left", half: false, on: false },
  { id: "people", group: "People and places", name: "People", about: "Who you talk with, more or less", half: true, on: true },
  { id: "topics", group: "People and places", name: "Topics lately", about: "What's rising and what's fading", half: true, on: true },
  { id: "places", group: "People and places", name: "Places", about: "A year of trips on a map", half: false, on: true },
] as const;
const GROUPS = ["Your days", "Money and health", "People and places"] as const;
export type WidgetId = (typeof WIDGETS)[number]["id"];
/** The card's id on the page, to scroll to it. */
export const cardId = (id: WidgetId) => `widget-${id}`;
export interface Placed {
  id: WidgetId;
  on: boolean;
}

/** What the server keeps. connected: whether a widget that needs a source has one, so it shows without being switched on. */
interface Saved {
  widgets: Placed[] | null;
  connected: Partial<Record<WidgetId, boolean>>;
}
/** Their saved order, with widgets that came out since then added at the end. */
function place(saved: Placed[] | null, connected: Saved["connected"]): Placed[] {
  const known = (saved || []).filter((w) => WIDGETS.some((x) => x.id === w.id));
  return [...known, ...WIDGETS.filter((x) => !known.some((w) => w.id === x.id)).map(({ id, on }) => ({ id, on: on || !!connected[id] }))];
}

export interface Layout {
  ready: boolean;
  widgets: Placed[];
  save: (w: Placed[]) => void;
}
export function useLayout(): Layout {
  const { data, loading, setData, reload } = useLive<Saved>("/api/layout", ["layout"], 0);
  return {
    ready: !loading,
    widgets: place(data?.widgets || null, data?.connected || {}),
    save: (widgets) => {
      setData((d) => ({ connected: d?.connected || {}, widgets }));
      api("/api/layout", { method: "PUT", body: { widgets } }).catch(reload);
    },
  };
}

/** Switch widgets on and off, or put the ones that are on in order. The overview behind it changes right away. */
export function WidgetsPanel({ layout, onClose, className }: { layout: Layout; onClose: () => void; className?: string }) {
  const [sorting, setSorting] = useState(false);
  return (
    <aside aria-label="Widgets" className={cx("flex flex-col bg-background-secondary-default", className)} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <h2 className="flex shrink-0 items-center gap-1 px-3.5 pt-3.5 pb-1.5 text-body-medium text-text-primary">
        Widgets
        <span className="ms-auto" />
        <MiniButton label={sorting ? "Back to all widgets" : "Change the order"} icon={sorting ? RiCheckLine : RiArrowUpDownLine} onClick={() => setSorting(!sorting)} />
        <MiniButton label="Close" icon={RiCloseLine} onClick={onClose} />
      </h2>
      {sorting ? <Order layout={layout} /> : <Switches layout={layout} />}
    </aside>
  );
}

/** Every widget by what it's about. They stay put, on or off. */
function Switches({ layout: { widgets, save } }: { layout: Layout }) {
  const isOn = (id: WidgetId) => !!widgets.find((w) => w.id === id)?.on;
  const flip = (id: WidgetId, on: boolean) => {
    save(widgets.map((w) => (w.id === id ? { ...w, on } : w)));
    // It can land far down the page, so go to it.
    if (on) setTimeout(() => document.getElementById(cardId(id))?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {GROUPS.map((group) => (
        <section key={group} className="pb-3">
          <h3 className="px-2 pt-1.5 pb-1 text-caption-1-medium text-text-tertiary">{group}</h3>
          {WIDGETS.filter((w) => w.group === group).map((w) => (
            <Switch key={w.id} size="sm" isSelected={isOn(w.id)} onChange={(on) => flip(w.id, on)} className="min-h-[50px] w-full flex-row-reverse justify-between gap-3 rounded-[10px] px-2 py-1.5 hover:bg-background-secondary-hover">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-body-2-regular text-text-primary">{w.name}</span>
                <span className="truncate text-caption-1-regular text-text-tertiary">{w.about}</span>
              </span>
            </Switch>
          ))}
        </section>
      ))}
      <LeftOut />
    </div>
  );
}

/** What every widget skips, from the last 30 days, so nothing goes missing without a word. */
function LeftOut() {
  const { data } = useLive<{ reasons: { id: string; name: string; n: number; of: string[] }[] }>("/api/relevance", ["items", "sources"], 0);
  if (!data?.reasons.length) return null;
  return (
    <section>
      <h3 className="px-2 pt-1.5 pb-1 text-caption-1-medium text-text-tertiary">Left out</h3>
      <p className="px-2 pb-1 text-caption-1-regular text-text-secondary">From the last 30 days. You can still search for all of it.</p>
      <ul>
        {data.reasons.map((r) => (
          <li key={r.id} className="px-2 py-1.5">
            <p className="flex justify-between gap-3 text-body-2-regular text-text-primary">
              {r.name}
              <span className="text-text-tertiary tabular-nums">{num(r.n)}</span>
            </p>
            {r.of.length > 0 && (
              <p className="truncate text-caption-1-regular text-text-tertiary" title={r.of.join(", ")}>
                {r.of.join(", ")}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const ROW = 44;
/** The ones that are on, dragged into order. */
function Order({ layout }: { layout: Layout }) {
  const widgets = layout.widgets.filter((w) => w.on);
  // The ones that are off keep their spots between them.
  const save = (list: Placed[]) => {
    let i = 0;
    layout.save(layout.widgets.map((w) => (w.on ? list[i++] : w)));
  };
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null);
  const start = useRef(0);
  const to = drag ? Math.max(0, Math.min(widgets.length - 1, drag.from + Math.round(drag.dy / ROW))) : -1;
  const move = (from: number, at: number) => {
    if (at < 0 || at >= widgets.length || at === from) return;
    const next = [...widgets];
    next.splice(at, 0, ...next.splice(from, 1));
    save(next);
  };
  const shift = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return Math.max(-i * ROW, Math.min((widgets.length - 1 - i) * ROW, drag.dy));
    if (i > drag.from && i <= to) return -ROW;
    if (i < drag.from && i >= to) return ROW;
    return 0;
  };
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {widgets.map((w, i) => {
        const name = WIDGETS.find((x) => x.id === w.id)!.name;
        const held = drag?.from === i;
        return (
          <li
            key={w.id}
            style={{ height: ROW, transform: `translateY(${shift(i)}px)` }}
            className={cx("relative flex items-center rounded-[10px] pe-2", held ? "z-10 bg-background-full shadow-md" : cx("hover:bg-background-secondary-hover", drag && "transition-transform duration-150"))}
          >
            <button
              type="button"
              aria-label={`Move ${name}. Use the up and down arrow keys.`}
              className={cx("flex h-full w-8 shrink-0 touch-none items-center justify-center rounded-[10px] text-foreground-icon-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring", held ? "cursor-grabbing" : "cursor-grab")}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = e.clientY;
                setDrag({ from: i, dy: 0 });
              }}
              onPointerMove={(e) => held && setDrag({ from: i, dy: e.clientY - start.current })}
              onPointerUp={() => {
                if (held) move(i, to);
                setDrag(null);
              }}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => {
                const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!by) return;
                e.preventDefault();
                move(i, i + by);
              }}
            >
              <RiDraggable className="size-4" aria-hidden />
            </button>
            <span className="min-w-0 flex-1 truncate text-body-2-regular text-text-primary">{name}</span>
          </li>
        );
      })}
    </ul>
  );
}
