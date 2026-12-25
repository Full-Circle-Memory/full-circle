// The privacy line. Every AI read goes through here: the source switch is the permission,
// and an activity row lands per source touched, blocked reads included. Nothing here calls a model.
import { CONNECTORS, connector } from "./registry.mjs";
import { emit } from "./events.mjs";
import { STANDING, eventDays, localBody, metaOf } from "./daybook.mjs";
import { financeText, healthText, loopsText, slackText } from "./answers.mjs";
import { FINANCE } from "./finance/summary.mjs";
import { HEALTH } from "./health/summary.mjs";
import { openLoops } from "./loops.mjs";
import { selfNameOf } from "./people.mjs";
import { REASONS, relevance } from "./relevance.mjs";
import { flatTrack, placeName, trackOf } from "./track.mjs";
import { DAY } from "./util.mjs";
import { dayIn, midnightIn, stepDay } from "./zone.mjs";
import { KIND as CODING, querySessions, resolveDevices } from "./connectors/_coding.mjs";

const RAW_CAP = 4000; // chars of body per item in list results
const CARD_TEXT = 2000; // and per record in searchCards

export function createPolicy(store) {
  // One memory, one gate: a source that is on is readable in full by every AI on this Mac.
  // A source that is off is invisible to all of them. An AI on the web (ai.remote) also needs the
  // source picked for it when it was connected. Its list only ever narrows what the switches allow.
  const on = (id) => store.source(id).enabled === 1;
  const picked = (ai, id) => !ai?.remote || !!store.prep("SELECT 1 FROM access WHERE ai_id = ? AND source = ? AND level = 'full'").get(ai.id, id);
  const enabled = (id, ai) => on(id) && picked(ai, id);
  const levelFor = (ai, source) => (enabled(source, ai) ? "full" : "off");
  const name = (id) => connector(id)?.name || id;
  const whyNot = (id) => `Blocked · ${on(id) ? "not shared with this AI" : "source is off"}`;
  // An AI on the web isn't told which switches are on, only what it was given.
  const isOff = (id, ai) => (ai.remote ? "not shared with this AI" : "switched off");
  /**
   * Where they were shapes every time we print, so an AI on the web without Location gets this Mac's
   * clock, and one with it gets a track made only from the sources it may read.
   */
  function trackFor(ai) {
    if (!ai?.remote) return trackOf(store);
    return enabled("location", ai) ? trackOf(store, Date.now(), new Set(split(ai).may)) : flatTrack();
  }
  /**
   * Sources this AI may read and the ones held back. Look in each group on its own: what is held
   * back is only for the log, and must never change what the AI gets, or how much of it.
   */
  function split(ai, ids = CONNECTORS.map((c) => c.id)) {
    const by = Map.groupBy(ids, (id) => enabled(id, ai));
    return { may: by.get(true) || [], held: by.get(false) || [] };
  }

  /** Sources an AI can read: switched on, shared with it, and actually readable (detected, or holding items). */
  function visible(ai) {
    const counts = store.sourceCounts();
    return CONNECTORS.filter((c) => {
      if (!enabled(c.id, ai)) return false;
      const s = store.source(c.id);
      return s.state === "available" || (counts[c.id]?.n > 0 && s.state !== "not_found");
    }).map((c) => ({ id: c.id, name: c.name, level: "full" }));
  }

  function log(ai, tool, query, rows) {
    for (const r of rows) store.logActivity({ ai_id: ai.id, tool, query, ...r });
    if (!rows.length) store.logActivity({ ai_id: ai.id, tool, query: query || "(empty)", result: "No matches", count: 0 });
    emit("activity", { ai: ai.id });
  }

  /**
   * Apply the source gate to a list of items. Returns { blocks: [{ source, level, items }], logRows }.
   * Switched-off sources vanish from the answer but still land in the log as blocked.
   */
  async function shape(ai, query, items, { full = false, cap } = {}) {
    const bySource = new Map();
    const track = trackFor(ai);
    const body = localBody(items, track);
    for (const it of items) {
      if (!bySource.has(it.source)) bySource.set(it.source, []);
      bySource.get(it.source).push(it);
    }
    const blocks = [];
    const logRows = [];
    for (const [source, list] of bySource) {
      if (!enabled(source, ai)) {
        logRows.push({ source, level: "off", blocked: true, count: list.length, result: whyNot(source) });
        continue;
      }
      blocks.push({ source, level: "full", items: list.map((it) => rawItem({ ...it, body: body(it) }, full, store, track, cap)) });
      logRows.push({ source, level: "full", count: list.length, result: `${list.length} ${plural(list.length, "item")}` });
    }
    return { blocks, logRows };
  }

  /* ---------------------------------------------------------------- tools */

  /** What a search found, gated and logged. `search` prints it as text, `searchCards` as records. */
  async function hits(ai, { query, sources, since, limit = 12 }) {
    const { may, held } = split(ai, sources?.length ? sources.map(resolveSource).filter(Boolean) : undefined);
    const from = parseSince(since);
    const allowed = store.search(query, { sources: may, since: from, limit: count(limit, 12, 30) });
    const blocked = store.search(query, { sources: held, since: from, limit: 60, loose: false });
    const { blocks, logRows } = await shape(ai, query, [...allowed, ...blocked]);
    log(ai, "search", query, logRows);
    return blocks;
  }
  const search = async (ai, args) => render(await hits(ai, args), `No results you have access to for "${args.query}".`);

  /** The same search in the shape ChatGPT reads: { results: [{ id, title, url, text }] }. */
  async function searchCards(ai, args) {
    const found = (await hits(ai, args)).flatMap((b) => b.items);
    return card({ results: found.map((it) => ({ id: String(it.id), title: titleOf(it), url: urlOf(it), text: `${about(it)}\n${it.body.slice(0, CARD_TEXT)}` })) });
  }

  /** One whole item in the shape ChatGPT reads: { id, title, text, url, metadata }. */
  async function fetchCard(ai, { id }) {
    const it = store.item(Number(id));
    const { blocks, logRows } = it ? await shape(ai, `item ${id}`, [it], { full: true }) : { blocks: [], logRows: [] };
    if (it) log(ai, "fetch", `${it.title}`.slice(0, 120), logRows);
    const got = blocks[0]?.items[0];
    if (!got) return { ...text(ai.remote ? `No item ${id} you can read.` : it ? `That item is in ${name(it.source)}, which is ${isOff(it.source, ai)}.` : `No item ${id}.`), isError: true };
    return card({ id: String(got.id), title: titleOf(got), text: `${about(got)}\n${got.body}${got.truncated ? "\n[cut here: the item is longer]" : ""}`, url: urlOf(got), metadata: { source: name(it.source), kind: got.kind, date: got.when } });
  }
  /** A link for citations: the item's own web address, or a page that says where it lives. */
  function urlOf(it) {
    const own = [it.meta?.url, it.meta?.link].find((u) => /^https?:\/\//i.test(u || ""));
    const base = store.getSetting("public_url", null);
    return own || (base ? `${base}/open/${it.id}` : `onecontext://item/${it.id}`);
  }

  async function recent(ai, { source, n = 10 }) {
    const id = resolveSource(source);
    if (!id) return text(`Unknown source "${source}". Call list_sources to see what you can read.`);
    const list = store.recent(id, count(n, 10, 50));
    const { blocks, logRows } = await shape(ai, `recent ${name(id)}`, list.length ? list : []);
    if (!list.length) {
      const level = levelFor(ai, id);
      store.logActivity({ ai_id: ai.id, tool: "recent", query: `recent ${name(id)}`, source: id, level, blocked: level === "off", result: level === "off" ? whyNot(id) : "Empty" });
      emit("activity");
      return text(level === "off" ? `${name(id)} is ${isOff(id, ai)}.` : `Nothing in ${name(id)} yet.`);
    }
    log(ai, "recent", `newest ${list.length}`, logRows);
    return render(blocks, `${name(id)} is ${isOff(id, ai)}.`);
  }

  async function get(ai, { id }) {
    const it = store.item(id);
    if (!it) return text(`No item ${id}${ai.remote ? " you can read" : ""}.`);
    const { blocks, logRows } = await shape(ai, `item ${id}`, [it], { full: true });
    log(ai, "get", `${it.title}`.slice(0, 120), logRows);
    return render(blocks, ai.remote ? `No item ${id} you can read.` : `That item is in a source that is switched off.`);
  }

  async function timeline(ai, { day, all = false }) {
    const track = trackFor(ai);
    const key = parseDay(day, track);
    const { from, to, parts } = track.parts(key);
    const label = dayName(key);
    const allDay = (it) => metaOf(it).allDay;
    const rel = relevance(store);
    const out = new Map(); // reason -> how many, from sources this AI may read
    const theirs = (it) => {
      const why = all ? null : rel.why(it);
      if (why && enabled(it.source, ai)) out.set(why, (out.get(why) || 0) + 1);
      return !why;
    };
    const list = [
      // An all-day event belongs to its date, wherever they were.
      ...store.range(from - DAY, to + DAY, ["calendar"]).filter((it) => allDay(it) && eventDays(it)[0] === key),
      ...store.range(from, to).filter((it) => it.kind !== "contact" && !STANDING.includes(it.kind) && it.source !== "location" && !allDay(it)),
    ].filter(theirs);
    const { blocks, logRows } = await shape(ai, `timeline ${label}`, list);
    log(ai, "timeline", label, logRows);
    const zones = [...new Set(parts.map((p) => p.label).filter(Boolean))];
    return render(blocks, `Nothing you have access to on ${label}.`, { header: `Timeline for ${label}${zones.length ? ` (${zones.join(", then ")})` : ""}`, timeline: true, footer: out.size ? `## Left out (all: true shows them)\n${[...out].map(([why, n]) => `- ${REASONS[why]}: ${n}`).join("\n")}` : "" });
  }

  /** Where they were and the clock there. Behind the location switch, like any other source. */
  function whereWasI(ai, { date, time, until } = {}) {
    const track = trackFor(ai);
    const now = Date.now();
    const key = date ? parseDay(date, track) : null;
    const query = [key ? dayName(key) : "right now", key && time, until && `to ${until}`].filter(Boolean).join(" ");
    const row = { ai_id: ai.id, tool: "where_was_i", query, source: "location" };
    if (!track.on || !enabled("location", ai)) {
      store.logActivity({ ...row, level: "off", blocked: true, result: whyNot("location") });
      emit("activity", { ai: ai.id });
      return text(`Location is ${isOff("location", ai)}.`);
    }
    let from = now;
    let to = now + 1;
    if (key) {
      const end = until ? parseDay(until, track) : key;
      from = track.dayStart(key);
      to = track.dayStart(stepDay(end < key ? key : end, 1));
      const m = /^(\d{1,2})(?::?(\d{2}))?\s*(am|pm)?$/i.exec(String(time || "").trim());
      if (m) {
        const min = ((m[3] ? m[1] % 12 : +m[1]) + (/p/i.test(m[3] || "") ? 12 : 0)) * 60 + Number(m[2] || 0);
        // The clock can show the same time twice on a travel day, or never. Take the first, else the closest.
        const times = track.segments.map((s) => midnightIn(s.zone, key) + min * 60_000);
        from = track.segments.map((s, i) => times[i] >= s.start && times[i] < s.end && times[i]).find(Boolean) || Math.min(to - 1, Math.max(from, midnightIn(track.zone(from), key) + min * 60_000));
        to = from + 1;
      }
    }
    const list = track.segments.filter((s) => s.start < to && s.end > from);
    const macs = (s) => [...new Set(s.by.map((b) => (b.by === "mac" ? `the clock on ${store.deviceName(b.device)}` : SIGNS[b.by])))].join(", ");
    const lines = list.map((s) => {
      const a = Math.max(from, s.start);
      const b = Math.min(to, s.end);
      const clock = (ms) => `${track.dayLabel(ms)} ${track.timeLabel(ms)}`;
      const span = to - from <= 1 ? `${clock(a)} there (${new Date(a).toISOString()})` : `${clock(a)} to ${b > now ? (a > now ? clock(b - 1) : "now or later") : clock(b - 1)}, local time there`;
      return [
        `## ${[placeName(s), s.country].filter((x, i, l) => x && l.indexOf(x) === i).join(", ")}`,
        span,
        `Time zone ${s.zone} (${track.gmt(a)})`,
        a > now ? "In the future: this is where they are now, not a plan. Check the calendar." : `${s.sure >= 0.85 ? "Sure" : s.sure >= 0.5 ? "Likely" : "A guess"}, from ${macs(s) || "where they usually are"}`,
      ].join("\n");
    });
    store.logActivity({ ...row, level: "full", count: list.length, result: `${list.length} ${plural(list.length, "place")}` });
    emit("activity", { ai: ai.id });
    return text(lines.join("\n\n"));
  }

  async function people(ai, { name: who }) {
    const { may, held } = split(ai);
    const list = [...store.people(who, 40, may), ...store.people(who, 40, held)];
    const { blocks, logRows } = await shape(ai, `people ${who}`, list);
    log(ai, "people", who, logRows);
    return render(blocks, `Nothing about "${who}" in sources that are on.`);
  }

  function listSources(ai) {
    const { dayLabel } = trackFor(ai);
    const counts = store.sourceCounts();
    const vis = visible(ai);
    store.logActivity({ ai_id: ai.id, tool: "list_sources", result: `${vis.length} source ${vis.length === 1 ? "name" : "names"}, no items` });
    emit("activity");
    if (!vis.length) return text("No source is on and readable yet. The user turns sources on in the Full Circle app.");
    return text(
      vis
        .map((s) => `- ${s.id} (${s.name}) · ${counts[s.id]?.n ?? 0} items, newest ${counts[s.id]?.latest ? dayLabel(counts[s.id].latest) : "n/a"}`)
        .join("\n"),
    );
  }

  /** Coding sessions across agents and Macs. Every agent is its own source with its own switch. */
  async function sessions(ai, { repo, agent, since, device, limit = 10 } = {}) {
    const agents = agent ? [resolveSource(agent)].filter(Boolean) : null;
    if (agent && !agents.length) return text(`Unknown agent "${agent}". Try claudecode, codex, cursor, gemini, aider, opencode or cline.`);
    const { may, held } = split(ai, agents || undefined);
    const find = (ids) => (ids.length ? querySessions(store, { agents: ids, repo, since: parseSince(since), devices: resolveDevices(store, device), limit: count(limit, 10, 30) }) : []);
    const [allowed, blocked] = [find(may), find(held)];
    const q = ["sessions", repo, agent, since, device].filter(Boolean).join(" ");
    const { blocks, logRows } = await shape(ai, q, [...allowed, ...blocked].map(sessionCard), { cap: 1500 });
    log(ai, "sessions", q, logRows);
    return render(blocks, `No coding sessions you have access to${repo ? ` for ${repo}` : ""}.`);
  }

  async function session(ai, { id }) {
    const it = store.item(id);
    if (!it || it.kind !== CODING) return text(`No coding session ${id}.`);
    const { blocks, logRows } = await shape(ai, `session ${id}`, [sessionCard(it)], { full: true });
    log(ai, "session", `${it.title}`.slice(0, 120), logRows);
    return render(blocks, ai.remote ? `No coding session ${id}.` : `That session is from an agent that is switched off.`);
  }

  /** An answer worked out from one or more sources, each behind its own switch: [{ id, say }], say() gives text or null. */
  function answer(ai, tool, query, parts, { off, empty }) {
    const out = [];
    for (const { id, say } of parts) {
      const row = { ai_id: ai.id, tool, query, source: id };
      if (!enabled(id, ai)) {
        store.logActivity({ ...row, level: "off", blocked: true, result: whyNot(id) });
        continue;
      }
      const said = say();
      store.logActivity({ ...row, level: "full", count: said ? 1 : 0, result: said ? "Summary" : "Empty" });
      if (said) out.push(said);
    }
    emit("activity", { ai: ai.id });
    if (out.length) return text(out.join("\n\n"));
    if (parts.some((p) => enabled(p.id, ai))) return text(empty);
    return text(ai.remote ? "The user hasn't shared that with this AI." : off);
  }

  const financeSummary = (ai, { month } = {}) =>
    answer(ai, "finance_summary", month || "this month", FINANCE.map((id) => ({ id, say: () => financeText(store, { month: /^\d{4}-\d{2}$/.test(month || "") ? month : null }) })), {
      off: "Money is switched off. The user can turn it on in Full Circle.",
      empty: "No accounts or transactions yet.",
    });
  const healthSummary = (ai, { days } = {}) => {
    const n = Math.max(1, Math.min(90, Math.round(Number(days)) || 14));
    return answer(ai, "health_summary", `last ${n} days`, HEALTH.map((id) => ({ id, say: () => healthText(store, { n }) })), {
      off: "Health is switched off. The user can turn it on in Full Circle.",
      empty: "No health data in those days.",
    });
  };
  /** Slack with words to look for, or without: who is waiting on them there. */
  async function searchSlack(ai, { query, since, limit } = {}) {
    if (query) return search(ai, { query, sources: ["slack"], since, limit });
    return answer(ai, "search_slack", "waiting on a reply", [{ id: "slack", say: () => slackText(store) }], { off: "Slack is switched off.", empty: "Nobody is waiting on a reply in Slack." });
  }
  /** The Overview's list, minus what comes from a source that is off. */
  function loops(ai) {
    const all = openLoops(store, { self: selfNameOf(store) });
    const list = all.filter((l) => enabled(l.source, ai));
    const by = Map.groupBy(all, (l) => l.source);
    log(ai, "open_loops", "open loops", [...by].map(([source, of]) => (enabled(source, ai) ? { source, level: "full", count: of.length, result: `${of.length} ${plural(of.length, "item")}` } : { source, level: "off", blocked: true, count: of.length, result: whyNot(source) })));
    return text(loopsText(list) || "No open loops in the sources you can read.");
  }

  return { levelFor, visible, search, searchCards, fetchCard, recent, get, timeline, whereWasI, people, listSources, sessions, session, shape, financeSummary, healthSummary, searchSlack, openLoops: loops };
}

/* ------------------------------------------------------------------ helpers */

function rawItem(it, full, store, track, cap = RAW_CAP) {
  const body = full ? String(it.body).slice(0, 30000) : String(it.body).slice(0, cap);
  const devices = (it.devices || [it.device]).filter(Boolean).map((d) => store.deviceName(d));
  return { id: it.id, kind: it.kind, title: it.title, when: new Date(it.ts).toISOString(), at: whenThere(it, track), people: it.people || undefined, devices, body, truncated: it.body.length > body.length || undefined, meta: it.meta };
}

const SIGNS = { photos: "photos taken there", flight: "a flight on the calendar", trip: "a trip on the calendar", event: "calendar events there", browsing: "the clock on their browsing" };

/** An item's day and time on the clock where they were, named when it isn't the one they are on now. */
function whenThere(it, track) {
  if (metaOf(it).allDay) return `${dayName(eventDays(it)[0])}, all day`;
  const zone = track.zoneLabel(it.ts);
  return `${track.dayLabel(it.ts)} ${track.timeLabel(it.ts)}${zone ? ` ${zone}` : ""}`;
}

/** Put the session facts on top of the transcript, so they survive truncation. */
function sessionCard(it) {
  const m = it.meta || {};
  const tools = Object.entries(m.tools || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  const head = [
    `${m.agentName || it.source} in ${m.repo || m.project || "unknown folder"}${m.branch ? ` on ${m.branch}` : ""}${m.model ? ` · ${m.model}` : ""}`,
    `${m.turns ?? 0} prompts · ${m.minutes ?? 0} min active${m.started ? ` · started ${new Date(m.started).toISOString().slice(0, 16)}` : ""}`,
    tools && `tools: ${tools}`,
    m.files?.length && `files: ${m.files.slice(0, 15).join(", ")}${m.files.length > 15 ? ` (+${m.files.length - 15})` : ""}`,
  ].filter(Boolean);
  return { ...it, body: `${head.join("\n")}\n\n${it.body}` };
}

function render(blocks, empty, { header, timeline, footer } = {}) {
  if (!blocks.length) return text([empty, footer].filter(Boolean).join("\n\n"));
  const parts = header ? [`# ${header}`] : [];
  for (const b of blocks) {
    const n = connector(b.source)?.name || b.source;
    parts.push(`## ${n}`);
    const list = timeline ? [...b.items].sort((a, b) => a.when.localeCompare(b.when)) : b.items;
    for (const it of list) {
      parts.push(
        `### ${it.title}\nid: ${it.id} · ${it.kind} · ${it.at}${it.devices?.length ? ` · on ${it.devices.join(" + ")}` : ""}${it.people ? ` · people: ${it.people}` : ""}\n${it.body}${it.truncated ? "\n[truncated: call get with this id for the full text]" : ""}`,
      );
    }
  }
  if (footer) parts.push(footer);
  return text(parts.join("\n\n"));
}

const text = (t) => ({ content: [{ type: "text", text: t }] });
/** A record result: structured for clients that read it, the same JSON as text for the rest. */
const card = (o) => ({ content: [{ type: "text", text: JSON.stringify(o) }], structuredContent: o });
const titleOf = (it) => String(it.title || it.kind || "Untitled").slice(0, 300);
const about = (it) => [it.kind, it.at, it.people && `with ${it.people}`, it.devices?.length && `on ${it.devices.join(" + ")}`].filter(Boolean).join(", ");
/** A number an AI asked for, kept between 1 and max. */
const count = (n, usual, max) => Math.max(1, Math.min(max, Math.round(Number(n)) || usual));
const plural = (n, w) => (n === 1 ? w : `${w}s`);
export function resolveSource(s) {
  if (!s) return null;
  const k = String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = CONNECTORS.find((c) => c.id === k || c.catalog === k || c.name.toLowerCase().replace(/[^a-z0-9]/g, "") === k);
  return c?.id || null;
}

export function parseSince(s) {
  if (!s) return undefined;
  if (typeof s === "number") return s;
  const m = String(s).match(/^(\d+)\s*(d|day|days|w|week|weeks|h|hours?)$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2][0].toLowerCase();
    return Date.now() - n * (unit === "d" ? DAY : unit === "w" ? 7 * DAY : 3600e3);
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

const dayName = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** A day key from "2026-12-14", "yesterday" or anything a date can be read from. Today is theirs, not this Mac's. */
export function parseDay(day, track) {
  const today = track.day(Date.now());
  const by = { yesterday: -1, today: 0, tomorrow: 1 }[String(day || "today").toLowerCase()];
  if (by !== undefined) return stepDay(today, by);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return stepDay(day, 0);
  const t = Date.parse(day);
  return Number.isFinite(t) ? dayIn(track.zone(t), t) : today;
}
