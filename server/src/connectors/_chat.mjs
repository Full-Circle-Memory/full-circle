// Shared helpers for chat connectors (Messages, WhatsApp): one item per chat per local day.
import { dayKey, startOfDay, timeLabel, DAY } from "../util.mjs";

/** Group message rows { chat, ts, who, text } into Map<"chat|day", rows[]> (sorted by ts). */
export function groupByChatDay(rows) {
  const out = new Map();
  for (const r of rows) {
    const k = `${r.chat}|${dayKey(r.ts)}`;
    let a = out.get(k);
    if (!a) out.set(k, (a = []));
    a.push(r);
  }
  for (const a of out.values()) a.sort((x, y) => x.ts - y.ts);
  return out;
}

/** "h:mm AM Name: text" transcript lines. */
export function transcript(msgs) {
  return msgs.map((m) => `${timeLabel(m.ts)} ${m.who}: ${String(m.text).replace(/\s*\n\s*/g, " / ")}`).join("\n");
}

/** Affected (chat, day-window) pairs for a set of new rows. */
export function affectedDays(rows) {
  const m = new Map();
  for (const r of rows) {
    const s = startOfDay(r.ts);
    m.set(`${r.chat}|${s}`, { chat: r.chat, start: s, end: s + DAY + 2 * 3600_000 });
  }
  return [...m.values()];
}

export function chunked(items, n = 500) {
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}
