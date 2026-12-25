// Topics lately: turn graph mentions into a short ranked list, with how much each came up.
import { DAY } from "./util.mjs";

const WEEK = 7 * DAY;
// Words an AI files as topics that say nothing on their own.
const VAGUE = new Set(["ai", "app", "work", "meeting", "call", "email", "project", "notes", "plans"]);
const words = (s) => new Set(String(s).toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean));
const inside = (a, b) => [...a].every((w) => b.has(w));

/**
 * rows: { name, type, item, source, ts, w } for the last 8 weeks, where w is how much of the item was
 * the user themselves (relevance.mjs). Gives { name, n, score, when }: n mentions, when is the week it
 * centred on (0 the oldest, 7 now), and score weighs recent weeks and spread across apps. Topics and projects lead; an org or person filed
 * under the very same name only adds its mentions. Names that contain each other ("Passport",
 * "passport renewal") are one topic. A single app repeating itself (a repo with nightly commits)
 * ranks low.
 */
export function rankTopics(rows, { now, n = 24 }) {
  const byName = new Map();
  for (const r of rows) {
    if (r.w === 0) continue;
    const k = [...words(r.name)].join(" ");
    if (!k || VAGUE.has(k)) continue;
    const e = byName.get(k) || { name: r.name, names: new Map(), tokens: words(r.name), own: false, topic: false, items: new Map() };
    if (r.type === "topic" || r.type === "project") {
      e.own = true;
      e.topic ||= r.type === "topic";
      e.names.set(r.name, (e.names.get(r.name) || 0) + 1);
    }
    e.items.set(r.item, r);
    byName.set(k, e);
  }
  const merged = [];
  for (const e of [...byName.values()].filter((x) => x.own).sort((a, b) => b.items.size - a.items.size)) {
    const home = merged.find((m) => inside(m.tokens, e.tokens) || inside(e.tokens, m.tokens));
    if (!home) merged.push(e);
    else for (const [id, r] of e.items) home.items.set(id, r);
  }
  return merged
    .map((e) => {
      const perWeek = Array(8).fill(0);
      const sources = new Set();
      for (const r of e.items.values()) {
        perWeek[7 - Math.min(7, Math.floor((now - r.ts) / WEEK))] += r.w ?? 1;
        sources.add(r.source);
      }
      const spread = [0.35, 1, 1.3, 1.5][Math.min(4, sources.size) - 1];
      const score = spread * perWeek.reduce((a, c, i) => a + Math.min(c, 6) * 0.8 ** (7 - i), 0);
      const top = [...e.names].sort((a, b) => b[1] - a[1])[0][0];
      // "pottery" reads as "Pottery"; repo names and "iOS" stay as written.
      const name = e.topic && top === top.toLowerCase() ? top[0].toUpperCase() + top.slice(1) : top;
      const all = perWeek.reduce((a, b) => a + b, 0);
      return { name, n: e.items.size, score: Math.round(score * 10) / 10, when: Math.round((perWeek.reduce((a, c, i) => a + c * i, 0) / all) * 10) / 10 };
    })
    .filter((t) => t.n >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}
