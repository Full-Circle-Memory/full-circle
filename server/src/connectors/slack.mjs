// Slack, read as the person with a token they made themselves. One item a chat a day, and one a thread.
import { getSecret } from "../keychain.mjs";
import { client, secretFor } from "../slack/api.mjs";
import { isMessage, mentioned, wordsOf } from "../slack/text.mjs";
import { DAY, dayKey, dayLabel, startOfDay } from "../util.mjs";
import { transcript } from "./_chat.mjs";
import { clip, upsertChunked } from "./_common.mjs";

const PAGE = 200;
const HOUR = 3600_000;
const BUDGET = 8 * 60_000;
const FIRST = 30; // pages of history in one chat, the first time
const QUIET = 14 * DAY; // no message in this long, and a chat is only looked at every few hours
const THREADS = 40;
const BODY_CAP = 40_000;

const msOf = (ts) => Math.round(Number(ts) * 1000);
/** The end of a long day, cut at a whole line. What was said last matters most. */
const newest = (s, cap) => (s.length <= cap ? s : s.slice(s.indexOf("\n", s.length - cap) + 1));
const secs = (ms) => (ms / 1000).toFixed(6);

export default {
  id: "slack",
  name: "Slack",
  catalog: "slack",
  kind: "Chats",
  unit: "conversations",
  sensitive: true,
  setup: "slack",
  order: 7,
  minInterval: 5,
  timeout: 12 * 60_000,
  window: 90,
  reads: ["Direct messages, group messages, and the channels you're in", "Threads you started, replied to, or were mentioned in", "The last 90 days, from every workspace you add"],
  never: ["Never posts, reacts, or marks anything read", "Channels you haven't joined stay out", "Files show by name only"],

  async detect(ctx) {
    const list = ctx.config?.workspaces || [];
    if (!list.length) return { state: "needs_setup", detail: "Add a workspace" };
    return { state: "available", detail: list.length === 1 ? list[0].name : `${list.length} workspaces` };
  },

  async sync(ctx) {
    const cursor = { ...(ctx.cursor || {}) };
    const list = ctx.config?.workspaces || [];
    const deadline = Date.now() + BUDGET;
    let failed = null;
    // A workspace removed while its last read was still going leaves nothing behind.
    for (const team of Object.keys(cursor))
      if (!list.some((w) => w.team === team)) {
        delete cursor[team];
        ctx.store.prep("DELETE FROM items WHERE source = ? AND device = ? AND json_extract(meta, '$.team') = ?").run(ctx.id, ctx.store.deviceId, team);
      }
    for (const w of list) {
      const token = getSecret(secretFor(w.team), { fresh: true });
      const cur = (cursor[w.team] ||= { users: {}, chats: {}, threads: {} });
      try {
        if (!token) throw new Error(`${w.name} needs its token again`);
        await workspace(ctx, w, client(token, { deadline }), cur, deadline);
      } catch (e) {
        // Slack asking for a pause isn't a fault. What's left is read next time.
        if (e.code === "ratelimited") ctx.log(`${w.name}: Slack asked for a pause, the rest comes next time`);
        // One workspace that signed out doesn't stop the others.
        else failed = new Error(list.length > 1 ? `${w.name}: ${e.message}` : e.message);
      }
      ctx.setCursor(cursor);
    }
    if (failed) throw failed;
  },
};

