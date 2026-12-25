// Lunch Money, through its own API with a token the person makes in its settings. Every call is a GET.
import { daysBetween, stepDay } from "../../zone.mjs";
import { dayKey } from "../../util.mjs";

const V1 = "https://dev.lunchmoney.app/v1";
const V2 = "https://api.lunchmoney.dev/v2";
const NO = "Lunch Money didn't accept that token. Make a new one and paste it again";
const DEBTS = new Set(["credit", "loan", "other liability"]);
// Money moving between someone's own accounts, when they never marked the category that way.
const TRANSFER = /\btransfers?\b|credit card payment/i;

async function get(token, url) {
  let r;
  try {
    r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error("Couldn't reach Lunch Money. Check your connection");
  }
  const body = await r.json().catch(() => null);
  if (r.status === 401 || r.status === 403 || /access token/i.test(body?.message || "")) throw Object.assign(new Error(NO), { auth: true });
  if (r.status === 429) throw new Error("Lunch Money asked us to slow down. It will try again soon");
  if (!r.ok || body?.error) throw new Error("Lunch Money couldn't answer right now");
  return body;
}

// A card being paid off reads like spending when the bank's line got a guessed category.
const CARD_PAYMENT = /\b(american ?express|amex|chase|citi(bank)?|capital one|discover|barclay\w*|wells fargo)\b.*\b(transfer|payment|pymt|autopay|e-?pay)\b/i;
const moved = (category, payee) => TRANSFER.test(category || "") || CARD_PAYMENT.test(payee || "");
const PERIOD = { day: 1, week: 7, month: 30.44, year: 365.25 };
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const typeFor = (t) => ({ cash: "cash", depository: "cash", credit: "credit", investment: "investment", brokerage: "investment", loan: "loan", "other liability": "loan", "real estate": "property", vehicle: "property", cryptocurrency: "crypto", crypto: "crypto" })[String(t).toLowerCase()] || "other";

function account(a, id, type) {
  return {
    id,
    name: a.display_name || a.name,
    institution: a.institution_name || null,
    type: typeFor(type),
    subtype: a.subtype || a.subtype_name || null,
    balance: num(a.to_base ?? a.balance),
    debt: DEBTS.has(String(type).toLowerCase()),
    currency: a.currency || null,
    updatedAt: Date.parse(a.balance_last_update || a.balance_as_of || "") || null,
  };
}

/** The day a repeating charge lands after this one. Jan 31 every month means Feb 28, then Mar 31. */
export function stepEvery(anchor, { n, unit }, times) {
  if (unit === "day" || unit === "week") return stepDay(anchor, n * times * (unit === "week" ? 7 : 1));
  const [y, m, d] = anchor.split("-").map(Number);
  const months = m - 1 + n * times * (unit === "year" ? 12 : 1);
  const last = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, months, Math.min(d, last))).toISOString().slice(0, 10);
}

export function nextDays(anchor, every, today, count = 3) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(anchor || "")) return [];
  const start = anchor.slice(0, 10);
  const days = PERIOD[every.unit] * every.n;
  let i = Math.max(0, Math.floor((Date.parse(today) - Date.parse(start)) / 864e5 / days) - 1);
  const out = [];
  for (; out.length < count; i++) {
    const day = stepEvery(start, every, i);
    if (day >= today) out.push(day);
  }
  return out;
}

/** { n, unit } from Lunch Money's words, old ("every 2 weeks") or new (granularity and quantity). */
export function everyOf(cadence, granularity, quantity) {
  if (PERIOD[granularity]) return { n: Math.max(1, num(quantity) || 1), unit: granularity };
  const c = String(cadence || "monthly").toLowerCase();
  if (c === "twice a month") return { n: 2, unit: "week" };
  if (c === "twice a year") return { n: 6, unit: "month" };
  const n = Number(/every (\d+)/.exec(c)?.[1]) || (/every other/.test(c) ? 2 : 1);
  return { n, unit: /day|daily/.test(c) ? "day" : /week/.test(c) ? "week" : /year|annual/.test(c) ? "year" : "month" };
}

const same = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/**
 * What still repeats. Lunch Money's list holds what someone set up by hand, often long ago, and each
 * charge says which pattern it noticed. Put together: a charge that came at least twice and is not
 * overdue counts. Something on the list with no charge lately stays, marked quiet.
 */
