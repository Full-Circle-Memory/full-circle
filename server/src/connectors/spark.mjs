// Spark's own command line tool, which ships with the Mac app and answers from Spark's local mail.
// Read-only: only its accounts, search, emails and thread commands are ever run.
import { DAY, dayLabel, run, timeLabel, which } from "../util.mjs";
import { clip, upsertChunked } from "./_common.mjs";

const PAGE = 100;
const BODY_CAP = 6000;
const THREADS_PER_SYNC = 60;
const NO_BODY = new Set(["newsletter", "notification"]);
const CATEGORIES = ["priority", "personal", "invitation", "newsletter", "notification"];

/** Spark says what's wrong in JSON on stdout or stderr. */
async function spark(args, { timeout = 60_000 } = {}) {
  let out;
  try {
    out = await run(which("spark"), [...args, "--json"], { timeout });
  } catch (e) {
    let why = "";
    for (const s of [e.stdout, e.stderr]) {
      try {
        why ||= JSON.parse(s).error?.message;
      } catch {}
    }
    throw new Error(why || (e.killed ? "Spark took too long to answer" : "Spark didn't answer. Open Spark and try again"));
  }
  return JSON.parse(out);
}

async function pages(cmd, filter, most = 10) {
  const out = [];
  for (let page = 1; page <= most; page++) {
    const r = await spark([cmd, "--filter", filter, "--page-size", String(PAGE), "--page", String(page)]);
    out.push(...(r.emails || []));
    if (!r.emails?.length || page >= (r.page?.total_pages || 1)) break;
  }
  return out;
}

