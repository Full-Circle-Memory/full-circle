import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RiAddLine, RiFocus3Line, RiSubtractLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { MiniButton, useSize } from "./panel";
import { dates, plural } from "./format";

/** From mapOf in server/src/track.mjs. Visits are newest first. */
export interface Point {
  place: string;
  country: string | null;
  lat: number;
  lon: number;
  home: boolean;
  days: number;
  visits: { from: string; to: string }[];
}

/* The world is a file in the app (scripts/build-map.mjs), so nothing here asks a server where to look. */

/** A line in map units: the world is 1 wide and 1 tall, x to the right and y down. */
interface Line {
  xy: Float64Array;
  box: [number, number, number, number];
}
type World = Record<"land" | "water" | "borders" | "states", Line[]>;

const unitX = (lon: number) => (lon + 180) / 360;
const unitY = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);

/** Steps from one point to the next, packed into text the way encoded polylines are. */
function unpack(text: string, per: number): Line {
  const out: number[] = [];
  const at = [0, 0];
  const box: Line["box"] = [Infinity, Infinity, -Infinity, -Infinity];
  let n = 0,
    shift = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) - 63;
    n |= (c & 31) << shift;
    shift += 5;
    if (c & 32) continue;
    const axis = out.length % 2;
    at[axis] += n & 1 ? ~(n >> 1) : n >> 1;
    const u = axis ? unitY(at[1] / per) : unitX(at[0] / per);
    out.push(u);
    box[axis] = Math.min(box[axis], u);
    box[axis + 2] = Math.max(box[axis + 2], u);
    n = shift = 0;
  }
  return { xy: Float64Array.from(out), box };
}
let world: Promise<World> | null = null;
const loadWorld = () =>
  (world ||= import("./world.json").then(({ default: w }) => {
    const all = (list: string[]) => list.map((t) => unpack(t, w.per));
    return { land: all(w.land), water: all(w.water), borders: all(w.borders), states: all(w.states) };
  }));

/** The middle of what shows, and how many pixels wide the whole world would be. */
interface View {
  x: number;
  y: number;
  s: number;
}

