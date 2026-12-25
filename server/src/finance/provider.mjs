// The seam between Full Circle and wherever someone keeps their money. A provider talks to one
// service and hands back the same plain shapes, so the source, the widgets and the AI tools never
// know which one it was. Lunch Money is the first. Plaid would be the next (docs/ROADMAP.md): one
// more file in ./providers, and one connector that calls financeSource with it.
//
//   provider = {
//     id, name, catalog,             // the source's id, name and icon
//     secret,                        // Keychain entry the token lives in
//     tokenUrl, tokenHint,           // where someone gets a token, and one line on how
//     history,                       // days of transactions to read the first time
//     check(token)                   -> { name, currency }            throws when the token is no good
//     pull(token, { from, to })      -> { accounts, transactions, recurring, history }
//   }
//
// Money is a number in the person's own currency. Days are "YYYY-MM-DD".
//   account     { id, name, institution, type: cash|credit|investment|loan|property|crypto|other, subtype, balance, debt, currency, updatedAt }
//               balance is what it holds, or what is owed when debt is true. Always positive unless overdrawn or in credit.
//   transaction { id, day, payee, amount, category, income, exclude, pending, account, recurringId, notes }
//               amount is positive when money goes out. exclude covers transfers, card payments and investment buys.
//   recurring   { id, payee, amount, income, exclude, quiet, every: { n, unit: day|week|month|year }, next: [day], last: day, category }
//               quiet means it's on the person's list but nothing was charged lately, so it isn't counted.
//   history     [{ day, assets, debts }]   net worth from before Full Circle looked, as far back as the service knows
import { DAY, dayKey, dayLabel } from "../util.mjs";
import { upsertChunked } from "../connectors/_common.mjs";
import { getSecret } from "../keychain.mjs";

export const money = (n, currency = "USD", digits = 2) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: String(currency).toUpperCase(), minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

/** What a repeating amount comes to in a month. */
export const perMonth = (amount, { n, unit }) => (amount / n) * { day: 30.44, week: 30.44 / 7, month: 1, year: 1 / 12 }[unit];
const noon = (day) => new Date(`${day}T12:00:00`).getTime();
/** A whole day has no hour. Noon in UTC is the same day nearly anywhere they go. */
const dayTime = (day) => Date.parse(`${day}T12:00:00Z`);
const round = (n) => Math.round(n * 100) / 100;
export const EVERY = (e) => (e.n === 1 ? { day: "every day", week: "every week", month: "every month", year: "every year" }[e.unit] : `every ${e.n} ${e.unit}s`);
/** Lately edited transactions sit in the last weeks. The rest is read again once a week. */
const RECENT_DAYS = 100;
const FULL_EVERY = 7 * DAY;

