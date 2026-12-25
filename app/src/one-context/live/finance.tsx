// Money on one chart: what came in and went out each month, with what was kept as a line over both.
import { useRef } from "react";
import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { dayKey } from "./api";
import { Fed, type Props } from "./fed";
import { fmt, local } from "./format";
import { AXIS, Fact, Legend, line, MiniButton, Plot, Reading, useRead, useSize, Views, type Tip } from "./panel";
import { useParam, useView } from "./param";

interface Part {
  name: string;
  amount: number;
  /** The small ones added up, not one category. */
  rest?: boolean;
}
interface Month {
  month: string;
  partial: boolean;
  income: number;
  spent: number;
  net: number;
  from: Part[];
  to: Part[];
}
/** From server/src/finance/summary.mjs. Any part with nothing kept for it is null. */
interface Finance {
  currency: string;
  worth: { net: number; points: { day: string; net: number }[] } | null;
  months: Month[] | null;
}

const cash = (n: number, currency: string) => n.toLocaleString("en-US", { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 0 });
const short = (n: number, currency: string) => n.toLocaleString("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
const date = (d: string) => fmt(d, { month: "short", day: "numeric" });
const nameOf = (month: string, o: Intl.DateTimeFormatOptions = { month: "long" }) => fmt(`${month}-01`, o);
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1];
/** Two to four round amounts between two others. */
function marks(lo: number, hi: number) {
  const rough = (hi - lo) / 3 || 1;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const by = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough)!;
  return Array.from({ length: 6 }, (_, i) => (Math.ceil(lo / by) + i) * by).filter((v) => v <= hi);
}

const VIEWS = ["months", "categories", "worth"] as const;
const NAMES = { months: "By month", categories: "By category", worth: "Net worth" };

export function FinanceCard({ st, tip }: Props) {
  return (
    <Fed<Finance> st={st} tip={tip} id="lunchmoney" title="Finance" path="finance" height={360} hint="Transfers, card payments and investments don't count as income or spending. Usual is the middle of your full months, and what's kept is the gap between them." invite="Connect Lunch Money and your income, spending and net worth show up here." empty="Your money shows up here once Lunch Money has an account or a purchase.">
      {(d) => <Money {...d} tip={tip} />}
    </Fed>
  );
}

function Money({ currency, worth, months, tip }: Finance & { tip: Tip }) {
  const has = VIEWS.filter((v) => (v === "worth" ? worth : months));
  const [view, pick] = useView("finance", has);
  const [month, setMonth] = useParam("month");
  const props = { currency, views: { label: "What Finance shows", value: view, onChange: pick, options: has.map((v) => [v, NAMES[v]] as [typeof v, string]) } };
  if (view === "worth") return <Worth {...worth!} {...props} />;
  if (view === "categories") {
    const at = months!.findIndex((m) => m.month === month);
    return <Categories {...props} months={months!} at={at < 0 ? months!.length - 1 : at} setAt={(i) => setMonth(i === months!.length - 1 ? null : months![i].month)} tip={tip} />;
  }
  return (
    <Months
      {...props}
      months={months!}
      open={(m) => {
        setMonth(m === months!.at(-1)!.month ? null : m);
        pick("categories");
      }}
    />
  );
}
interface View {
  currency: string;
  views: Omit<React.ComponentProps<typeof Views<(typeof VIEWS)[number]>>, "children">;
}

