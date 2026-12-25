// What the money widgets and the AI tools say. One place, so they never disagree. Reads only what's
// on this Mac, one copy of it when two paired Macs both keep the same account.
import { oneCopy } from "../daybook.mjs";
import { DAY, dayKey } from "../util.mjs";
import { daysBetween, stepDay } from "../zone.mjs";

/** Every finance source. A second provider adds its id here. */
export const FINANCE = ["lunchmoney"];
const IN = FINANCE.map((s) => `'${s}'`).join(",");
const round = (n) => Math.round(n * 100) / 100;

function rows(store, kind, since = 0) {
  const seen = new Set();
  return oneCopy(store.prep(`SELECT * FROM items WHERE source IN (${IN}) AND kind = ? AND ts >= ?`).all(kind, since), store.deviceId)
    .sort((a, b) => (b.device === store.deviceId) - (a.device === store.deviceId))
    .filter((r) => !seen.has(`${r.source} ${r.ext_id}`) && seen.add(`${r.source} ${r.ext_id}`))
    .map((r) => ({ ...r, meta: JSON.parse(r.meta) }));
}

export const financeOn = (store) => FINANCE.filter((s) => store.source(s).enabled === 1);
export const financeSources = () => FINANCE;

/** { currency, net, assets, debts, day, points: [{ day, net }], accounts } or null. One point a month, then today. */
export function netWorth(store, { months = 12, now = Date.now() } = {}) {
  const from = stepDay(dayKey(now), -Math.round(months * 30.5) - 5);
  const all = rows(store, "networth").map((r) => r.meta).sort((a, b) => (a.day < b.day ? -1 : 1));
  if (!all.length) return null;
  const last = all.at(-1);
  // The last day kept in each month, so a month reads as where it ended.
  const byMonth = new Map(all.filter((w) => w.day >= from).map((w) => [w.day.slice(0, 7), w]));
  const accounts = rows(store, "account")
    .map(({ meta: a }) => ({ name: a.name, institution: a.institution, type: a.type, balance: a.balance, debt: a.debt }))
    .sort((a, b) => a.debt - b.debt || b.balance - a.balance);
  return { currency: last.currency, net: last.net, assets: last.assets, debts: last.debts, day: last.day, points: [...byMonth.values()].map((w) => ({ day: w.day, net: w.net })), accounts };
}

const spent = (m) => !m.income && !m.exclude;
/**
 * Money out in one month by category, biggest first, with what the same days of the month before
 * came to. Transfers, card payments and investment buys are left out. A refund takes away.
 */
export function spending(store, { month = null, now = Date.now(), n = 6 } = {}) {
  const today = dayKey(now);
  const key = month || today.slice(0, 7);
  const current = key === today.slice(0, 7);
  const [y, mo] = key.split("-").map(Number);
  const before = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
  const upTo = current ? Number(today.slice(8)) : 31;
  const tx = rows(store, "transaction", new Date(`${before}-01T00:00:00`).getTime() - DAY).map((r) => ({ ...r.meta, payee: r.title }));
  if (!tx.length) return null;
  const mine = tx.filter((t) => t.day.startsWith(key) && t.day <= (current ? today : `${key}-31`));
  const by = new Map();
  let total = 0;
  let income = 0;
  for (const t of mine) {
    if (t.income && !t.exclude) income -= t.amount;
    if (!spent(t)) continue;
    total += t.amount;
    const c = t.category || "No category";
    const e = by.get(c) || by.set(c, { name: c, amount: 0, count: 0 }).get(c);
    e.amount += t.amount;
    e.count++;
  }
  const last = tx.filter((t) => t.day.startsWith(before) && Number(t.day.slice(8)) <= upTo && spent(t)).reduce((s, t) => s + t.amount, 0);
  const cats = [...by.values()].filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount).map((c) => ({ ...c, amount: round(c.amount) }));
  const rest = cats.slice(n);
  return {
    month: key,
    currency: tx[0].currency,
    total: round(total),
    income: round(income),
    before: round(last),
    day: current ? today : null,
    categories: cats.slice(0, n),
    other: rest.length ? { count: rest.length, amount: round(rest.reduce((s, c) => s + c.amount, 0)) } : null,
    biggest: mine.filter((t) => spent(t) && t.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 5).map((t) => ({ payee: t.payee, amount: t.amount, day: t.day, category: t.category })),
  };
}