/** "Shah, Maya" is one person, and a comma parts two of them in what's kept. */
const name = (p) => (p?.name || p?.email || "").replace(/^"?([^,"]+),\s*(?!(?:inc|llc|ltd|corp|co)\b)([^,"]+)"?$/i, "$2 $1");
const slash = (ts) => new Date(ts).toISOString().slice(0, 10).replaceAll("-", "/");

export default {
  id: "spark",
  name: "Spark Mail",
  catalog: "spark",
  kind: "Email",
  unit: "emails",
  sensitive: true,
  order: 13,
  minInterval: 10,
  window: 90,
  reads: ["Emails from every account in Spark, the last 90 days", "Which ones Spark says still need a reply", "Senders, subjects, dates, and message text"],
  never: ["Never sends, archives, or deletes mail", "Skips trash and spam", "Attachments stay out"],

  async detect() {
    if (!which("spark")) return { state: "not_found", detail: "Install Spark for Mac and its command line tool to connect" };
    try {
      const { accounts = [] } = await spark(["accounts"], { timeout: 10_000 });
      if (!accounts.length) return { state: "needs_setup", detail: "Add an email account in Spark first" };
      return { state: "available", detail: `${accounts.length} account${accounts.length === 1 ? "" : "s"}` };
    } catch (e) {
      return { state: "needs_setup", detail: e.message };
    }
  },

  async sync(ctx) {
    const cur = ctx.cursor || {};
    const now = Date.now();
    const { accounts = [] } = await spark(["accounts"]);
    const mine = new Set(accounts.flatMap((a) => [a.email, ...(a.aliases || []).map((x) => x.email || x)]).map((e) => String(e).toLowerCase()));

    // One search answers with 1,000 emails at most, so the first read goes a month at a time.
    const from = cur.seen ? Math.max(ctx.since, cur.seen - 2 * DAY) : ctx.since;
    const found = new Map();
    const category = {};
    for (let a = from; a < now; a += 30 * DAY) {
      const range = `after:${slash(a - DAY)} before:${slash(Math.min(a + 30 * DAY, now) + 2 * DAY)}`;
      for (const e of await pages("search", range)) found.set(e.id, e);
      for (const c of CATEGORIES) for (const e of await pages("search", `${range} category:${c}`)) category[e.id] ??= c;
    }
    const reply = new Set();
    for (const e of await pages("emails", "is:unreplied newer_than:30d", 3)) reply.add(e.id), found.set(e.id, e);

    const stored = new Map(ctx.store.prep("SELECT ext_id, body, meta, title, ts, people FROM items WHERE source = ? AND device = ?").all(ctx.id, ctx.store.deviceId).map((r) => [r.ext_id, { ...r, meta: JSON.parse(r.meta) }]));
    const items = new Map();
    const put = (e, text) => {
      const id = String(e.id);
      const old = stored.get(id);
      const flags = e.flags || [];
      const sender = e.from?.[0] || {};
      const ts = Date.parse(e.date);
      const cat = category[e.id] || old?.meta.category || null;
      const head = `From ${name(sender)}, ${dayLabel(ts)} ${timeLabel(ts)}`;
      const said = text ?? (old?.meta.text ? old.body.split("\n").slice(1).join("\n") : "");
      items.set(id, {
        ext_id: id,
        kind: "email",
        title: e.subject || "(no subject)",
        body: said ? `${head}\n${said}` : head,
        ts,
        people: [name(sender)],
        meta: {
          from: sender.email || null,
          account: e.account || null,
          category: cat,
          read: !flags.includes("unread"),
          flagged: flags.includes("starred") || flags.includes("pinned"),
          sent: mine.has(String(sender.email).toLowerCase()),
          needsReply: reply.has(e.id),
          text: !!said,
        },
      });
    };
    for (const e of found.values()) if (e.date) put(e);
    // Answered, archived or marked done since the last look.
    for (const [id, r] of stored) if (r.meta.needsReply && !reply.has(Number(id)) && !items.has(id)) items.set(id, { ext_id: id, kind: "email", title: r.title, body: r.body, ts: r.ts, people: r.people, meta: { ...r.meta, needsReply: false } });
    upsertChunked(ctx, [...items.values()]);

    // Message text comes one thread at a time: what needs a reply first, then newest first.
    const failed = new Set(cur.failed || []);
    const want = [...found.values()]
      .filter((e) => e.date && !items.get(String(e.id)).meta.text && !NO_BODY.has(category[e.id]) && !failed.has(e.id))
      .sort((a, b) => reply.has(b.id) - reply.has(a.id) || (a.date < b.date ? 1 : -1));
    const late = ctx.store.prep("SELECT ext_id FROM items WHERE source = ? AND device = ? AND ts < ? AND json_extract(meta, '$.text') = 0 AND COALESCE(json_extract(meta, '$.category'), '') NOT IN ('newsletter', 'notification') ORDER BY ts DESC LIMIT ?").all(ctx.id, ctx.store.deviceId, from, THREADS_PER_SYNC);
    let asked = 0;
    const got = new Set();
    for (const id of [...want.map((e) => e.id), ...late.map((r) => Number(r.ext_id))]) {
      if (asked >= THREADS_PER_SYNC) break;
      if (got.has(id) || failed.has(id)) continue;
      asked++;
      let t;
      try {
        t = await spark(["thread", String(id)]);
      } catch {
        failed.add(id);
        continue;
      }
      for (const m of t.messages || []) {
        const it = items.get(String(m.id));
        const old = stored.get(String(m.id));
        if (!it && !old) continue;
        got.add(m.id);
        const base = it || { ext_id: String(m.id), kind: "email", title: old.title, ts: old.ts, people: old.people, meta: old.meta, body: old.body };
        const text = clip(String(m.body || "").replace(/\n{3,}/g, "\n\n").trim(), BODY_CAP);
        ctx.upsert([{ ...base, body: `${base.body.split("\n")[0]}\n${text}`, people: [name(m.from?.[0]), ...(m.to || []).slice(0, 5).map(name)], meta: { ...base.meta, text: true } }]);
      }
      if (!got.has(id)) failed.add(id);
    }
    ctx.setCursor({ seen: now, failed: [...failed].slice(-500) });
    ctx.log(`${found.size} emails, ${asked} threads read, ${reply.size} need a reply`);
  },
};