const H = 236;
/** Income and spending side by side for each month, and what was kept as a line on the same scale. */
function Months({ months, currency, views, open }: View & { months: Month[]; open: (month: string) => void }) {
  const [ref, { w }] = useSize();
  const left = 44,
    floor = H - 24,
    top = 22,
    slot = (w - left) / months.length;
  const x = months.map((_, i) => left + slot * (i + 0.5));
  const { at, bind } = useRead(x, ref);
  const down = useRef<number | null>(null);

  // One huge month would flatten the rest, so its bar is cut at the top and says its amount.
  const [first, second = first] = months.map((m) => Math.max(m.income, m.spent)).sort((a, b) => b - a);
  const cap = first > second * 2 && second > 0 ? second * 1.2 : first;
  const lo = Math.min(0, ...months.map((m) => m.net));
  const y = (v: number) => floor - ((Math.max(lo, v) - lo) / (cap - lo || 1)) * (floor - top);
  const bw = Math.min(16, Math.max(4, (slot - 10) / 2));
  const bar = (v: number, x0: number) => {
    const h = Math.max(v > 0 ? 2 : 0, y(0) - Math.max(top, y(v)));
    const r = Math.min(3, h);
    return `M${x0} ${y(0)}v${r - h}q0-${r} ${r}-${r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`;
  };
  // What was kept in a cut month is off the chart too, so its point waits at the top.
  const net = months.map((m, i) => [x[i], Math.max(top + 5, y(m.net))] as [number, number]);
  const end = months.at(-1)!;
  // The month that isn't over is drawn apart: it still has days to go.
  const solid = end.partial ? net.slice(0, -1) : net;
  const full = months.filter((m) => !m.partial);
  const [earns, spends] = (["income", "spent"] as const).map((k) => middle(full.map((m) => m[k])) || 0);
  const usual = (n: number) => (full.length > 2 ? `usually ${short(n, currency)}` : undefined);
  const seen = at === null ? null : months[at];
  return (
    <>
      <Views {...views}>
        <Fact big n={cash(Math.abs(end.net), currency)}>
          {end.net < 0 ? "more spent than earned" : "kept"} {end.partial ? "so far " : ""}in {nameOf(end.month)}
        </Fact>
      </Views>
      <Legend
        keys={[
          { name: "Income", note: usual(earns), mark: "bg-data-1" },
          { name: "Spending", note: usual(spends), mark: "bg-data-2" },
          { name: "Kept", note: usual(earns - spends), mark: "bg-text-primary", line: true },
        ]}
      />
      <div ref={ref} className="relative mt-3" style={{ height: H }}>
        {w > 0 && (
          <Plot
            w={w}
            h={H}
            label={`Income, spending and what was kept for ${months.length} months.`}
            bind={{
              ...bind,
              // A tap shows the numbers first, so only a mouse opens the month.
              onPointerDown: (e: React.PointerEvent) => {
                down.current = e.pointerType === "mouse" ? at : null;
                bind.onPointerDown(e);
              },
              onClick: () => down.current !== null && open(months[down.current].month),
              onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" && seen ? open(seen.month) : bind.onKeyDown(e)),
              style: { cursor: "pointer" },
            }}
          >
            {at !== null && <rect x={x[at] - slot / 2} width={slot} y={0} height={H} rx={6} className="fill-text-primary" opacity={0.06} />}
            {marks(lo, cap).map((v) => (
              <g key={v}>
                <line x1={left} x2={w} y1={y(v)} y2={y(v)} className={v ? "stroke-separator-border" : "stroke-text-tertiary"} />
                <text x={0} y={y(v) + 4} className={AXIS}>
                  {short(v, currency)}
                </text>
              </g>
            ))}
            {months.map((m, i) => (
              <g key={m.month} opacity={m.partial ? 0.55 : 1}>
                <path d={bar(m.income, x[i] - bw - 1)} className="fill-data-1" />
                <path d={bar(m.spent, x[i] + 1)} className="fill-data-2" />
                {(["income", "spent"] as const).map((k, j) => m[k] > cap && <path key={k} d={`M${x[i] - (j ? 0 : bw + 2)} ${top + 16}l${bw + 2}-6`} className="stroke-background-secondary-default" strokeWidth={3} />)}
                {Math.max(m.income, m.spent) > cap && (
                  <text x={x[i]} y={top - 7} textAnchor={x[i] < left + 70 ? "start" : x[i] > w - 70 ? "end" : "middle"} className="fill-text-primary text-[11px] font-medium">
                    {(["income", "spent", "net"] as const).filter((k) => m[k] > cap).map((k) => `${short(m[k], currency)} ${{ income: "in", spent: "out", net: "kept" }[k]}`).join(", ")}
                  </text>
                )}
              </g>
            ))}
            <g fill="none" strokeLinejoin="round" strokeLinecap="round">
              {/* A ring of the card's own color keeps the line apart from the bars under it. */}
              <path d={line(net)} className="stroke-background-secondary-default" strokeWidth={5} />
              <path d={line(solid)} className="stroke-text-primary" strokeWidth={2} />
              {end.partial && net.length > 1 && <path d={line(net.slice(-2))} className="stroke-text-primary" strokeWidth={2} strokeDasharray="1 5" />}
              {net.map(([cx0, cy], i) => (
                <circle key={i} cx={cx0} cy={cy} r={i === at ? 5 : 3.5} className={months[i].net > cap ? "fill-background-secondary-default stroke-text-primary" : "fill-text-primary stroke-background-secondary-default"} strokeWidth={2} />
              ))}
            </g>
            {months.map(
              (m, i) =>
                (slot > 30 || (months.length - 1 - i) % 2 === 0) && (
                  <text key={m.month} x={x[i]} y={H - 5} textAnchor="middle" className={cx("text-[11px]", i === months.length - 1 ? "fill-text-primary" : "fill-text-tertiary")}>
                    {nameOf(m.month, { month: "short" })}
                  </text>
                ),
            )}
          </Plot>
        )}
        {seen && at !== null && w > 0 && (
          <Reading
            x={x[at]}
            width={w}
            gap={slot / 2 + 6}
            title={`${nameOf(seen.month, { month: "long", year: "numeric" })}${seen.partial ? " so far" : ""}`}
            rows={[
              { name: "Income", value: cash(seen.income, currency), mark: "bg-data-1" },
              { name: "Spending", value: cash(seen.spent, currency), mark: "bg-data-2" },
              { name: "Kept", value: cash(seen.net, currency), mark: "bg-text-primary" },
              ...(seen.to[0] ? [{ name: `Most on ${seen.to[0].name}`, value: cash(seen.to[0].amount, currency) }] : []),
            ]}
          />
        )}
      </div>
    </>
  );
}

