// Who is waiting on a Slack reply. Reads only what's kept on this Mac.
import { DAY } from "../util.mjs";

/**
 * [{ kind: dm | group | mention, title, who, text, ts, team, url, key }], newest first. A DM waits when the last word
 * wasn't yours. A channel only waits when it named you. A reaction counts as an answer.
 */
export function slackWaiting(store, { days = 7, now = Date.now() } = {}) {
  const rows = store.prep("SELECT ext_id, title, ts, meta FROM items WHERE source = 'slack' AND ts > ? ORDER BY ts DESC, device = ? DESC").all(now - days * DAY, store.deviceId).map((r) => ({ ...r, meta: JSON.parse(r.meta) }));
  const newest = new Set();
  const mine = new Map();
  const at = (m) => (m.thread ? `${m.team}:${m.channel}:${m.thread}` : `${m.team}:${m.channel}`);
  for (const { meta: m } of rows) if (m.mine) mine.set(at(m), Math.max(mine.get(at(m)) || 0, m.mine));
  const out = [];
  for (const { title, meta: m } of rows) {
    const key = at(m);
    if (newest.has(key)) continue;
    const add = (kind, said) => {
      newest.add(key);
      out.push({ key, kind, title, who: said.who, text: said.text, ts: said.ts, team: m.teamName, url: `slack://channel?team=${m.team}&id=${m.channel}` });
    };
    if (m.chat === "dm" && !m.thread) {
      newest.add(key);
      if (!m.bot && !m.last.me && !m.last.bot && !m.last.handled) add("dm", m.last);
    } else if (m.mention && !(mine.get(key) > m.mention.ts)) add(m.chat === "group" ? "group" : "mention", m.mention);
  }
  return out.sort((a, b) => b.ts - a.ts);
}
