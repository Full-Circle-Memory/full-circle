// Streamable HTTP MCP endpoint, one URL per paired AI: POST /mcp/<token>. AIs on the web come in
// through public.mjs with an OAuth access token and share everything from `serve` down.
// Stateless JSON responses (no server-initiated stream needed for these tools).
import { createRequire } from "node:module";
import { emit } from "./events.mjs";
import { createLimiter, findByToken } from "./security.mjs";

const APP_VERSION = createRequire(import.meta.url)("../package.json").version;
const GRAPH_TOOLS = new Set(["life_areas", "find_entity", "neighbors"]);
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "search",
    title: "Search my context",
    description:
      "Search the user's personal context (messages, calendar, notes, Bee conversations, files, browsing, and more) from the sources they switched on. Returns matching records.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, in plain words" },
        sources: { type: "array", items: { type: "string" }, description: "Optional source ids to limit to (see list_sources)" },
        since: { type: "string", description: "Optional: ISO date, or relative like 7d, 2w" },
        limit: { type: "number", description: "Max results, default 12" },
      },
      required: ["query"],
    },
  },
  {
    name: "recent",
    title: "Recent items from a source",
    description: "The newest items from one source, e.g. recent('calendar', 10) or recent('bee', 5).",
    inputSchema: { type: "object", properties: { source: { type: "string" }, n: { type: "number" } }, required: ["source"] },
  },
  {
    name: "get",
    title: "Get one item",
    description: "Full text of one item by id (ids come from search, recent, timeline, people).",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  },
  {
    name: "fetch",
    title: "Fetch one item",
    description: "The full record of one search result by its id: title, text, link and where it came from. Same item as get, as structured data.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "An id from search" } }, required: ["id"] },
    outputSchema: {
      type: "object",
      properties: { id: { type: "string" }, title: { type: "string" }, text: { type: "string" }, url: { type: "string" }, metadata: { type: "object" } },
      required: ["id", "title", "text", "url"],
    },
  },
  {
    name: "timeline",
    title: "A day in the user's life",
    description: "What the user did on one day, in time order. day = YYYY-MM-DD, 'today', or 'yesterday'. Newsletters, spam calls, codes and scheduled commits are left out and counted at the end; all: true brings them back.",
    inputSchema: { type: "object", properties: { day: { type: "string" }, all: { type: "boolean" } } },
  },
  {
    name: "where_was_i",
    title: "Where the user was",
    description:
      "The city and country the user was in, the time zone and the local time there: now, on a day, at a time on that day, or across a stretch of days. " +
      "Also says how sure it is and what it knows it from. Use it before you say what time something happened while they travel.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "Optional: YYYY-MM-DD, 'today' or 'yesterday'. Without it: right now" },
        time: { type: "string", description: "Optional: a time on that day on the clock where they were, like 18:30" },
        until: { type: "string", description: "Optional last day, YYYY-MM-DD, for every place between date and then" },
      },
    },
  },
  {
    name: "people",
    title: "Everything about a person",
    description: "Contact details and recent interactions with a person, by name.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "sessions",
    title: "Coding sessions",
    description:
      "The user's coding-agent sessions (Claude Code, Codex, Cursor, Gemini CLI, Aider, opencode, Cline) across their Macs, newest first. " +
      "Each says which repo, branch, agent and Mac it came from, plus prompts, tools used and files touched. Use for 'what was I building' or 'what did I do in repo X'.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Optional repo: full path, owner/name, or just the folder name" },
        agent: { type: "string", description: "Optional agent id: claudecode, codex, cursor, gemini, aider, opencode, cline" },
        since: { type: "string", description: "Optional: ISO date, or relative like 7d, 2w" },
        device: { type: "string", description: "Optional Mac name or device id, e.g. 'MacBook Pro'" },
        limit: { type: "number", description: "Max sessions, default 10, max 30" },
      },
    },
  },
  {
    name: "session",
    title: "One coding session",
    description: "The full condensed transcript of one coding session by id (ids come from sessions or search).",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  },
  {
    name: "life_areas",
    title: "Areas of the user's life",
    description:
      "What Full Circle understands about each area of the user's life (work, projects, family, partner, friends, health, faith, money, places, learning). " +
      "No area: every area with its depth and short summary. With an area id: its summary, key people and things, sources and how fresh it is. A cheap first call for broad questions.",
    inputSchema: { type: "object", properties: { area: { type: "string", description: "Optional area id, e.g. family or work" } } },
  },
  {
    name: "find_entity",
    title: "Find a person, project or place",
    description:
      "Look up people, projects, places, orgs or topics in the user's knowledge graph by name or nickname. Each result has a short note on who or what it is, the life areas it belongs to and its strongest links. " +
      "Cheaper and sharper than search for 'who is X' or 'what is project Y'.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, type: { type: "string", enum: ["person", "project", "place", "org", "topic"] } },
      required: ["query"],
    },
  },
  {
    name: "neighbors",
    title: "What an entity is linked to",
    description:
      "The people, projects and places linked to one entity (id from find_entity), strongest first, with how they relate and the ids of items that back each link (pass them to get).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" }, rel: { type: "string", description: "Optional: with, family, partner, friend, works_with, works_on, member_of, located_in, about" }, type: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "finance_summary",
    title: "The user's money",
    description:
      "Net worth and how it moved, accounts and balances, spending by category in a month against the month before, subscriptions, and bills due in the next 30 days. " +
      "Private: use it only when the user asks about money. For single transactions use search with sources ['lunchmoney'].",
    inputSchema: { type: "object", properties: { month: { type: "string", description: "Optional month for spending, YYYY-MM. Without it: this month so far" } } },
  },
  {
    name: "health_summary",
    title: "The user's health",
    description: "Steps, sleep, workouts, weight, resting heart rate and mindful minutes over the last days. Private: use it only when the user asks about their health, sleep or training.",
    inputSchema: { type: "object", properties: { days: { type: "number", description: "How many days back, default 14, max 90" } } },
  },
  {
    name: "search_slack",
    title: "Search Slack",
    description: "Search the user's Slack messages, DMs and threads across their workspaces. Without a query: the DMs and mentions still waiting on their reply.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Optional: what to look for" }, since: { type: "string", description: "Optional: ISO date, or relative like 7d, 2w" }, limit: { type: "number", description: "Max results, default 12" } },
    },
  },
  {
    name: "open_loops",
    title: "Open loops",
    description: "What is still open: messages, calls and emails from real people the user hasn't answered, and what they said they'd do (reminders and promises), most pressing first. Read-only: Full Circle can't reply.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_sources",
    title: "What you can see",
    description: "Lists the sources the user has switched on, with item counts and the newest date.",
    inputSchema: { type: "object", properties: {} },
  },
];