/** One month: two bars on one scale, split by where it came from and where it went. */
function Categories({ months, at, setAt, currency, views, tip }: View & { months: Month[]; at: number; setAt: (i: number) => void; tip: Tip }) {
  const m = months[at];
  const sum = (list: Part[]) => list.reduce((s, p) => s + Math.max(0, p.amount), 0);
  const most = Math.max(sum(m.from), sum(m.to), 1);
  const rows = [
    { name: "Income", total: m.income, parts: m.from, color: "bg-data-1" },
    { name: "Spending", total: m.spent, parts: m.to, color: "bg-data-2" },
  ];
  // A category that got more back than it cost has no bar, so it's a line under the ones that do.
  const back = (r: (typeof rows)[number]) => r.total - sum(r.parts);
  // The biggest is the full color and the rest step down to a third of it.
  const shade = (i: number, n: number) => ({ opacity: 1 - (i / Math.max(3, n - 1)) * 0.7 });
  return (
    <>
      <Views {...views}>
        <div className="flex items-center gap-1">
          <Fact big n={nameOf(m.month)}>
            {m.partial ? "so far" : m.month.slice(0, 4)}
          </Fact>
          <span className="ms-2 flex">
            <MiniButton label="Month before" icon={RiArrowLeftSLine} onClick={() => setAt(at - 1)} disabled={!at} />
            <MiniButton label="Month after" icon={RiArrowRightSLine} onClick={() => setAt(at + 1)} disabled={at === months.length - 1} />
          </span>
        </div>
      </Views>
      <div className="flex flex-col gap-5">
        {rows.map((r) => (
          <div key={r.name}>
            <p className="flex items-baseline justify-between text-body-2-medium text-text-primary">
              {r.name}
              <span className="tabular-nums">{cash(r.total, currency)}</span>
            </p>
            <div className="mt-1.5 flex h-7 gap-0.5">
              {r.parts.map((p, i) => p.amount > 0 && <span key={p.name} className={cx("min-w-0.5 first:rounded-s-[4px] last:rounded-e-[4px]", r.color)} style={{ width: `${(p.amount / most) * 100}%`, ...shade(i, r.parts.length) }} {...tip(`${p.name}: ${cash(p.amount, currency)}`)} />)}
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-x-8 text-body-2-regular @[480px]:grid-cols-2">
              {r.parts.map((p, i) => (
                <div key={p.name} className="flex h-7 min-w-0 items-center gap-2">
                  <span aria-hidden className={cx("size-2.5 shrink-0 rounded-[3px]", r.color)} style={shade(i, r.parts.length)} />
                  <dt className={cx("min-w-0 flex-1 truncate", p.rest ? "text-text-secondary" : "text-text-primary")}>{p.name}</dt>
                  <dd className="text-text-secondary tabular-nums">{cash(p.amount, currency)}</dd>
                </div>
              ))}
              {back(r) <= -1 && (
                <div className="flex h-7 min-w-0 items-center gap-2 ps-4.5">
                  <dt className="min-w-0 flex-1 truncate text-text-secondary">{r.name === "Income" ? "Paid back" : "Refunds"}</dt>
                  <dd className="text-text-secondary tabular-nums">{cash(back(r), currency)}</dd>
                </div>
              )}
            </dl>
          </div>
        ))}
      </div>
    </>
  );
}