async function workspace(ctx, w, call, cur, deadline) {
  const now = Date.now();
  const team = w.team;
  const chats = await call.all("users.conversations", { types: "public_channel,private_channel,mpim,im", exclude_archived: true, limit: PAGE }, "channels");
  if (!chats.length) return;

  const user = async (id) => {
    if (!id) return { n: "Someone" };
    const had = cur.users[id];
    if (had && now - had.at < 14 * DAY) return had;
    try {
      const { user: u } = await call("users.info", { user: id });
      cur.users[id] = { n: u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || "Someone", b: u.is_bot || id === "USLACKBOT" ? 1 : 0, at: now };
    } catch (e) {
      if (e.code === "ratelimited") throw e;
      cur.users[id] = { n: had?.n || "Someone", b: had?.b || 0, at: now };
    }
    return cur.users[id];
  };
  const nameOf = (id) => (id === w.user ? "Me" : cur.users[id]?.n);

  /** Raw messages → { ts, who, text, me, mention }, oldest first. */
  const read = async (raw) => {
    const out = [];
    for (const m of raw) {
      if (!isMessage(m)) continue;
      for (const id of mentioned(m.text)) if (id !== w.user) await user(id);
      const me = m.user === w.user;
      const from = me ? null : m.user ? await user(m.user) : { n: m.username || m.bot_profile?.name || "An app", b: 1 };
      const text = wordsOf(m, (id) => (id === w.user ? w.userName : nameOf(id)));
      if (!text) continue;
      const mine = (m.reactions || []).some((r) => r.users?.includes(w.user)) || (m.reply_users || []).includes(w.user);
      out.push({ ts: msOf(m.ts), who: me ? "Me" : from.n, bot: !!(from?.b || m.bot_id), text, me, handled: mine, mention: !me && mentioned(m.text).includes(w.user) });
    }
    return out.sort((a, b) => a.ts - b.ts);
  };
  const save = (list, base) => {
    const last = list.at(-1);
    const own = list.filter((m) => m.me).at(-1);
    const ask = list.filter((m) => m.mention && !m.handled && !m.bot && !(own && own.ts > m.ts)).at(-1);
    const said = (m) => m && { ts: m.ts, who: m.who, text: clip(m.text, 240) };
    return {
      ...base,
      // A thread can run for days, so each new day says which one it is.
      body: newest([...Map.groupBy(list, (m) => dayKey(m.ts)).values()].map((l) => (base.meta.thread ? `${dayLabel(l[0].ts)}\n` : "") + transcript(l)).join("\n"), BODY_CAP),
      ts: last.ts,
      people: [...new Set(list.filter((m) => !m.me && !m.bot).map((m) => m.who))],
      meta: { ...base.meta, team, teamName: w.name, messages: list.length, last: { ...said(last), me: last.me, bot: last.bot, handled: last.handled }, mine: own?.ts || null, mention: said(ask) || null },
    };
  };

  // Slack can say in one search which DMs had something new, so quiet ones needn't each be asked.
  const woke = new Set();
  try {
    const found = await call("search.messages", { query: `to:me after:${dayKey(now - 2 * DAY)}`, sort: "timestamp", count: 100 });
    for (const m of found.messages?.matches || []) if (m.channel?.id && Number(m.ts) * 1000 > (cur.chats[m.channel.id]?.last || 0)) woke.add(m.channel.id);
  } catch (e) {
    if (e.code === "ratelimited") throw e;
  }

  // Threads found but not read yet are kept, or a read cut short would lose them for good.
  const todo = (cur.todo ||= {});
  const due = chats
    .map((c) => ({ c, s: cur.chats[c.id] }))
    .filter(({ c, s }) => !s || woke.has(c.id) || now - (s.last || 0) < QUIET || now - s.at > 6 * HOUR)
    .sort((a, b) => woke.has(b.c.id) - woke.has(a.c.id) || !!b.c.is_im - !!a.c.is_im || (b.s?.last || 0) - (a.s?.last || 0));
  let read1 = 0;
  for (const { c, s } of due) {
    if (Date.now() > deadline) break;
    // From the start of the day last seen, so that day is written whole again.
    const from = s?.last ? Math.max(ctx.since, startOfDay(s.last)) : ctx.since;
    let raw;
    try {
      raw = await call.all("conversations.history", { channel: c.id, oldest: secs(from), limit: PAGE }, "messages", FIRST);
    } catch (e) {
      if (["ratelimited", "invalid_auth", "token_revoked", "token_expired", "account_inactive"].includes(e.code)) throw e;
      cur.chats[c.id] = { ...s, at: now };
      continue;
    }
    read1++;
    const kind = c.is_im ? "dm" : c.is_mpim ? "group" : "channel";
    const other = c.is_im ? await user(c.user) : null;
    let title = other ? other.n : c.is_mpim ? null : `#${c.name}`;
    const list = await read(raw);
    if (!title) title = [...new Set(list.filter((m) => !m.me).map((m) => m.who))].slice(0, 3).join(", ") || String(c.name || "Group").replace(/^mpdm-|-\d+$/g, "").split("--").filter((n) => n !== w.userName).join(", ");
    const meta = { chat: kind, channel: c.id, group: kind !== "dm", members: c.num_members || (kind === "dm" ? 2 : null), bot: !!other?.b };
    const byDay = Map.groupBy(list, (m) => dayKey(m.ts));
    upsertChunked(ctx, [...byDay].map(([day, l]) => save(l, { ext_id: `${team}:${c.id}:${day}`, kind: "conversation", title, meta: { ...meta, day } })));
    for (const m of raw)
      if (m.reply_count && m.thread_ts === m.ts && (m.user === w.user || m.subscribed || (m.reply_users || []).includes(w.user) || mentioned(m.text).includes(w.user)))
        if (cur.threads[`${c.id}:${m.ts}`]?.latest !== m.latest_reply) todo[`${c.id}:${m.ts}`] = { title, meta, latest: m.latest_reply };
    cur.chats[c.id] = { last: list.at(-1)?.ts || s?.last || 0, at: now, title };
    if (read1 % 20 === 0) ctx.setCursor({ ...(ctx.cursor || {}), [team]: cur });
  }

  // A thread can go on long after the message it hangs from, so the live ones are asked again.
  const threads = new Map(Object.entries(todo).sort((a, b) => Number(b[1].latest) - Number(a[1].latest)));
  const open = Object.entries(cur.threads).filter(([k, t]) => !threads.has(k) && now - msOf(t.latest || 0) < QUIET).sort((a, b) => Number(b[1].latest) - Number(a[1].latest)).slice(0, THREADS);
  for (const [k, t] of open) threads.set(k, { title: t.title, meta: t.meta, again: true });
  let read2 = 0;
  for (const [k, t] of threads) {
    if (Date.now() > deadline) break;
    const [channel, ts] = k.split(":");
    let raw;
    try {
      raw = await call.all("conversations.replies", { channel, ts, limit: PAGE }, "messages", 5);
    } catch (e) {
      if (e.code === "ratelimited") throw e;
      if (e.code) delete todo[k];
      continue;
    }
    read2++;
    const list = await read(raw);
    const latest = raw.at(-1)?.ts;
    if (list.length > 1 && latest !== cur.threads[k]?.latest) {
      const first = clip(list[0].text.replace(/\s+/g, " "), 60);
      upsertChunked(ctx, [save(list, { ext_id: `${team}:${channel}:t${ts}`, kind: "thread", title: `${t.title}: ${first}`, meta: { ...t.meta, day: dayKey(list.at(-1).ts), thread: ts } })]);
    }
    cur.threads[k] = { latest: latest || t.latest, title: t.title, meta: t.meta };
    delete todo[k];
  }
  for (const [k, t] of Object.entries(cur.threads)) if (now - msOf(t.latest || 0) > 90 * DAY) delete cur.threads[k];
  ctx.log(`${w.name}: ${read1} of ${chats.length} chats, ${read2} threads`);
}