/** A connector for one provider. */
export function financeSource(provider, extra = {}) {
  return {
    id: provider.id,
    provider,
    name: provider.name,
    catalog: provider.catalog,
    kind: "Money",
    unit: "transactions",
    sensitive: true,
    private: true,
    setup: "token",
    minInterval: 60,
    reads: ["Accounts and their balances", "Transactions and categories, the last two years", "Subscriptions and other repeating bills", "Net worth over time"],
    never: ["Never moves money or changes anything", "Never sees your bank login", "Never read by background AI. Only an AI you connect can ask"],
    ...extra,

    async detect(ctx) {
      if (!ctx.config?.account) return { state: "needs_setup", detail: `Add your ${provider.name} token` };
      return { state: "available", detail: ctx.config.account.name || "Connected" };
    },

    async sync(ctx) {
      const token = getSecret(provider.secret, { fresh: true });
      if (!token) throw new Error(`The ${provider.name} token is gone from your Keychain. Add it again`);
      const now = Date.now();
      const today = dayKey(now);
      const cur = ctx.cursor || {};
      const full = !cur.full || now - cur.full > FULL_EVERY;
      const from = dayKey(now - (full ? provider.history : RECENT_DAYS) * DAY);
      const currency = ctx.config.account?.currency || "USD";
      const got = await provider.pull(token, { from, to: dayKey(now + 7 * DAY) });
      const cash = (n) => money(n, currency);
      const items = [];

      for (const a of got.accounts)
        items.push({
          ext_id: `acct:${a.id}`,
          kind: "account",
          title: a.name,
          body: [a.debt ? `${cash(a.balance)} owed` : cash(a.balance), a.institution, a.subtype || a.type].filter(Boolean).join(" · "),
          ts: a.updatedAt || now,
          people: [],
          meta: { ...a, currency, day: dayKey(a.updatedAt || now) },
        });

      const worth = [...got.history.filter((h) => h.day < today)];
      if (got.accounts.length) {
        const sum = (debt) => round(got.accounts.filter((a) => !!a.debt === debt).reduce((s, a) => s + a.balance, 0));
        worth.push({ day: today, assets: sum(false), debts: sum(true) });
      }
      const known = new Set(ctx.store.prep("SELECT ext_id FROM items WHERE source = ? AND device = ? AND kind = 'networth'").all(ctx.id, ctx.store.deviceId).map((r) => r.ext_id));
      for (const w of worth) {
        // A day Full Circle wrote down itself stays as it was.
        if (w.day !== today && known.has(`networth:${w.day}`)) continue;
        const net = round(w.assets - w.debts);
        items.push({ ext_id: `networth:${w.day}`, kind: "networth", title: `Net worth ${cash(net)}`, body: `${dayLabel(noon(w.day))}: ${cash(w.assets)} held, ${cash(w.debts)} owed`, ts: dayTime(w.day), people: [], meta: { day: w.day, assets: round(w.assets), debts: round(w.debts), net, currency } });
      }

      for (const t of got.transactions)
        items.push({
          ext_id: `tx:${t.id}`,
          kind: "transaction",
          title: t.payee || "Transaction",
          body: [t.amount < 0 ? `${cash(-t.amount)} in` : cash(t.amount), t.category || "No category", t.account, t.pending && "Pending", t.notes].filter(Boolean).join(" · "),
          ts: dayTime(t.day),
          people: [],
          meta: { day: t.day, amount: t.amount, currency, category: t.category || null, income: !!t.income, exclude: !!t.exclude, pending: !!t.pending, account: t.account || null, recurringId: t.recurringId || null },
        });

      for (const r of got.recurring)
        items.push({
          ext_id: `rec:${r.id}`,
          kind: "recurring",
          title: r.payee,
          body: [`${cash(Math.abs(r.amount))} ${EVERY(r.every)}`, r.income && "Income", r.category, r.next[0] && `Next ${dayLabel(noon(r.next[0]))}`].filter(Boolean).join(" · "),
          ts: now,
          people: [],
          meta: { payee: r.payee, amount: Math.abs(r.amount), perMonth: round(perMonth(Math.abs(r.amount), r.every)), currency, income: !!r.income, exclude: !!r.exclude, every: r.every, quiet: !!r.quiet, next: r.next, last: r.last || null, category: r.category || null },
        });

      upsertChunked(ctx, items);
      // Gone from the service: a pending charge that posted under another id, a closed account.
      const live = new Set(items.map((i) => i.ext_id));
      const stale = ctx.store
        .prep("SELECT id, ext_id FROM items WHERE source = ? AND device = ? AND (kind IN ('account', 'recurring') OR (kind = 'transaction' AND json_extract(meta, '$.day') >= ?))")
        .all(ctx.id, ctx.store.deviceId, from)
        .filter((r) => !live.has(r.ext_id));
      ctx.store.tx(() => {
        for (const r of stale) ctx.store.prep("DELETE FROM items WHERE id = ?").run(r.id);
      });
      ctx.setCursor({ full: full ? now : cur.full });
      ctx.log(`${got.accounts.length} accounts, ${got.transactions.length} transactions, ${got.recurring.length} recurring`);
    },
  };
}
