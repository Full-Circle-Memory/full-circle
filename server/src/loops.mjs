// Open loops: who is waiting on them, and what they said they'd do. It reads the places a promise or
// a question can sit (texts, calls, email, Slack, conversations, meetings, reminders), drops what
// they already dealt with, says the same thing once, and puts what matters most first.
import { clock, metaOf, oneCopy, plain } from "./daybook.mjs";
import { cleanPerson, inTouch, isApp } from "./people.mjs";
import { relevance, subject } from "./relevance.mjs";
import { slackWaiting } from "./slack/summary.mjs";
import { trackOf } from "./track.mjs";
import { DAY } from "./util.mjs";
import { daysBetween } from "./zone.mjs";

const HOUR = 36e5;
const TEXTS = 14 * DAY;
const CALLS = 3 * DAY;
const MAIL = 21 * DAY;
const PROMISES = 14 * DAY;
const OVERDUE = 30; // days a reminder can be late before it's a list they don't keep
const AHEAD = 8;
const UNDATED = 21 * DAY;

// Closers and reactions don't wait for an answer.
const NO_REPLY = /^(ok(ay)?|k+|kk|cool|nice|great|perfect|awesome|sounds good|got it|yes|yep|yeah|yup|no|nope|sure|thanks?( you)?( so much)?|thank u|ty|np|no problem|you'?re welcome|bye|good ?night|gn|lol|haha+|hehe+|same|see you( soon| there| then)?|love you|will do|done|noted|for sure|of course|okie|i see)\W*$|^(loved|liked|laughed at|emphasi[sz]ed|disliked|questioned|reacted|removed)\b.*/i;
// A photo or a link on its own came with the text around it.
const EXTRA = /^(\[[^\]]*\]|<[^>]*>|https?:\/\/\S+|\s)+$/;
const THANKS = /^(understood|thanks|thank you|got it|noted|sounds good|perfect|great)\b[^?]{0,80}$/i;
const ASKS = /\?|\b(can|could|would|will) you\b|\blet me know\b|\bplease\b|\bneed you\b/i;

const HELLO = /^(?:[Hh]i|[Hh]ey|[Hh]ello|[Dd]ear)\s+(\p{Lu}\p{L}+)\b/u;
const EVERYONE = /^(all|team|everyone|there|folks|both|guys|friends?)$/i;
/** An email that opens with someone else's name has them on copy. */
const toOther = (text, self) => {
  const name = HELLO.exec(text)?.[1];
  return !!name && !!self && !EVERYONE.test(name) && !plain(text.slice(0, 60)).split(" ").includes(plain(self).split(" ")[0]);
};

const words = (s) => new Set(plain(s).split(" ").filter((w) => w.length > 3));
/** Two lines about the same thing: most of the shorter one's words are in the other. */
export function sameThing(a, b) {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.size - q.size);
  if (!x.size) return plain(a) === plain(b);
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / x.size >= 0.6 && (n > 1 || x.size === 1);
}

/** Who wrote or called last and got nothing back: [{ kind: reply|call, source, who, text, ts }]. */
function talk(store, now) {
  const rel = relevance(store, { now });
  const rows = oneCopy(store.prep("SELECT * FROM items WHERE source IN ('imessage', 'whatsapp', 'calls') AND ts >= ? AND ts <= ?").all(now - 60 * DAY, now), store.deviceId);
  const lines = clock(rows);
  const by = new Map();
  for (const r of rows) {
    const m = metaOf(r);
    const who = !m.group && !String(r.people).includes(",") && cleanPerson(r.people);
    if (!who || isApp(who) || rel.why(r)) continue;
    const p = by.get(who) || by.set(who, { who, mine: 0, last: null, missed: null }).get(who);
    if (r.source === "calls") {
      // A call that connected, or one they made, answers what came before it.
      if (m.direction === "outgoing" || (!m.missed && (m.durationSec || 0) >= 30)) p.mine = Math.max(p.mine, r.ts);
      else if (m.missed && r.ts > (p.missed || 0)) p.missed = r.ts;
      continue;
    }
    for (const l of lines(r)) {
      const text = l.text.slice(l.text.indexOf(": ") + 2).trim();
      if (l.text.startsWith("Me: ")) p.mine = Math.max(p.mine, l.ts);
      else if (!EXTRA.test(text) && (!p.last || l.ts >= p.last.ts)) p.last = { source: r.source, text, ts: l.ts };
    }
  }
  return [...by.values()].flatMap(({ who, mine, last, missed }) => {
    const text = last && mine < last.ts && last.ts > now - TEXTS && last.ts < now - HOUR && /[\p{L}\p{N}?]/u.test(last.text) && !NO_REPLY.test(last.text);
    if (text) return { kind: "reply", source: last.source, who, text: last.text.slice(0, 200), ts: last.ts };
    return missed > mine && missed > (last?.ts || 0) && missed > now - CALLS ? { kind: "call", source: "calls", who, text: "Missed call", ts: missed } : [];
  });
}

