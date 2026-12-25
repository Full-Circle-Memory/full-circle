// Bee wearable, read through the user's own signed-in `bee` CLI. Read-only: only list/get commands.
import fs from "node:fs";
import { run, which } from "../util.mjs";

const PAGE = 50;

function beeBin() {
  return which("bee");
}
/** bee is a Node script; run it with our own node so a bare Finder PATH still works. */
async function bee(args) {
  const bin = beeBin();
  let head = "";
  try {
    head = fs.readFileSync(bin, "utf8").slice(0, 120);
  } catch {}
  const out = /node/.test(head.split("\n")[0]) ? await run(process.execPath, [bin, ...args], { timeout: 120_000 }) : await run(bin, args, { timeout: 120_000 });
  return JSON.parse(out);
}

export default {
  id: "bee",
  name: "Bee",
  catalog: "bee",
  kind: "Ambient",
  unit: "items",
  sensitive: true,
  order: 1,
  reads: ["Conversations and their summaries", "Daily summaries", "Facts Bee learned about you", "Todos"],
  never: ["Never writes to Bee", "Locations stay out"],
  minInterval: 10,

  async detect() {
    if (!beeBin()) return { state: "not_found", detail: "Install the Bee CLI and sign in to connect" };
    try {
      const s = await run(process.execPath, [beeBin(), "status"], { timeout: 20_000 }).catch(() => run(beeBin(), ["status"], { timeout: 20_000 }));
      if (!/verified as|logged in|signed in/i.test(s))
        return { state: "needs_setup", detail: "Run `bee login` once in Terminal" };
    } catch (e) {
      return { state: "needs_setup", detail: "Run `bee login` once in Terminal" };
    }
    return { state: "available", detail: "Bee CLI signed in" };
  },

  async sync(ctx) {
    const cur = ctx.cursor || {};
    const seen = cur.convUpdated || 0;
    // Conversations: newest first; stop once we reach ones we already have unchanged.
    let cursor = null,
      pages = 0,
      newest = seen,
      stop = false;
    while (!stop && pages < (seen ? 6 : 40)) {
      const r = await bee(["conversations", "list", "--json", "--limit", String(PAGE), ...(cursor ? ["--cursor", cursor] : [])]);
      const list = r.conversations || [];
      const items = [];
      for (const c of list) {
        const upd = c.updated_at || c.start_time;
        newest = Math.max(newest, upd);
        if (seen && upd <= seen) {
          stop = true;
          continue;
        }
        const h = firstLine(c.summary);
        const title = c.short_summary || (h && !/^summary$/i.test(h) ? h : "") || "Conversation";
        items.push({
          ext_id: `conv:${c.id}`,
          kind: "conversation",
          title: title.replace(/^#+\s*/, ""),
          body: [c.short_summary, c.summary].filter(Boolean).join("\n\n"),
          ts: c.start_time,
          people: [],
          meta: { end: c.end_time, utterances: c.utterances_count, state: c.state, location: c.primary_location?.address || null },
        });
      }
      ctx.upsert(items);
      cursor = r.next_cursor || r.cursor || r.nextCursor;
      pages++;
      if (!cursor || !list.length) break;
    }
    ctx.setCursor({ convUpdated: newest });
    // Daily summaries, facts, todos: small lists, refresh the latest page each time.
    const daily = await bee(["daily", "list", "--json", "--limit", seen ? "7" : "60"]);
    ctx.upsert(
      (daily.daily_summaries || []).map((d) => ({
        ext_id: `daily:${d.id}`,
        kind: "daily",
        title: d.short_summary || "Daily summary",
        body: d.summary || "",
        ts: d.date_time,
      })),
    );
    const facts = await bee(["facts", "list", "--json", "--limit", "100"]).catch(() => ({}));
    ctx.upsert(
      (facts.facts || []).map((f) => ({
        ext_id: `fact:${f.id}`,
        kind: "fact",
        title: f.text.slice(0, 140),
        body: f.text,
        ts: f.created_at,
        meta: { tags: f.tags, confirmed: f.confirmed },
      })),
    );
    const todos = await bee(["todos", "list", "--json", "--limit", "100"]).catch(() => ({}));
    ctx.upsert(
      (todos.todos || []).map((t) => ({
        ext_id: `todo:${t.id}`,
        kind: "todo",
        title: t.text,
        body: t.text,
        ts: t.created_at,
        meta: { completed: t.completed, alarm_at: t.alarm_at || null },
      })),
    );
      },
};

function firstLine(md) {
  if (!md) return "";
  const l = md.split("\n").find((x) => x.trim());
  return (l || "").replace(/^#+\s*/, "").trim();
}