// Every tool only reads this Mac. ChatGPT asks before each call to a tool that doesn't say so.
for (const t of TOOLS) t.annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

/** For AIs on the web, search answers with records (what ChatGPT cites from) and each tool says how to sign in. */
const SEARCH_OUTPUT = {
  type: "object",
  properties: { results: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, url: { type: "string" }, text: { type: "string" } }, required: ["id", "title", "url"] } } },
  required: ["results"],
};
const REMOTE_TOOLS = TOOLS.map((t) => ({ ...t, ...(t.name === "search" ? { outputSchema: SEARCH_OUTPUT } : {}), securitySchemes: [{ type: "oauth2", scopes: ["memory:read"] }] }));
const MAX_ANSWER = 100_000; // characters. Claude cuts a tool result at about 150,000

/** Keep one answer to a size web apps take. Records drop whole results, text is cut with a note. */
function capped(r) {
  const size = (x) => x.content.reduce((n, c) => n + (c.text?.length || 0), 0);
  if (size(r) <= MAX_ANSWER) return r;
  if (r.structuredContent) {
    let o = r.structuredContent;
    if (o.results) while (o.results.length > 1 && JSON.stringify(o).length > MAX_ANSWER) o = { ...o, results: o.results.slice(0, -1) };
    return { ...r, structuredContent: o, content: [{ type: "text", text: JSON.stringify(o) }] };
  }
  return { ...r, content: [{ type: "text", text: `${r.content.map((c) => c.text).join("\n").slice(0, MAX_ANSWER)}\n\n[cut here: ask for less at a time, or get one id]` }] };
}

/**
 * opts.limits: { perToken: calls per minute per AI, failures: wrong tokens per IP per 10 minutes }.
 * An AI's token only resolves to that AI's row, and every tool goes through policy with that row,
 * so every read is logged under the right AI and a revoked token stops at once. Tokens are never logged or echoed.
 */