// "Hi Sam, Omar and all," says nothing about what they want.
const OPENING = /^(?:[Hh]i|[Hh]ey|[Hh]ello|[Dd]ear)\b[^,.!?:]{0,30}[,.!:]\s*(?:\p{Lu}[\p{L}']+(?: \p{Lu}[\p{L}']+| and \p{L}+)*,\s*)*/u;
/** Emails still waiting on them, one a subject. A thread they wrote in last isn't. */
function email(store, now, self) {
  const rel = relevance(store, { now });
  const rows = oneCopy(store.prep("SELECT * FROM items WHERE source IN ('spark', 'mail') AND ts >= ? AND ts <= ?").all(now - MAIL, now), store.deviceId);
  const answered = new Map();
  for (const r of rows) {
    const m = metaOf(r);
    if (m.sent || /sent/i.test(m.mailbox || "")) answered.set(subject(r.title), Math.max(answered.get(subject(r.title)) || 0, r.ts));
  }
  const out = new Map();
  for (const r of rows.sort((a, b) => b.ts - a.ts)) {
    const m = metaOf(r);
    const key = subject(r.title);
    if (!m.needsReply || m.sent || rel.why(r) || out.has(key) || answered.get(key) > r.ts) continue;
    const text = m.text ? String(r.body).split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim() : "";
    if (THANKS.test(text) || toOther(text, self)) continue;
    // A law firm's three threads about one matter are one line.
    const who = r.people.split(",")[0].trim();
    const same = [...out.values()].find((o) => o.who === who && sameThing(o.title, r.title));
    if (same) {
      same.more++;
      continue;
    }
    out.set(key, { kind: "reply", source: r.source, who, title: r.title.replace(/^\s*((re|fwd?)\s*:\s*)+/i, ""), text: text.replace(OPENING, "").slice(0, 200), more: 0, ts: r.ts });
  }
  return [...out.values()];
}

/** What they told someone, or themselves, they would do. Done ones come back too, so a copy of them can go. */
function said(store, now, track) {
  const today = track.day(now);
  const open = [];
  const done = [];
  for (const r of oneCopy(store.prep("SELECT * FROM items WHERE source = 'reminders' OR (source = 'bee' AND kind = 'todo')").all(), store.deviceId)) {
    const m = metaOf(r);
    if (m.completed) {
      if ((m.completedAt || r.ts) > now - 2 * UNDATED) done.push(r.title);
      continue;
    }
    const at = r.source === "bee" ? m.alarm_at && new Date(m.alarm_at).getTime() : m.due;
    const due = at ? track.day(at) : null;
    const left = due && daysBetween(today, due);
    const note = r.source === "bee" ? "" : String(r.body || "").split("\n").find((x) => x.trim() && !/^(List|Due|Priority): |^Not done$/.test(x) && plain(x) !== plain(r.title)) || "";
    const kind = r.source === "bee" ? "promise" : "reminder";
    if (due ? left < -OVERDUE || left > AHEAD : r.ts < now - (kind === "promise" ? PROMISES : UNDATED)) continue;
    open.push({ kind, source: r.source, who: null, title: r.title.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "").replace(/\s+/g, " ").trim() || r.title, text: note.trim().slice(0, 120), due, left, ts: r.ts, flagged: !!(m.flagged || m.priority === 1) });
  }
  return { open, done };
}

