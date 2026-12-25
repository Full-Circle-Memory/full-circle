// The new sources in plain lines, for an AI that asked. The widgets read the same summaries, so an
// answer and the dashboard never disagree. Policy decides who gets to call these.
import { bills, netWorth, spending, subscriptions } from "./finance/summary.mjs";
import { EVERY, money } from "./finance/provider.mjs";
import { healthDays, sayDay, sleepNights, steps, weight, workouts } from "./health/summary.mjs";
import { slackWaiting } from "./slack/summary.mjs";
import { DAY, dayKey, dayLabel, fmtDuration, timeLabel } from "./util.mjs";
import { stepDay } from "./zone.mjs";

const noon = (day) => new Date(`${day}T12:00:00`).getTime();
const label = (day) => dayLabel(noon(day));
const section = (title, lines) => (lines.length ? `## ${title}\n${lines.join("\n")}` : null);

export function financeText(store, { month = null, now = Date.now() } = {}) {
  const worth = netWorth(store, { now });
  const out = spending(store, { month, now, n: 12 });
  const subs = subscriptions(store);
  const due = bills(store, { now });
  if (!worth && !out && !subs) return null;
  const parts = [];
  if (worth) {
    const cash = (n) => money(n, worth.currency);
    parts.push(section(`Net worth ${cash(worth.net)}, ${label(worth.day)}`, [`${cash(worth.assets)} held, ${cash(worth.debts)} owed`, ...worth.points.map((p) => `- ${label(p.day)}: ${cash(p.net)}`)]));
    parts.push(section("Accounts", worth.accounts.map((a) => `- ${a.name}${a.institution ? ` (${a.institution})` : ""}: ${cash(a.balance)}${a.debt ? " owed" : ""}, ${a.type}`)));
  }
  if (out) {
    const cash = (n) => money(n, out.currency);
    parts.push(
      section(`Spending in ${out.month}${out.day ? `, through ${label(out.day)}` : ""}: ${cash(out.total)}`, [
        `${out.day ? "Same days the month before" : "The month before"}: ${cash(out.before)}. Income: ${cash(out.income)}. Transfers and card payments are left out.`,
        ...out.categories.map((c) => `- ${c.name}: ${cash(c.amount)} (${c.count})`),
        ...(out.other ? [`- ${out.other.count} more: ${cash(out.other.amount)}`] : []),
        ...(out.biggest.length ? [`Biggest: ${out.biggest.map((b) => `${b.payee} ${cash(b.amount)}`).join(", ")}`] : []),
      ]),
    );
  }
  if (subs?.items.length) parts.push(section(`Subscriptions and repeating bills, about ${money(subs.perMonth, subs.currency)} a month`, subs.items.map((s) => `- ${s.payee}: ${money(s.amount, subs.currency)} ${EVERY(s.every)}${s.next ? `, next ${label(s.next)}` : ""}`)));
  if (due?.items.length) parts.push(section(`Due in the next 30 days: ${money(due.total, due.currency)}`, due.items.map((b) => `- ${label(b.day)}: ${b.payee} ${money(b.amount, due.currency)}`)));
  return parts.filter(Boolean).join("\n\n");
}

export function healthText(store, { n = 14, now = Date.now() } = {}) {
  const from = stepDay(dayKey(now), 1 - n);
  const days = healthDays(store, from);
  const done = workouts(store, from);
  if (!days.length && !done.length) return null;
  const walk = steps(store, { now, n });
  const slept = sleepNights(store, { now, n });
  const w = weight(store, { now, n });
  const hm = (min) => fmtDuration(min * 60);
  return [
    section(
      `Health, last ${n} days`,
      [
        walk?.avg != null && `Steps: ${walk.avg.toLocaleString("en-US")} a day on average. ${walk.streak} days in a row at ${walk.goal.toLocaleString("en-US")} or more.`,
        slept?.avg && `Sleep: ${hm(slept.avg)} a night on average${slept.before ? `, ${hm(slept.before)} in the ${n} nights before` : ""}.`,
        w && `Weight: ${w.now.kg} kg on ${label(w.now.day)}${w.change ? `, ${w.change > 0 ? "up" : "down"} ${Math.abs(w.change)} kg since ${label(w.points[0].day)}` : ""}.`,
        done.length && `Workouts: ${done.length}, ${hm(done.reduce((s, x) => s + (x.minutes || 0), 0))} in all.`,
      ].filter(Boolean),
    ),
    section("Workouts", done.map((x) => `- ${label(x.day)}: ${x.name}, ${Math.round(x.minutes || 0)} min${x.km ? `, ${x.km} km` : ""}${x.kcal ? `, ${x.kcal} kcal` : ""}`)),
    section("Day by day", days.map((d) => `- ${label(d.day)}: ${sayDay(d).join(". ")}`)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const when = (ts) => `${dayLabel(ts)} ${timeLabel(ts)}`;
export function slackText(store) {
  const list = slackWaiting(store);
  return section(`${list.length} waiting in Slack`, list.slice(0, 25).map((s) => `- ${s.who} in ${s.kind === "dm" ? "a DM" : s.title}${s.team ? ` (${s.team})` : ""}, ${when(s.ts)}: ${s.text}`));
}

/** Open loops as the Overview lists them, from the sources this AI may read. */
export function loopsText(loops) {
  const line = (l) =>
    `- ${[l.who, l.title].filter(Boolean).join(": ") || l.text}${l.due ? `, due ${label(l.due)}` : ""} (${l.kind}, ${l.source}, ${when(l.ts)})${l.more ? `, and ${l.more} more about it` : ""}${l.text && (l.who || l.title) ? `\n  ${l.text}` : ""}`;
  const side = (id) => loops.filter((l) => l.side === id).map(line);
  return [section("People waiting on the user", side("them")), section("Things the user said they'd do", side("you"))].filter(Boolean).join("\n\n");
}