function Worth({ net, points, currency, views }: View & NonNullable<Finance["worth"]>) {
  const [ref, { w }] = useSize();
  const left = 48,
    floor = H - 24,
    end = points.length - 1;
  const t = points.map((p) => local(p.day).getTime());
  const lo = Math.min(...points.map((p) => p.net));
  const hi = Math.max(...points.map((p) => p.net));
  const x = points.map((_, i) => left + ((t[i] - t[0]) / Math.max(1, t[end] - t[0])) * (w - left - 6));
  const y = (v: number) => (hi > lo ? floor - 14 - ((v - lo) / (hi - lo)) * (floor - 26) : floor / 2);
  const { at, bind } = useRead(x, ref);

  const change = net - points[0].net;
  const year = t[end] - t[0] > 330 * 864e5;
  const said = !end ? "net worth" : `net worth, ${Math.round(change) === 0 ? "the same as" : `${change > 0 ? "up" : "down"} ${cash(Math.abs(change), currency)}`} ${year ? (change ? "in a year" : "a year ago") : `${change ? "since" : "in"} ${date(points[0].day)}`}`;
  // Every month when there's room, every third when there isn't. Never on top of Today.
  const every = Math.max(1, Math.ceil((points.length * 48) / Math.max(1, w - left)));
  return (
    <>
      <Views {...views}>
        <Fact big n={cash(net, currency)}>
          {said}
        </Fact>
      </Views>
      {end > 0 && (
        <div ref={ref} className="relative" style={{ height: H }}>
          {w > 0 && (
            <Plot w={w} h={H} bind={bind} label={`Net worth, ${points.length} months.`}>
              {marks(lo, hi).map((v) => (
                <g key={v}>
                  <line x1={left} x2={w} y1={y(v)} y2={y(v)} className="stroke-separator-border" />
                  <text x={0} y={y(v) + 4} className={AXIS}>
                    {short(v, currency)}
                  </text>
                </g>
              ))}
              {at !== null && <line x1={x[at]} x2={x[at]} y1={0} y2={floor} className="stroke-text-tertiary" />}
              <path d={line(points.map((p, i) => [x[i], y(p.net)]))} fill="none" className="stroke-text-primary" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {[...new Set([at ?? end, end])].map((i) => (
                <circle key={i} cx={x[i]} cy={y(points[i].net)} r={5} className="fill-text-primary stroke-background-secondary-default" strokeWidth={2} />
              ))}
              {points.map(
                (p, i) =>
                  (i === end || (i % every === 0 && x[end] - x[i] > 60)) && (
                    <text key={p.day} x={x[i]} y={H - 5} textAnchor={i === end ? "end" : i ? "middle" : "start"} className={AXIS}>
                      {i < end ? fmt(p.day, { month: "short" }) : p.day === dayKey(Date.now()) ? "Today" : date(p.day)}
                    </text>
                  ),
              )}
            </Plot>
          )}
          {at !== null && w > 0 && (
            <Reading
              x={x[at]}
              width={w}
              title={fmt(points[at].day, { month: "short", day: "numeric", year: "numeric" })}
              rows={[{ name: "Net worth", value: cash(points[at].net, currency), mark: "bg-text-primary" }, ...(at ? [{ name: `Since ${date(points[at - 1].day)}`, value: `${points[at].net >= points[at - 1].net ? "+" : ""}${cash(points[at].net - points[at - 1].net, currency)}` }] : [])]}
            />
          )}
        </div>
      )}
    </>
  );
}