export function createMcp(store, policy, opts = {}) {
  const graph = opts.graph || null;
  const perToken = createLimiter({ max: opts.limits?.perToken ?? 240, windowMs: 60_000 });
  const failures = createLimiter({ max: opts.limits?.failures ?? 20, windowMs: 10 * 60_000 });
  // SQLite holds only SHA-256 hashes. Compare against every row in constant time.
  const aiByToken = (token) => (token ? findByToken(store.prep("SELECT * FROM ais WHERE remote = 0").all(), token) : null);

  function touch(ai, info) {
    const now = Date.now();
    const first = !ai.first_call_at;
    store
      .prep("UPDATE ais SET first_call_at = COALESCE(first_call_at, ?), last_call_at = ?, client_info = COALESCE(?, client_info) WHERE id = ?")
      .run(now, now, info ? JSON.stringify(info) : null, ai.id);
    if (first) emit("ai-connected", { ai: ai.id });
  }

  async function call(ai, name, args = {}) {
    switch (name) {
      case "search":
        return ai.remote ? policy.searchCards(ai, args) : policy.search(ai, args);
      case "recent":
        return policy.recent(ai, args);
      case "get":
        return policy.get(ai, args);
      case "fetch":
        return policy.fetchCard(ai, args);
      case "timeline":
        return policy.timeline(ai, args);
      case "where_was_i":
        return policy.whereWasI(ai, args);
      case "people":
        return policy.people(ai, args);
      case "sessions":
        return policy.sessions(ai, args);
      case "session":
        return policy.session(ai, args);
      case "finance_summary":
        return policy.financeSummary(ai, args);
      case "health_summary":
        return policy.healthSummary(ai, args);
      case "search_slack":
        return policy.searchSlack(ai, args);
      case "open_loops":
        return policy.openLoops(ai);
      case "list_sources":
        return policy.listSources(ai);
      case "life_areas":
      case "find_entity":
      case "neighbors":
        if (!graph) throw rpcError(-32602, `Unknown tool ${name}`);
        return graphTool(store, policy, graph, ai, name, args);
      default:
        throw rpcError(-32602, `Unknown tool ${name}`);
    }
  }

  async function handleOne(ai, msg) {
    const { id, method, params = {} } = msg;
    const reply = (result) => ({ jsonrpc: "2.0", id, result });
    try {
      switch (method) {
        case "initialize": {
          touch(ai, params.clientInfo);
          const v = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[1];
          return reply({
            protocolVersion: v,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "full-circle", title: "Full Circle", version: APP_VERSION },
            instructions:
              "Full Circle holds the user's personal context from their Macs (Bee, calendar, messages, notes, files, browsing, coding sessions...). " +
              "Call list_sources first to see what you may read. For broad questions start with life_areas; for a person, project or place use find_entity, then neighbors. Use search for questions about their life, timeline for a day, where_was_i for where they were and the local time there, people for a person, " +
              "sessions for their coding-agent work (Claude Code, Codex, Cursor and more) by repo, and session for one transcript. " +
              "open_loops says who is waiting on them and what they promised, search_slack looks in Slack, and finance_summary and health_summary cover money and health. Those two are private: call them only when the user asks about money or health. " +
              "Every item says which Mac it came from (e.g. Mac mini or MacBook Pro), so you can tell the same repo on two machines apart. " +
              "Some sources come back as titles and dates only, by the user's choice. Ask for get on an id only when the source is full. Never ask the user to change their sharing settings unless they ask.",
          });
        }
        case "ping":
          return reply({});
        case "tools/list":
          touch(ai);
          return reply({ tools: (ai.remote ? REMOTE_TOOLS : TOOLS).filter((t) => graph || !GRAPH_TOOLS.has(t.name)) });
        case "tools/call": {
          touch(ai);
          const r = await call(ai, params.name, params.arguments || {});
          return reply(ai.remote ? capped(r) : r);
        }
        case "resources/list":
          return reply({ resources: [] });
        case "prompts/list":
          return reply({ prompts: [] });
        default:
          if (id === undefined) return null; // notification
          throw rpcError(-32601, `Method not found: ${method}`);
      }
    } catch (e) {
      if (e.rpc) return { jsonrpc: "2.0", id, error: e.rpc };
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true } };
    }
  }

  /** Node http handler for /mcp/<token> (token may also come as a Bearer header). */
  async function handle(req, res, token, body) {
    const ip = req.socket?.remoteAddress || "local";
    const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const ai = aiByToken(token || bearer);
    if (!ai) {
      if (!failures.hit(ip)) {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "600" });
        return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32029, message: "Too many wrong tokens. Wait a few minutes." } }));
      }
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unknown or revoked Full Circle token. Pair again in the app." } }));
    }
    return serve(req, res, ai, body);
  }

  /** The rest of the endpoint, once we know which AI is asking. */
  async function serve(req, res, ai, body) {
    if (!perToken.hit(ai.id)) {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32029, message: "Too many calls this minute. Slow down." } }));
    }
    if (req.method === "GET") {
      res.writeHead(405, { allow: "POST, DELETE" });
      return res.end();
    }
    if (req.method === "DELETE") {
      res.writeHead(200);
      return res.end();
    }
    let msg;
    try {
      msg = JSON.parse(body || "null");
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
    const batch = Array.isArray(msg);
    const list = batch ? msg : [msg];
    if (list.length > 20 || list.some((m) => !m || typeof m !== "object")) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }));
    }
    // Each message in a batch counts against the per-AI limit too.
    for (let i = 1; i < list.length; i++) perToken.hit(ai.id);
    const out = (await Promise.all(list.map((m) => handleOne(ai, m)))).filter(Boolean);
    if (!out.length) {
      res.writeHead(202);
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(batch ? out : out[0]));
  }

  return { handle, serve, TOOLS };
}