/** Repeating charges, dearest a month first: { currency, perMonth, items: [{ payee, amount, every, perMonth, next, category }], quiet: how many on the list had no charge lately }. */
export function subscriptions(store) {
  const every = rows(store, "recurring").map((r) => r.meta).filter(spent);
  const all = every.filter((r) => !r.quiet);
  if (!every.length) return null;
  const items = all.map(({ payee, amount, every: e, perMonth: pm, next, category }) => ({ payee, amount, every: e, perMonth: pm, next: next[0] || null, category })).sort((a, b) => b.perMonth - a.perMonth);
  return { currency: every[0].currency, perMonth: round(items.reduce((s, i) => s + i.perMonth, 0)), items, quiet: every.length - all.length };
}

/** Bills in the next 30 days, soonest first: { currency, total, items: [{ payee, amount, day, in }] }. */
export function bills(store, { now = Date.now(), days = 30 } = {}) {
  const today = dayKey(now);
  const all = rows(store, "recurring").map((r) => r.meta).filter((r) => spent(r) && !r.quiet);
  if (!all.length) return null;
  const items = all
    .flatMap((r) => r.next.filter((d) => d >= today && daysBetween(today, d) <= days).map((day) => ({ payee: r.payee, amount: r.amount, day, in: daysBetween(today, day) })))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.amount - a.amount));
  return { currency: all[0].currency, total: round(items.reduce((s, i) => s + i.amount, 0)), items };
}

const FULL = 12; // months on the chart
const NAMED = 7; // categories before the rest are one
/** One pile per name, biggest first, with the small ones together. */
function piles(by, n = NAMED) {
  const all = [...by].map(([name, amount]) => ({ name, amount: round(amount) })).filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount);
  const rest = all.slice(n);
  return rest.length ? [...all.slice(0, n), { name: `${rest.length} more`, amount: round(rest.reduce((s, c) => s + c.amount, 0)), rest: true }] : all;
}
/**
 * Money in and out for each of the last 12 months: [{ month, partial, income, spent, net, from:
 * [{ name, amount }] by who paid them, to: [{ name, amount }] by category }], oldest first. Transfers,
 * card payments and investment buys are left out. partial is the month that isn't over.
 */
export function months(store, { now = Date.now(), n = FULL } = {}) {
  const today = dayKey(now);
  const [y, mo] = today.split("-").map(Number);
  const keys = Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, mo - n + i, 1)).toISOString().slice(0, 7));
  const by = new Map(keys.map((k) => [k, { income: 0, spent: 0, from: new Map(), to: new Map() }]));
  const add = (map, name, v) => map.set(name, (map.get(name) || 0) + v);
  let first = null; // the first month kept may be missing its start
  for (const r of rows(store, "transaction")) {
    const t = r.meta;
    const key = t.day.slice(0, 7);
    if (!first || t.day < first) first = t.day;
    const m = by.get(key);
    if (!m || t.exclude || t.day > today) continue;
    if (t.income) {
      m.income -= t.amount;
      add(m.from, t.category && !/^(income|other income)$/i.test(t.category) ? t.category : r.title, -t.amount);
    } else {
      m.spent += t.amount;
      add(m.to, t.category || "No category", t.amount);
    }
  }
  if (!first) return null;
  return keys
    .filter((k) => k >= first.slice(0, 7))
    .map((month) => {
      const m = by.get(month);
      return { month, partial: month === keys.at(-1), income: round(m.income), spent: round(m.spent), net: round(m.income - m.spent), from: piles(m.from), to: piles(m.to) };
    });
}

/** Money out on each day from one to another: { currency, by: day -> amount } or null. */
export function spentOn(store, { from, to }) {
  const list = rows(store, "transaction", new Date(`${from}T00:00:00`).getTime() - 2 * DAY).map((r) => r.meta).filter((t) => spent(t) && t.day >= from && t.day <= to);
  const by = new Map();
  for (const t of list) by.set(t.day, round((by.get(t.day) || 0) + t.amount));
  return list.length ? { currency: list[0].currency, by } : null;
}

/** Everything the Finance widget draws: { currency, day, worth: { net, points: [{ day, net }] }, months }. worth or months is null when there's nothing for it. Null with nothing kept at all. */
export function finance(store, { now = Date.now() } = {}) {
  const worth = netWorth(store, { now });
  const list = months(store, { now });
  if (!worth && !list) return null;
  return { currency: worth?.currency || rows(store, "transaction", now - 90 * DAY)[0]?.meta.currency || "USD", day: dayKey(now), worth: worth && { net: worth.net, points: worth.points }, months: list };
}
