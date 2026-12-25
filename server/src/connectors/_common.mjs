// Shared bits for connectors. Files starting with "_" are not loaded as connectors.
import fs from "node:fs";
import { dayKey, dayLabel, timeLabel } from "../util.mjs";

/** Upsert in chunks of <= 500 so one transaction never gets huge. Returns rows added. */
export function upsertChunked(ctx, items, size = 500) {
  let n = 0;
  for (let i = 0; i < items.length; i += size) n += ctx.upsert(items.slice(i, i + size));
  return n;
}

export const clip = (s, n) => (s && s.length > n ? s.slice(0, n) + "…" : s || "");

export function mtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

export function hostOf(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./, "");
    return h || null;
  } catch {
    return null;
  }
}

/**
 * Browser history → one item per domain per local day.
 * visits: [{ ts, url, title }]. Returns items with ext_id `${prefix}${day}:${domain}`.
 */
export function groupVisitsByDomainDay(visits, { prefix = "", browser }) {
  const groups = new Map();
  for (const v of visits) {
    if (!v.ts || !v.url || !/^https?:/i.test(v.url)) continue;
    const host = hostOf(v.url);
    if (!host) continue;
    const key = `${dayKey(v.ts)}:${host}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { host, day: dayKey(v.ts), visits: [] }));
    g.visits.push(v);
  }
  const items = [];
  for (const [key, g] of groups) {
    g.visits.sort((a, b) => a.ts - b.ts);
    // Collapse repeat loads of the same page into one line with a count.
    const lines = [];
    const seen = new Map();
    for (const v of g.visits) {
      const k = v.url.split("#")[0];
      if (seen.has(k)) {
        seen.get(k).n++;
        continue;
      }
      const line = { t: v.ts, title: (v.title || "").trim(), url: k, n: 1 };
      seen.set(k, line);
      lines.push(line);
    }
    const last = g.visits[g.visits.length - 1].ts;
    const n = g.visits.length;
    const body = [
      `${g.host} on ${dayLabel(last)}${browser ? ` (${browser})` : ""}: ${n} visit${n === 1 ? "" : "s"}, ${lines.length} page${lines.length === 1 ? "" : "s"}`,
      ...lines.slice(0, 400).map((l) => `${timeLabel(l.t)}  ${clip(l.title || "(untitled)", 200)}${l.n > 1 ? ` ×${l.n}` : ""}\n    ${clip(l.url, 300)}`),
    ].join("\n");
    items.push({
      ext_id: prefix + key,
      kind: "browsing",
      title: `${g.host} · ${n} visit${n === 1 ? "" : "s"}`,
      body,
      ts: last,
      people: [],
      meta: { domain: g.host, day: g.day, visits: n, pages: lines.length, browser: browser || null },
    });
  }
  return items;
}
