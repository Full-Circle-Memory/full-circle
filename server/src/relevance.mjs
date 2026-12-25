// What really involves the user, and what only landed on their Mac. Every widget asks here, so a
// spam call left out of the day is left out of the week, the people and the topics too. Nothing is
// deleted: search still finds all of it. The test is what the user did themselves: wrote back,
// called, met, committed. Being written at doesn't count.
import { metaOf, oneCopy, plain } from "./daybook.mjs";
import { isApp } from "./people.mjs";
import { DAY, HOME } from "./util.mjs";

/** Why something is left out: id -> the words the app shows. */
export const REASONS = {
  spam: "Spam calls",
  caller: "Calls from numbers you don't know and never called",
  code: "Codes and alerts by text",
  text: "Texts from numbers you never answered",
  group: "Group chats you don't write in",
  bulk: "Newsletters and automated email",
  mail: "Email from people you never wrote to",
  invite: "Emails about events already in your calendar",
  cancelled: "Cancelled events",
  auto: "Commits made on a schedule",
  bot: "AI sessions another program started",
  page: "Sign-in pages, redirects and local pages",
  file: "Files apps made, and files inside code projects",
  heard: "Recordings with too little said to name",
};

const SPAM = /^(potential spam|scam likely|spam( risk)?|telemarket\w*|robocall\w*|toll.?free call|fraud\w*|political call|survey)\b/i;
const NOBODY = /^(unknown( caller)?|no caller id|private( number)?|blocked)$/i;
const NO_REPLY = /(^|[^a-z])(no-?reply|do-?not-?reply|notifications?|alerts?|mailer|mailer-daemon|newsletters?|news|updates?|marketing|promo(tion)?s?|offers?|deals|digest|bounces?|billing|receipts?|security|system|automated|postmaster|id)(\+[^@]*)?@/i;
const FREE_MAIL = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|mac|aol|proton(mail)?|msn)\./i;
const domain = (from) => String(from || "").split("@")[1]?.toLowerCase().replace(/>$/, "") || "";
const DAY_KEY = /:?\d{4}-\d{2}-\d{2}$/;
const chatKey = (r) => `${r.source} ${r.ext_id.replace(DAY_KEY, "")}`;
const names = (r) => String(r.people || "").split(",").map((s) => s.replace(/[‎‏‪-‮]/g, "").trim()).filter(Boolean);
export const subject = (s) => plain(String(s || "").replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, ""));
/** A short code, a toll-free line or a business chat. People don't text from those. */
const machine = (who) => /^\d{3,6}$/.test(who.replace(/\D/g, "")) && !/\p{L}/u.test(who) ? true : /^(\+?1[\s-]?)?\(?8(00|33|44|55|66|77|88)\)?[\s-]/.test(who) || /@rbm\.goog$/i.test(who);
const NOT_PAGES = /^(localhost|t\.co|l\.\w+\.\w+|lnkd\.in|bit\.ly)$|^[\d.:]+$|\.(ts\.net|local|internal|vercel\.app)$|^(accounts?|auth|login|signin|sso|id|oauth|ctrk|click|links?|email|track(ing)?|api)\./i;
// How a program talks to an AI, not how a person does.
const BOT_PROMPT = /^(you are (a|an|the)\b|task:|design a printable|<[a-z_-]+>|\[?system\b)/i;
const CODE_DIRS = /\/(code|projects|repos?|src|dev|github)\/[^/]+\//i;
const APP_FILES = /\.(photoslibrary|app|bundle|musiclibrary)\/|\/(library|node_modules|caches?|\.[^/]+)\//i;

const SCHEDULE = 60; // days of commits to learn a schedule from
const kept = new WeakMap();
/**
 * { why(row): a REASONS id or null, weight(row): 0 to 4, commits(row): [{ ts, subject, by }], knows(name) }.
 * by is "hand", "agent" (an AI wrote it with them) or "auto" (a script that repeats itself).
 */
export function relevance(store, { now = Date.now() } = {}) {
  const { n, at } = store.prep("SELECT COUNT(*) n, MAX(updated_at) at FROM items").get();
  const stamp = `${n} ${at} ${Math.floor(now / DAY)}`;
  const hit = kept.get(store);
  if (hit?.stamp === stamp) return hit.v;
  const v = build(store, now);
  kept.set(store, { stamp, v });
  return v;
}

function build(store, now) {
  const year = now - 365 * DAY;
  const contacts = new Set(store.prep("SELECT DISTINCT title FROM items WHERE source = 'contacts'").all().map((r) => plain(r.title)));
  const wrote = new Map(); // chat -> the last day they wrote in it
  const people = new Set(); // anyone they wrote to or called
  for (const r of store.prep("SELECT source, ext_id, people, ts, meta FROM items WHERE source IN ('imessage', 'whatsapp') AND ts >= ? AND INSTR(body, 'Me: ') > 0").iterate(year)) {
    wrote.set(chatKey(r), Math.max(wrote.get(chatKey(r)) || 0, r.ts));
    const to = names(r);
    if (to.length === 1 && !metaOf(r).group) people.add(plain(to[0]));
  }
  for (const r of store.prep("SELECT people, meta FROM items WHERE source = 'calls' AND ts >= ?").iterate(year)) {
    const m = metaOf(r);
    if (!SPAM.test(r.people) && (m.direction === "outgoing" || (!m.missed && (m.durationSec || 0) >= 30))) people.add(plain(r.people));
  }
  const mailed = new Set();
  const threads = new Set();
  for (const r of store.prep("SELECT source, title, people, meta FROM items WHERE source IN ('spark', 'mail') AND ts >= ?").iterate(year)) {
    const m = metaOf(r);
    if (!(m.sent || /sent/i.test(m.mailbox || ""))) continue;
    threads.add(subject(r.title));
    for (const p of names(r).slice(r.source === "spark" ? 1 : 0)) mailed.add(plain(p));
  }
  // Someone who writes in a thread they're in brings their whole office: a lawyer's assistant isn't a stranger.
  const offices = new Set();
  for (const r of store.prep("SELECT title, meta FROM items WHERE source IN ('spark', 'mail') AND ts >= ?").iterate(year)) {
    const at = domain(metaOf(r).from);
    if (at && !FREE_MAIL.test(at) && threads.has(subject(r.title))) offices.add(at);
  }
  const knows = (who) => contacts.has(plain(who)) || people.has(plain(who)) || mailed.has(plain(who));

  // Commits a script or a scheduled AI makes: the same subject back day after day, or an AI commit
  // in the hours when that repo gets one most days.
  const seen = new Map();
  const count = (k, day) => (seen.get(k) || seen.set(k, new Set()).get(k)).add(day);
  const shape = (repo, s) => `${repo} ${s.toLowerCase().replace(/\d+/g, "#")}`;
  for (const r of store.prep("SELECT body, meta FROM items WHERE source = 'git' AND ts >= ? GROUP BY ext_id").iterate(now - SCHEDULE * DAY)) {
    const m = metaOf(r);
    for (const c of lines(r.body)) {
      count(shape(m.repo, c.subject), m.day);
      if (m.ai?.includes(c.hash)) for (const h of [c.hour, c.hour - 1]) count(`${m.repo} at ${h}`, m.day);
    }
  }
  const days = (k) => seen.get(k)?.size || 0;
  const scheduled = (repo, c, ai) => days(shape(repo, c.subject)) >= 5 || (ai && Math.max(days(`${repo} at ${c.hour}`), days(`${repo} at ${c.hour - 1}`)) >= SCHEDULE / 3);
  const commits = (r) => {
    const m = metaOf(r);
    return lines(r.body).map((c) => {
      const ai = !!m.ai?.includes(c.hash);
      return { hash: c.hash, subject: c.subject, by: scheduled(m.repo, c, ai) ? "auto" : ai ? "agent" : "hand" };
    });
  };

  function why(r) {
    const m = metaOf(r);
    const who = names(r);
    switch (r.source) {
      case "calls":
        if (SPAM.test(r.people)) return "spam";
        return NOBODY.test(r.people) || !knows(r.people) ? "caller" : null;
      case "imessage":
      case "whatsapp": {
        if (who.some((p) => /@rbm\.goog$/i.test(p)) || (who.length === 1 && /^whatsapp$/i.test(who[0]))) return "code";
        if (m.group || who.length > 1) {
          if ((wrote.get(chatKey(r)) || 0) >= r.ts - 60 * DAY) return null;
          const others = who.filter((p) => p !== "Me");
          // Family or a few friends they talk to one on one isn't a list they were added to.
          return others.length <= 6 && others.length && others.filter((p) => people.has(plain(p))).length * 2 >= others.length ? null : "group";
        }
        if (!who.length || wrote.has(chatKey(r)) || (knows(who[0]) && !isApp(who[0]))) return null;
        return machine(who[0]) || isApp(who[0]) ? "code" : "text";
      }
      case "spark":
      case "mail": {
        if (m.sent || /sent/i.test(m.mailbox || "")) return null;
        if (threads.has(subject(r.title))) return null;
        if (["newsletter", "notification"].includes(m.category) || NO_REPLY.test(m.from || who[0] || "")) return "bulk";
        if (m.category === "invitation" || /^(accepted|declined|tentative|updated invitation|invitation|canceled event):/i.test(r.title)) return "invite";
        // "Shah, Maya" was kept as two names. Their address says it's one.
        const [last, first] = who.map((n) => n.toLowerCase());
        const local = String(m.from || "").toLowerCase().split("@")[0];
        if (first && !/\s/.test(last) && local.startsWith(first[0]) && local.indexOf(last) > 0 && knows(who[1])) return null;
        return knows(who[0] || "") || (m.from && (mailed.has(plain(m.from)) || offices.has(domain(m.from)))) ? null : "mail";
      }
      case "calendar":
        return /\bcancell?ed\b/i.test(`${r.title} ${String(r.body || "").slice(0, 400)}`) ? "cancelled" : null;
      case "git": {
        const all = commits(r);
        return all.length && all.every((c) => c.by === "auto") ? "auto" : null;
      }
      case "files":
      case "recentfiles":
        return CODE_DIRS.test(m.path || "") || APP_FILES.test(m.path || "") || (m.path && m.path.startsWith(`${HOME}/.`)) || /^[0-9a-f-]{12,}(\.\w+)?$/i.test(r.title) ? "file" : null;
      case "bee":
        return r.kind === "conversation" && r.title === "Conversation" ? "heard" : null;
    }
    if (r.kind === "coding-session") return BOT_PROMPT.test(r.title) ? "bot" : null;
    if (r.kind === "browsing") return NOT_PAGES.test(m.domain || "") ? "page" : null;
    return null;
  }

  /** How much of it was them: 0 when it's left out, 1 for something they did, less for something that reached them. */
  function weight(r) {
    if (why(r)) return 0;
    const m = metaOf(r);
    if (r.source === "git") return Math.min(4, commits(r).reduce((s, c) => s + { hand: 1, agent: 0.2, auto: 0 }[c.by], 0));
    if (r.kind === "coding-session") return Math.min(4, 1 + (m.turns || 0) / 10);
    if (r.source === "imessage" || r.source === "whatsapp") return String(r.body).includes("Me: ") ? 1 : 0.4;
    if (r.source === "spark" || r.source === "mail") return m.sent || /sent/i.test(m.mailbox || "") ? 1 : 0.4;
    if (r.source === "calls") return (m.durationSec || 0) >= 60 ? 1 : 0.3;
    if (r.kind === "browsing" || r.source === "photos") return 0.3;
    if (r.source === "files" || r.source === "recentfiles") return 0.4;
    return 1;
  }
  return { why, weight, commits, knows, contact: (who) => contacts.has(plain(who)) };
}

const COMMIT = /^(\d{1,2}):\d{2}\s?([AP])M\s+([0-9a-f]{7,})\s+(.*?)\s*(?:\(\d+ files?, .*\))?$/;
const lines = (body) =>
  String(body || "")
    .split("\n")
    .flatMap((l) => {
      const m = COMMIT.exec(l);
      return m ? [{ hour: (m[1] % 12) + (m[2] === "P" ? 12 : 0), hash: m[3], subject: m[4] }] : [];
    });

/** What was left out lately, biggest pile first: [{ id, name, n, of: [who or what, most first] }]. The app shows this, so nothing goes missing in secret. */
export function leftOut(store, { now = Date.now(), days = 30, n = 6 } = {}) {
  const rel = relevance(store, { now });
  const piles = new Map();
  const add = (id, label, k = 1) => {
    const p = piles.get(id) || piles.set(id, { id, name: REASONS[id], n: 0, by: new Map() }).get(id);
    p.n += k;
    p.by.set(label, (p.by.get(label) || 0) + k);
  };
  const rows = store.prep("SELECT * FROM items WHERE ts >= ? AND ts <= ? AND (source IN ('calls', 'imessage', 'whatsapp', 'spark', 'mail', 'calendar', 'git', 'files', 'recentfiles', 'bee') OR kind IN ('coding-session', 'browsing'))").all(now - days * DAY, now);
  for (const r of oneCopy(rows, store.deviceId)) {
    if (r.source === "git") {
      const auto = rel.commits(r).filter((c) => c.by === "auto").length;
      if (auto) add("auto", metaOf(r).repo, auto);
      continue;
    }
    const id = rel.why(r);
    if (!id) continue;
    const m = metaOf(r);
    add(id, r.kind === "browsing" ? m.domain : ["spark", "mail"].includes(r.source) ? names(r)[0] || r.title : ["calls", "imessage", "whatsapp"].includes(r.source) ? r.title && id === "group" ? r.title : r.people : r.title);
  }
  return [...piles.values()].sort((a, b) => b.n - a.n).map(({ by, ...p }) => ({ ...p, of: [...by].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k) }));
}