/** Meetings with a few people in the last days, with no word to any of them since. */
function meetings(store, now, touch, self) {
  const rows = oneCopy(store.prep("SELECT * FROM items WHERE source = 'calendar' AND kind NOT IN ('holiday', 'birthday') AND ts >= ? AND ts < ?").all(now - 4 * DAY, now - HOUR), store.deviceId);
  const rel = relevance(store, { now });
  return rows.flatMap((r) => {
    const m = metaOf(r);
    const who = [...new Set(String(r.people || "").split(",").map(cleanPerson).filter((p) => p && p !== self && !isApp(p)))];
    const end = m.end || r.ts;
    if (m.allDay || m.recurring || !who.length || who.length > 4 || end > now - HOUR || rel.why(r)) return [];
    const since = who.some((p) => touch.get(p) && [...touch.get(p).days.values(), ...touch.get(p).calls.values(), ...touch.get(p).mails.values()].some((ts) => ts > end));
    return since ? [] : { kind: "follow-up", source: "calendar", who: who.slice(0, 2).join(" and "), title: r.title, text: "", ts: end };
  });
}

/** Someone with no name is the front of their address: "dana.lee@lawfirm.example" is Dana Lee. */
const nameOf = (who) => (/^\S+@\S+$/.test(who || "") ? who.split("@")[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") : who);

/** Days until it's due, newness and who it is, as one number. */
function rank(l, now, touch) {
  const age = Math.max(0, (now - l.ts) / DAY); // a reminder's time is when it's due, so it can be ahead
  if (l.kind === "reminder" || l.kind === "promise") {
    const soon = l.left == null ? 0 : l.left < -7 ? 1 : l.left <= 0 ? 4 - l.left / 100 : l.left === 1 ? 3.5 : 2 - Math.min(14, l.left) / 14;
    return soon + (l.flagged ? 2 : 0) + (l.left == null ? Math.max(0, 2 - age / 7) : 0) + (l.source === "slack" ? 1 : 0);
  }
  const p = touch.get(l.who);
  const close = p ? Math.min(2, (p.days.size + p.calls.size + p.meets.size + p.mails.size) / 10) : 0;
  return (l.kind === "follow-up" ? 0 : 1) + close + (ASKS.test(l.text) ? 1.5 : 0) + Math.max(0, 2 - age / 5);
}

/**
 * [{ id, side: them|you, kind: reply|call|follow-up|promise|reminder, source, who, title, text, due,
 * ts, url, more }], most pressing first. "them" is someone waiting, "you" is something they said they'd do.
 * done is what they ticked off here: a new message from the same person opens a new loop.
 */
export function openLoops(store, { now = Date.now(), self = null } = {}) {
  const track = trackOf(store, now);
  const touch = inTouch(store, { from: now - 60 * DAY, now, self });
  const off = new Set(store.getSetting("loops_done", []));
  const { open, done } = said(store, now, track);
  const waiting = [
    ...talk(store, now),
    ...email(store, now, self),
    ...slackWaiting(store, { now }).map((s) => ({ kind: "reply", source: "slack", who: s.who, title: s.kind === "dm" ? "" : s.title, text: s.text, ts: s.ts, url: s.url })),
    ...meetings(store, now, touch, self),
  ];
  const out = [];
  const all = [...waiting.map((l) => ({ ...l, side: "them" })), ...open.map((l) => ({ ...l, side: "you" }))]
    .map((l) => ({ ...l, id: [l.kind, l.source, plain(l.who || l.title).slice(0, 80), l.side === "them" ? l.ts : ""].join(":"), score: rank(l, now, touch) }))
    .sort((a, b) => b.score - a.score || b.ts - a.ts);
  for (const l of all) {
    if (off.has(l.id)) continue;
    if (l.side === "you" && (done.some((d) => sameThing(d, l.title)) || out.some((o) => o.side === "you" && sameThing(o.title, l.title)))) continue;
    // One person waiting is one line, on whatever they used last.
    if (l.side === "them" && l.kind !== "follow-up" && out.some((o) => o.side === "them" && o.who === l.who && (o.source === l.source ? o.title === l.title : l.source !== "spark"))) continue;
    out.push(l);
  }
  return out.map(({ score, left, flagged, who, title = "", due = null, url = null, more = 0, ...l }) => ({ ...l, who: nameOf(who), title, due, url, more }));
}

/** Tick a loop off, or put it back. Nothing is sent and nothing changes in the app it came from. */
export function setDone(store, id, on) {
  const list = store.getSetting("loops_done", []).filter((x) => x !== id);
  store.setSetting("loops_done", on ? [...list, id].slice(-500) : list);
}
