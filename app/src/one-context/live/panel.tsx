import { useEffect, useRef, useState, type ReactNode } from "react";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";

export type Tip = (text: string) => object;

/** One shared hover label for every mark and word. A line break in the text starts a new line. */
export function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; below: boolean; text: string } | null>(null);
  const bind: Tip = (text) => ({
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return; // a tap would leave it stuck open
      const r = e.currentTarget.getBoundingClientRect();
      // Kept clear of the window edges, whatever it hangs from.
      const below = r.top < 40 + 18 * text.split("\n").length;
      setTip({ x: Math.max(140, Math.min(window.innerWidth - 140, r.left + r.width / 2)), y: below ? r.bottom : r.top, below, text });
    },
    onPointerLeave: () => setTip(null),
  });
  const node = tip && (
    <span
      className={cx(
        "pointer-events-none fixed z-50 w-max max-w-[260px] -translate-x-1/2 rounded-lg bg-text-primary px-2.5 py-1 text-caption-1-regular whitespace-pre-line text-background-full",
        tip.below ? "translate-y-2" : "-translate-y-[calc(100%+8px)]",
        !tip.text.includes("\n") && "text-center",
      )}
      style={{ left: tip.x, top: tip.y }}
    >
      {tip.text}
    </span>
  );
  return { bind, node };
}

export function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Reads a chart one point at a time, by hover, tap or arrow keys. xs: where each point sits. bind goes on the svg, box on what holds it. */
export function useRead(xs: number[], box: React.RefObject<HTMLElement | null>) {
  const [at, setAt] = useState<number | null>(null);
  const last = xs.length - 1;
  // A tap elsewhere puts it away; a mouse does it by leaving.
  useEffect(() => {
    if (at === null) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setAt(null);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [at, box]);
  const pick = (e: React.PointerEvent) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(xs.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(xs[best] - x) ? i : best), 0));
  };
  const bind = {
    role: "img",
    tabIndex: 0,
    onPointerMove: pick,
    onPointerDown: pick,
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === "mouse" && setAt(null),
    onBlur: () => setAt(null),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") return setAt(null);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      setAt((v) => Math.max(0, Math.min(last, v === null ? last : v + step)));
    },
  };
  return { at: at !== null && at <= last ? at : null, bind };
}

/** The drawing under a chart: reads with the keyboard, and takes the pointer everywhere. */
export function Plot({ w, h, bind, label, children }: { w: number; h: number; bind: object; label: string; children: ReactNode }) {
  return (
    <svg width={w} height={h} {...bind} aria-label={`${label} Use the arrow keys to read it.`} className="block touch-pan-y overflow-visible rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
      <rect width={w} height={h} fill="transparent" />
      {children}
    </svg>
  );
}
export const AXIS = "fill-text-tertiary text-[11px]";

export interface Key {
  name: string;
  note?: string;
  /** The color class of the mark. */
  mark: string;
  /** A line is drawn as a line, anything else as a square. */
  line?: boolean;
}
/** What each color stands for, with what is normal for it. */
export function Legend({ keys }: { keys: Key[] }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-caption-1-regular text-text-secondary">
      {keys.map((k) => (
        <li key={k.name} className="flex items-center gap-1.5">
          <span aria-hidden className={cx("shrink-0", k.line ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-[3px]", k.mark)} />
          <span className="text-text-primary">{k.name}</span>
          {k.note}
        </li>
      ))}
    </ul>
  );
}

/** What a chart says at one point, beside it on whichever side has room. mark: the color class of that line or bar. bottom: how far up it starts, to leave a short chart in view. */
export function Reading({ x, width, gap = 12, bottom, title, rows }: { x: number; width: number; gap?: number; bottom?: number; title: string; rows: { name: string; value?: string; mark?: string }[] }) {
  const W = 200;
  const side = x + gap + W <= width ? x + gap : x - gap - W;
  return (
    <div role="status" className="pointer-events-none absolute z-10 flex flex-col gap-1 rounded-xl bg-background-full px-3 py-2.5 text-caption-1-regular text-text-secondary shadow-lg" style={{ width: W, ...(bottom === undefined ? { top: 0 } : { bottom }), left: Math.max(0, Math.min(width - W, side)) }}>
      <p className="text-caption-1-medium text-text-primary">{title}</p>
      {rows.map((r, i) => (
        <p key={i} className="flex items-center gap-2">
          {r.mark && <span aria-hidden className={cx("h-[3px] w-2.5 shrink-0 rounded-full", r.mark)} />}
          <span className="min-w-0 flex-1 truncate">{r.name}</span>
          <span className="shrink-0 text-text-primary tabular-nums">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

/** The top of a card with more than one view: what it says, and the views. */
export function Views<T extends string>({ label, value, onChange, options, children }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][]; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4">
      <div className="min-w-0">{children}</div>
      {options.length > 1 && (
        <SegmentedControl aria-label={label} selectedKeys={[value]} onSelectionChange={(k) => k.size && onChange([...k][0] as T)}>
          {options.map(([id, name]) => (
            <SegmentedControlItem key={id} id={id}>
              {name}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
    </div>
  );
}

/** The one number a part of a card is about, with what it means next to it. */
export const Fact = ({ n, big, children }: { n: string; big?: boolean; children?: ReactNode }) => (
  <p className="flex flex-wrap items-baseline gap-x-2">
    <span className={cx("font-semibold tracking-tight text-text-primary tabular-nums", big ? "text-[28px] leading-[34px]" : "text-[17px] leading-6")}>{n}</span>
    <span className="text-body-2-regular text-text-secondary">{children}</span>
  </p>
);

/** Straight lines through the points, split where a day is missing. A point on its own stays a dot. */
export const runs = (points: ([number, number] | null)[]) =>
  points.reduce<[number, number][][]>((all, p, i) => {
    if (p) i && points[i - 1] ? all.at(-1)!.push(p) : all.push([p]);
    return all;
  }, []);
export const line = (run: [number, number][]) => run.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

/** A widget's card. hint: how the numbers are picked, on hover of the title. actions: small controls at the end. */
export function Panel({ title, hint, tip, aside, actions, children }: { title: string; hint?: string; tip?: Tip; aside?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <section className="flex h-full min-w-0 flex-col gap-3 rounded-[20px] bg-background-secondary-default px-[18px] py-4">
      <h3 className="flex h-5 items-center gap-2 text-body-2-medium text-text-secondary">
        <span className="truncate" {...(hint && tip ? tip(hint) : {})}>
          {title}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1 text-caption-1-regular text-text-tertiary">
          {aside}
          {actions && <span className="-me-[7px] flex items-center gap-1">{actions}</span>}
        </span>
      </h3>
      {children}
    </section>
  );
}

export function Quiet({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-start justify-center gap-2 py-2">
      <p className="text-body-2-regular text-text-tertiary">{children}</p>
      {action}
    </div>
  );
}

/** A small icon control in a card's title row. */
export function MiniButton({ label, icon: Icon, onClick, disabled }: { label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="-my-1.5 flex size-8 cursor-pointer items-center justify-center rounded-[9px] text-foreground-icon-secondary outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
    >
      <Icon className="size-[18px]" />
    </button>
  );
}