/** Lines as an SVG path in pixels, without what's outside or too small to see. The world repeats sideways. */
function draw(lines: Line[], v: View, w: number, h: number, closed: boolean) {
  const [x0, y0, x1, y1] = [v.x - w / 2 / v.s, v.y - h / 2 / v.s, v.x + w / 2 / v.s, v.y + h / 2 / v.s];
  let d = "";
  for (const { xy, box } of lines) {
    if (box[1] > y1 || box[3] < y0 || Math.max(box[2] - box[0], box[3] - box[1]) * v.s < 1.5) continue;
    for (let turn = -1; turn <= 2; turn++) {
      if (box[0] + turn > x1 || box[2] + turn < x0) continue;
      let px = Infinity,
        py = Infinity;
      for (let i = 0; i < xy.length; i += 2) {
        const x = (xy[i] + turn - x0) * v.s,
          y = (xy[i + 1] - y0) * v.s;
        if (i && i < xy.length - 2 && Math.abs(x - px) + Math.abs(y - py) < 0.7) continue;
        d += `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
        px = x;
        py = y;
      }
      if (closed) d += "Z";
    }
  }
  return d;
}

const TOP = unitY(80),
  BOTTOM = unitY(-57);
const CLOSEST = 42_000; // where the coastline is about as fine as it was drawn
const least = (w: number, h: number) => Math.max(w, h / (BOTTOM - TOP));

/** All their places in view, cut where the widest empty stretch of the world is. */
function fit(at: { x: number; y: number }[], w: number, h: number): View {
  const xs = at.map((p) => p.x),
    ys = at.map((p) => p.y);
  const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min((w - Math.min(110, w * 0.3)) / Math.max(r - l, 0.025), (h - 80) / Math.max(b - t, 0.012), CLOSEST);
  return keep({ x: (l + r) / 2, y: (t + b) / 2, s }, w, h);
}
function keep(v: View, w: number, h: number): View {
  const s = Math.max(least(w, h), Math.min(CLOSEST, v.s));
  const half = h / 2 / s;
  return { s, x: Math.max(0, Math.min(2, v.x)), y: Math.max(TOP + half, Math.min(BOTTOM - half, v.y)) };
}
function unwrap(points: Point[]) {
  const xs = points.map((p) => unitX(p.lon)).sort((a, b) => a - b);
  let cut = xs[0],
    gap = 0;
  xs.forEach((x, i) => {
    const next = i + 1 < xs.length ? xs[i + 1] : xs[0] + 1;
    if (next - x > gap) [gap, cut] = [next - x, next % 1];
  });
  return points.map((p) => ({ x: unitX(p.lon) + (unitX(p.lon) < cut ? 1 : 0), y: unitY(p.lat) }));
}

/** Places that would sit on top of each other share a dot, named after the one they are in now or were in most. */
interface Dot {
  of: number[];
  x: number;
  y: number;
  r: number;
}
const inner = (d: Dot, x: number, y: number, more: number) => Math.hypot(d.x - x, d.y - y) < (d.r + more) * 0.9;
function group(points: Point[], at: { x: number; y: number }[], now: number, v: View, w: number, h: number): Dot[] {
  const total = points.reduce((n, p) => n + p.days, 0);
  const size = (of: number[]) => 4.5 + 9.5 * Math.sqrt(of.reduce((n, i) => n + points[i].days, 0) / total);
  const dots: Dot[] = [];
  points.forEach((_, i) => {
    const x = (at[i].x - v.x) * v.s + w / 2,
      y = (at[i].y - v.y) * v.s + h / 2;
    const near = dots.find((d) => inner(d, x, y, size([i])));
    if (near) {
      near.of.push(i);
      near.r = size(near.of);
    } else dots.push({ of: [i], x, y, r: size([i]) });
  });
  for (const d of dots) if (d.of.includes(now)) d.of = [now, ...d.of.filter((i) => i !== now)];
  return dots;
}

/** How much of a line runs under a name, in steps along it. */
const under = ([a, b]: [Dot, Dot], x: number, y: number, wide: number) => {
  let n = 0;
  const steps = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y) / 4);
  for (let i = 0; i <= steps; i++) {
    const px = a.x + ((b.x - a.x) * i) / steps,
      py = a.y + ((b.y - a.y) * i) / steps;
    if (px > x && px < x + wide && py > y && py < y + 16) n++;
  }
  return n;
};
/** Names where there's room for them, the biggest dots first, on the side with the fewest trip lines. */
function names(dots: Dot[], trips: [Dot, Dot][], points: Point[], w: number, h: number) {
  const taken = dots.map((d) => [d.x - d.r, d.y - d.r, d.x + d.r, d.y + d.r]);
  const out: { text: string; x: number; y: number }[] = [];
  for (const d of dots) {
    const text = points[d.of[0]].place + (d.of.length > 1 ? ` +${d.of.length - 1}` : "");
    const wide = text.length * 6.6 + 2;
    const spots = [
      [d.x + d.r + 5, d.y - 8],
      [d.x - d.r - 5 - wide, d.y - 8],
      [d.x - wide / 2, d.y - d.r - 19],
      [d.x - wide / 2, d.y + d.r + 3],
    ];
    const room = spots.filter(([x, y]) => x > 4 && y > 4 && x + wide < w - 4 && y + 16 < h - 4 && !taken.some((t) => t !== taken[dots.indexOf(d)] && x < t[2] + 2 && x + wide > t[0] - 2 && y < t[3] && y + 16 > t[1]));
    if (!room.length) continue;
    const lines = room.map(([x, y]) => trips.reduce((n, t) => n + under(t, x, y, wide), 0));
    const free = room[lines.indexOf(Math.min(...lines))];
    taken.push([free[0], free[1], free[0] + wide, free[1] + 16]);
    out.push({ text, x: free[0], y: free[1] + 12 });
  }
  return out;
}

/**
 * Their places on a map: a dot each, bigger for more days, and a line for every trip between two.
 * Drag to move it and pinch to zoom, or use the buttons, which go in the card's title row (bar).
 * lit: places to point out, by index.
 */
export function PlaceMap({ points, moves, now, lit, bar }: { points: Point[]; moves: [number, number][]; now: number; lit: number[] | null; bar: HTMLElement | null }) {
  const [ref, { w, h }] = useSize();
  const [map, setMap] = useState<World | null>(null);
  const [moved, setMoved] = useState<View | null>(null); // null shows everything, whatever the size
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    let gone = false;
    loadWorld().then((m) => !gone && setMap(m));
    return () => void (gone = true);
  }, []);

  const at = useMemo(() => unwrap(points), [points]);
  const all = useMemo(() => fit(at, w || 1, h || 1), [at, w, h]);
  const view = moved ? keep(moved, w || 1, h || 1) : all;
  const live = useRef({ view, all, w, h });
  live.current = { view, all, w, h };

  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  /** Glide to a view, or back to everything. */
  const go = useCallback((to: View | null) => {
    cancelAnimationFrame(frame.current);
    setOpen(null);
    const { view: a, all, w, h } = live.current;
    const b = to ? keep(to, w, h) : all;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setMoved(to && b);
    const start = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - start) / 280));
      if (k === 1) return setMoved(to && b);
      const s = a.s * (b.s / a.s) ** (1 - (1 - k) ** 3);
      // Zooming holds one spot still, which is what the eye follows.
      const m = Math.abs(a.s - b.s) < 1 ? 1 - (1 - k) ** 3 : (1 / a.s - 1 / s) / (1 / a.s - 1 / b.s);
      setMoved({ s, x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, []);
  const about = (v: View, by: number, px: number, py: number): View => {
    const { w, h } = live.current;
    const s = Math.max(least(w, h), Math.min(CLOSEST, v.s * by));
    const k = 1 / v.s - 1 / s;
    return { s, x: v.x + (px - w / 2) * k, y: v.y + (py - h / 2) * k };
  };
  const zoom = (by: number) => go(about(view, by, w / 2, h / 2));

  // A trackpad pinch comes in as a wheel with ctrl held. A plain scroll still scrolls the page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      cancelAnimationFrame(frame.current);
      setOpen(null);
      const r = el.getBoundingClientRect();
      const next = about(live.current.view, Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.012), e.clientX - r.left, e.clientY - r.top);
      setMoved(next);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [ref]);

  const held = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);
  const [grab, setGrab] = useState(false);
  const spread = () => {
    const [a, b] = [...held.current.values()];
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, d: 0 };
  };
  const pointer = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button) return;
      cancelAnimationFrame(frame.current);
      if (!held.current.size) dragged.current = false;
      held.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: React.PointerEvent) => {
      const was = held.current.get(e.pointerId);
      if (!was) return;
      if (!dragged.current && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 4) return;
      if (!dragged.current) {
        dragged.current = true;
        setGrab(true);
        setOpen(null);
        ref.current?.setPointerCapture(e.pointerId);
      }
      const a = spread();
      held.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const b = spread();
      const r = ref.current!.getBoundingClientRect();
      const v = live.current.view;
      const next = keep(about({ ...v, x: v.x - (b.x - a.x) / v.s, y: v.y - (b.y - a.y) / v.s }, a.d && b.d ? b.d / a.d : 1, b.x - r.left, b.y - r.top), w, h);
      live.current.view = next;
      setMoved(next);
    },
    onPointerUp: (e: React.PointerEvent) => {
      held.current.delete(e.pointerId);
      if (!held.current.size) setGrab(false);
    },
    onPointerCancel: (e: React.PointerEvent) => {
      held.current.delete(e.pointerId);
      setGrab(false);
    },
  };

  const { x, y, s } = view;
  const paths = useMemo(() => {
    if (!map || !w) return null;
    const v = { x, y, s };
    return { land: draw(map.land, v, w, h, true), water: s > 1500 ? draw(map.water, v, w, h, true) : "", borders: draw(map.borders, v, w, h, false), states: s > 2400 ? draw(map.states, v, w, h, false) : "" };
  }, [map, x, y, s, w, h]);
  const dots = useMemo(() => (w ? group(points, at, now, { x, y, s }, w, h) : []), [points, at, now, x, y, s, w, h]);
  const trips = useMemo(() => {
    const out = new Map<string, [Dot, Dot]>();
    const dotOf = (i: number) => dots.findIndex((d) => d.of.includes(i));
    for (const [a, b] of moves) {
      const [i, j] = [dotOf(a), dotOf(b)].sort((p, q) => p - q);
      if (i !== j && i >= 0) out.set(`${i} ${j}`, [dots[i], dots[j]]);
    }
    return out;
  }, [dots, moves]);
  const labels = useMemo(() => names(dots, [...trips.values()], points, w, h), [dots, trips, points, w, h]);
  const shown = open === null ? null : dots.find((d) => d.of[0] === open);

  return (
    <div ref={ref} {...pointer} onDoubleClick={(e) => {
      const r = e.currentTarget.getBoundingClientRect();
      go(about(view, 2.5, e.clientX - r.left, e.clientY - r.top));
    }} className={cx("relative h-[300px] touch-pan-y overflow-clip rounded-xl bg-background-full select-none @max-[560px]:h-[240px]", grab ? "cursor-grabbing" : "cursor-grab")}>
      {bar &&
        createPortal(
          <>
            <MiniButton label="Zoom out" icon={RiSubtractLine} onClick={() => zoom(1 / 2.2)} disabled={s <= least(w, h) * 1.01} />
            <MiniButton label="Zoom in" icon={RiAddLine} onClick={() => zoom(2.2)} disabled={s >= CLOSEST * 0.99} />
            <MiniButton label="Show every place" icon={RiFocus3Line} onClick={() => go(null)} disabled={!moved} />
          </>,
          bar,
        )}
      {paths && (
        <svg width={w} height={h} className="absolute inset-0" aria-hidden>
          <path d={paths.land} fillRule="evenodd" className="fill-background-tertiary-default" />
          <path d={paths.water} fillRule="evenodd" className="fill-background-full" />
          <path d={paths.states} className="fill-none stroke-background-full opacity-60" strokeWidth={0.75} />
          <path d={paths.borders} className="fill-none stroke-background-full" strokeWidth={1} strokeLinejoin="round" />
          {[...trips].map(([k, [a, b]]) => (
            <line key={k} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="stroke-accent-400" strokeWidth={1.25} />
          ))}
          {dots.map((d) => {
            const on = shown === d || d.of.some((i) => lit?.includes(i));
            return (
              <g key={d.of[0]}>
                {d.of.includes(now) && <circle cx={d.x} cy={d.y} r={d.r + 3.5} className="fill-background-full stroke-accent-500" strokeWidth={1.5} />}
                <circle cx={d.x} cy={d.y} r={d.r} className={cx("stroke-background-full transition-[fill]", on ? "fill-accent-800" : "fill-accent-500")} strokeWidth={1.5} />
              </g>
            );
          })}
          {labels.map((l) => (
            <text key={l.text} x={l.x} y={l.y} className="fill-text-primary stroke-background-full text-[12px] font-medium" strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
              {l.text}
            </text>
          ))}
        </svg>
      )}
      {paths &&
        dots.map((d) => {
          const [i] = d.of;
          const size = Math.max(28, d.r * 2 + 6);
          return (
            <button
              key={i}
              type="button"
              aria-label={d.of.length > 1 ? `${d.of.map((j) => points[j].place).join(", ")}. Zoom in.` : `${points[i].place}, ${plural(points[i].days, "day")}, ${dates(points[i].visits[0].from, points[i].visits[0].to)}`}
              className="absolute -translate-1/2 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              style={{ left: d.x, top: d.y, width: size, height: size }}
              onPointerEnter={(e) => e.pointerType === "mouse" && !held.current.size && setOpen(i)}
              onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(null)}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOpen(i)}
              onBlur={() => setOpen(null)}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={() => {
                if (dragged.current) return;
                if (d.of.length > 1 && s < CLOSEST * 0.99) {
                  const v = fit(d.of.map((j) => at[j]), w, h);
                  go({ ...v, s: Math.max(v.s, s * 2) });
                } else setOpen(i);
              }}
            />
          );
        })}
      {shown && <Bubble dot={shown} points={points} w={w} h={h} />}
    </div>
  );
}

/** What a dot stands for: when they were there, or the places that share it. */
function Bubble({ dot, points, w, h }: { dot: Dot; points: Point[]; w: number; h: number }) {
  const list = dot.of.map((i) => points[i]);
  const [p] = list;
  const rows = list.length > 1 ? list.map((q) => [q.place, plural(q.days, "day")]) : p.visits.map((v) => [dates(v.from, v.to)]);
  const most = 4;
  const some = rows.length > most ? rows.slice(0, most - 1) : rows;
  const tall = 34 + 18 * (some.length + (some.length < rows.length ? 1 : 0));
  const above = dot.y > h / 2;
  const y = Math.max(6, Math.min(h - tall - 6, above ? dot.y - dot.r - 8 - tall : dot.y + dot.r + 8));
  const width = 196;
  return (
    <div className="pointer-events-none absolute z-10 flex flex-col rounded-lg bg-text-primary px-2.5 py-1.5 text-caption-1-regular text-background-full" style={{ width, top: y, left: Math.max(6, Math.min(w - width - 6, dot.x - width / 2)) }}>
      <span className="flex h-[22px] items-center justify-between gap-3">
        <span className="truncate text-caption-1-medium">{list.length > 1 ? `${list.length} places` : p.place}</span>
        {list.length === 1 && <span className="shrink-0 tabular-nums">{plural(p.days, "day")}</span>}
      </span>
      {some.map(([a, b]) => (
        <span key={a} className="flex h-[18px] items-center justify-between gap-3 opacity-75">
          <span className="truncate">{a}</span>
          {b && <span className="shrink-0 tabular-nums">{b}</span>}
        </span>
      ))}
      {some.length < rows.length && <span className="h-[18px] opacity-75">and {rows.length - some.length} more</span>}
    </div>
  );
}