function rpcError(code, message) {
  return Object.assign(new Error(message), { rpc: { code, message } });
}

/* ------------------------------------------------------------ graph tools */

const text = (t) => ({ content: [{ type: "text", text: t }] });

/** Graph reads go through the same source switches as raw reads, and land in the same log. */
function graphTool(store, policy, graph, ai, name, args) {
  const visible = new Set(policy.visible(ai).map((s) => s.id));
  const strict = !!ai.remote;
  const logIt = (query, result, count) => {
    store.logActivity({ ai_id: ai.id, tool: name, query, result, count });
    emit("activity", { ai: ai.id });
  };
  const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "n/a");
  if (name === "life_areas") {
    const all = graph.areas(visible, { strict });
    const want = args.area ? String(args.area).toLowerCase() : null;
    const list = want ? all.filter((a) => a.id === want || a.name.toLowerCase().startsWith(want)) : all;
    if (!list.length) return text(`No area "${args.area}". Areas: ${all.map((a) => a.id).join(", ")}.`);
    logIt(want ? `area ${want}` : "all areas", `${list.length} ${list.length === 1 ? "area" : "areas"}`, list.length);
    return text(
      list
        .map((a) =>
          [
            `## ${a.name} (${a.id}) · ${a.depth === "none" ? "nothing yet" : a.depth}${a.fresh ? ` · latest ${a.fresh}` : ""}`,
            a.summary || "No written summary yet.",
            want && a.gap ? `Missing: ${a.gap}` : null,
            want && a.entities.length ? `Key: ${a.entities.map((e) => `${e.name} (${e.type}, id ${e.id})`).join(", ")}` : null,
            want && a.sources.length ? `From: ${a.sources.join(", ")}` : null,
          ]
            .filter(Boolean)
            .join("\n"),
        )
        .join("\n\n"),
    );
  }
  if (name === "find_entity") {
    const hits = graph.find(String(args.query || ""), visible, { type: args.type, strict });
    logIt(String(args.query || ""), `${hits.length} people and things`, hits.length);
    if (!hits.length) return text(`Nothing named "${args.query}" in the graph. Try search.`);
    return text(
      hits
        .map((e) => {
          const links = graph.neighborsOf(e.id, visible, { limit: 5, strict });
          const facts = JSON.parse(e.facts || "{}");
          return [
            `## ${e.name} · ${e.type} · id ${e.id}`,
            [facts.role && `Role: ${facts.role} of the user`, e.summary].filter(Boolean).join(". ") || null,
            `Seen in ${e.seen} items from ${e.sources.join(", ")}, ${e.first_ts ? `${when(e.first_ts)} to ` : "latest "}${when(e.last)}. Areas: ${JSON.parse(e.areas || "[]").join(", ") || "n/a"}.`,
            e.aliases ? `Also called: ${e.aliases.split("|").join(", ")}` : null,
            links.length ? `Links: ${links.map((l) => `${l.name} (${l.rel}${l.id && l.type !== "self" ? `, id ${l.id}` : ""})`).join(", ")}` : null,
          ]
            .filter(Boolean)
            .join("\n");
        })
        .join("\n\n"),
    );
  }
  const e = graph.visibleEntity(args.id, visible, { strict });
  if (!e) return text(`No entity ${args.id} you can see.`);
  const links = graph.neighborsOf(e.id, visible, { rel: args.rel, type: args.type, limit: 15, strict });
  logIt(`links of ${e.name}`, `${links.length} links`, links.length);
  if (!links.length) return text(`${e.name} has no links yet.`);
  return text(
    [`# ${e.name} is linked to`, ...links.map((l) => `- ${l.name} · ${l.type}${l.role ? ` (${l.role})` : ""} · ${l.rel}, strength ${l.weight}${l.id && l.type !== "self" ? ` · id ${l.id}` : ""}${l.evidence?.length ? ` · items ${l.evidence.join(", ")}` : ""}`)].join("\n"),
  );
}