export function recurringFrom(list, raw, today, nameOf = new Map()) {
  const by = new Map();
  for (const t of raw) {
    if (!t.recurring_id || t.exclude_from_totals || t.is_income || num(t.to_base) <= 0 || moved(t.category_name, t.payee) || /\btransfer\b/i.test(t.payee || "")) continue;
    const payee = t.recurring_payee || t.payee;
    const e = by.get(same(payee)) || by.set(same(payee), { payee, charges: [] }).get(same(payee));
    e.charges.push(t);
  }
  const out = [];
  const onList = new Map(list.map((r) => [same(r.payee), r]));
  for (const [key, { payee, charges }] of by) {
    charges.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = charges.at(-1);
    const every = everyOf(last.recurring_cadence, last.recurring_granularity, last.recurring_quantity);
    const overdue = daysBetween(last.date, today) > PERIOD[every.unit] * every.n * 1.5;
    if (overdue || (charges.length < 2 && !onList.has(key))) continue;
    onList.delete(key);
    out.push({ id: `p-${key.replaceAll(" ", "-")}`, payee, amount: num(last.to_base), income: false, exclude: false, quiet: false, every, next: nextDays(stepEvery(last.date, every, 1), every, today), last: last.date, category: last.category_name || null });
  }
  for (const r of onList.values()) {
    const every = everyOf(r.cadence, r.granularity, r.quantity);
    const amount = num(r.to_base ?? r.amount);
    const paid = Object.entries(r.occurrences || {}).filter(([, tx]) => tx?.length).map(([day]) => day).sort();
    const next = nextDays(r.billing_date, every, today, 4).filter((d) => !paid.includes(d) && (!r.end_date || d <= r.end_date)).slice(0, 3);
    if (!next.length) continue;
    out.push({ id: r.id, payee: r.payee || r.description || "Recurring", amount, income: !!r.is_income || amount < 0, exclude: !!r.exclude_from_totals, quiet: !paid.length, every, next, last: paid.at(-1) || null, category: nameOf.get(r.category_id) || null });
  }
  return out;
}

export function transactionOf(t) {
  const category = t.category_name || null;
  return {
    id: t.id,
    day: t.date,
    payee: t.display_name || t.payee || t.original_name,
    amount: num(t.to_base ?? t.amount),
    category,
    income: !!t.is_income,
    exclude: !!t.exclude_from_totals || (!t.is_income && moved(category, t.payee)),
    pending: !!t.is_pending,
    account: t.account_display_name || t.plaid_account_name || t.asset_name || null,
    recurringId: t.recurring_id || null,
    notes: t.display_notes || t.notes || null,
  };
}

/** Month-end totals from Lunch Money's own balance history. This month is left to today's balances. */
export function historyOf(sources, debtIds, today) {
  const months = new Map();
  for (const s of sources) {
    const src = s.source || {};
    const debt = debtIds.has(String(src.plaid_account_id ?? src.manual_account_id ?? src.asset_id ?? src.account_id ?? "")) || DEBTS.has(String(src.account_type || "").toLowerCase());
    for (const b of s.balances || []) {
      const key = String(b.month).slice(0, 7);
      if (key >= today.slice(0, 7)) continue;
      const m = months.get(key) || months.set(key, { assets: 0, debts: 0 }).get(key);
      m[debt ? "debts" : "assets"] += num(b.to_base ?? b.balance);
    }
  }
  return [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, m]) => {
    const [y, mo] = key.split("-").map(Number);
    return { day: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10), ...m };
  });
}

export default {
  id: "lunchmoney",
  name: "Lunch Money",
  catalog: "lunchmoney",
  secret: "lunchmoney",
  tokenUrl: "https://my.lunchmoney.app/developers",
  tokenHint: "In Lunch Money, open Settings, then Developers, and request an access token",
  history: 730,

  async check(token) {
    const me = await get(token, `${V1}/me`);
    return { name: me.budget_name || me.user_name || "Lunch Money", currency: String(me.primary_currency || "usd").toUpperCase() };
  },

  async pull(token, { from, to }) {
    const today = dayKey(Date.now());
    const [plaid, assets, crypto, recurring, balances, categories] = [
      await get(token, `${V1}/plaid_accounts`),
      await get(token, `${V1}/assets`),
      await get(token, `${V1}/crypto`),
      await get(token, `${V1}/recurring_items?start_date=${today.slice(0, 7)}-01`),
      // Newer and still marked early by Lunch Money. Without it, the trend starts today.
      await get(token, `${V2}/balance_history`).catch((e) => (e.auth ? Promise.reject(e) : null)),
      await get(token, `${V1}/categories`),
    ];
    const accounts = [
      ...(plaid.plaid_accounts || []).filter((a) => !/^(closed|inactive|deactivated)$/i.test(a.status || "")).map((a) => account(a, `p${a.id}`, a.type)),
      ...(assets.assets || []).filter((a) => !a.closed_on).map((a) => account(a, `a${a.id}`, a.type_name)),
      ...(crypto.crypto || []).map((c) => account({ ...c, name: c.name || c.currency }, `c${c.zabo_account_id || c.id}-${c.currency}`, "crypto")),
    ];
    const debtIds = new Set([...(plaid.plaid_accounts || []).filter((a) => DEBTS.has(a.type)), ...(assets.assets || []).filter((a) => DEBTS.has(a.type_name))].map((a) => String(a.id)));

    const raw = [];
    for (let offset = 0; offset < 40_000; offset += 1000) {
      const r = await get(token, `${V1}/transactions?start_date=${from}&end_date=${to}&limit=1000&offset=${offset}`);
      // A split keeps its parts, a group keeps the group. Never both.
      raw.push(...(r.transactions || []).filter((t) => !t.has_children || t.is_group).filter((t) => !t.group_id));
      if (!r.has_more) break;
    }
    const nameOf = new Map((categories.categories || []).flatMap((c) => [c, ...(c.children || [])]).map((c) => [c.id, c.name]));
    const list = Array.isArray(recurring) ? recurring : recurring.recurring_items || [];
    return {
      accounts,
      transactions: raw.map(transactionOf),
      recurring: recurringFrom(list, raw, today, nameOf),
      history: balances ? historyOf(balances.balance_history || [], debtIds, today) : [],
    };
  },
};
