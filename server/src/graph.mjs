// The knowledge graph: who and what matters in the user's life, how it connects, and a short
// read on each life area. Built on this Mac from the items already in the store. See
// docs/KNOWLEDGE-GRAPH.md. Full Circle never calls an AI provider: the AI step runs through the
// user's own CLI (or a local Ollama model), and it is off until the user picks a runner.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { CLAUDE_BUILTINS, CODEX_DISABLED, cleanEnv, findCli } from "./chat.mjs";
import { cleanPerson, selfNameOf } from "./people.mjs";
import { connector } from "./registry.mjs";
import { emit } from "./events.mjs";
import { trackOf } from "./track.mjs";
import { DAY } from "./util.mjs";
import { relevance } from "./relevance.mjs";
import { rankTopics } from "./topics.mjs";

/* ------------------------------------------------------------------ areas */

export const AREAS = [
  { id: "work", name: "Work", hint: "the job, colleagues, meetings, career", fill: ["mail", "calendar", "claudecode", "codex"] },
  { id: "projects", name: "Projects", hint: "side projects, products, things being built or made", fill: ["git", "claudecode", "codex", "notes"] },
  { id: "family", name: "Family", hint: "parents, siblings, relatives, family health and events", fill: ["imessage", "whatsapp", "calls"] },
  { id: "partner", name: "Partner", hint: "the romantic partner, dating, marriage, wedding plans", fill: ["imessage", "whatsapp", "photos"] },
  { id: "friends", name: "Friends and community", hint: "friends, groups, communities, volunteering, social plans", fill: ["whatsapp", "imessage", "calendar"] },
  { id: "health", name: "Health", hint: "body, food, exercise, sleep, doctors, habits, mood", fill: ["notes", "reminders", "bee"] },
  { id: "faith", name: "Faith and meaning", hint: "spiritual practice, religion, philosophy, meditation, values", fill: ["notes", "calendar", "books"] },
  { id: "money", name: "Money", hint: "income, spending, bills, investing, taxes, budgets", fill: ["mail", "notes"] },
  { id: "places", name: "Places and travel", hint: "home, cities, trips, flights, moves, visas", fill: ["photos", "calendar", "mail"] },
  { id: "learning", name: "Learning and interests", hint: "reading, courses, podcasts, research, hobbies, ideas", fill: ["books", "podcasts", "safari", "chrome"] },
];
const AREA_IDS = new Set(AREAS.map((a) => a.id));

/** Keyword hints for the free pass. The AI pass refines these. */
const KEYWORDS = {
  work: /\b(standup|stand-up|1:1|one on one|sprint|okr|roadmap|interview|recruiter|offer letter|performance review|all hands|all-hands|manager|onboarding|launch review|design review|jira|on-?call)\b/i,
  health: /\b(gym|workout|work out|lift|run|running|yoga|doctor|dentist|therapy|therapist|physio|clinic|hospital|chemo|surgery|protein|calories|macros|sleep|steps|weight|diet|meal prep|vitamin|meditat\w*)\b/i,
  money: /\b(bank|invoice|payment|paid|budget|transaction|tax|taxes|401k|ira|roth|stocks?|portfolio|rent|venmo|zelle|paycheck|salary|lunch money|credit card|refund|mortgage|net worth)\b/i,
  faith: /\b(vedanta|gita|bhagavad|upanishad|temple|puja|pooja|satsang|ashram|swami|swamini|bala vihar|spiritual|prayer|church|mosque|sermon|scripture|hari om)\b/i,
  places: /\b(flight|airport|boarding|hotel|airbnb|trip|travel|itinerary|visa|passport|check-?in|layover|uber to|lyft to|moving|lease|apartment)\b/i,
  learning: /\b(book|chapter|course|lecture|podcast|class|tutorial|reading|paper|research|learn(ing)?)\b/i,
  family: /\b(mom|mum|dad|mother|father|brother|sister|bro|sis|mama|masi|kaka|kaki|fai|nani|dada|dadi|nana|grandma|grandpa|cousin|aunt|uncle|family)\b/i,
  partner: /\b(girlfriend|boyfriend|fianc[eé]e?|wife|husband|partner|wedding|engagement|proposal|anniversary|date night)\b/i,
};

/** Areas whose words are specific enough to count for sure (nobody says "satsang" by accident). */
const SURE_WORDS = new Set(["faith"]);

/** Sources the AI pass reads. Everything else (browsing, screen time, call logs) is the free pass only. */
const AI_SOURCES = new Set(["notes", "bee", "imessage", "whatsapp", "mail", "calendar", "reminders", "claudecode", "codex", "cursor", "gemini", "voicememos", "obsidian", "chatgpt", "files", "slack", "spark"]);
/** What Spark files away from people. */
const OTHER_MAIL = new Set(["newsletter", "notification"]);
const CODING = new Set(["claudecode", "codex", "cursor", "gemini", "aider", "opencode", "cline", "windsurf"]);
const TYPES = new Set(["person", "project", "place", "org", "topic"]);
const RELS = new Set(["family", "partner", "friend", "works_with", "works_on", "member_of", "located_in", "about", "related"]);

/* ----------------------------------------------------------------- schema */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kg_entities (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  aliases TEXT NOT NULL DEFAULT '',
  summary TEXT,
  facts TEXT NOT NULL DEFAULT '{}',   -- {role: "dad"} from what the user's own items say
  areas TEXT NOT NULL DEFAULT '[]',
  mentions INTEGER NOT NULL DEFAULT 0,
  first_ts INTEGER,
  last_ts INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kg_mentions (
  entity_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  ts INTEGER NOT NULL,
  origin TEXT NOT NULL DEFAULT 'd',  -- d: read from the data, l: the AI pass
  PRIMARY KEY (entity_id, item_id)
);
CREATE INDEX IF NOT EXISTS kg_mentions_item ON kg_mentions (item_id);
CREATE TABLE IF NOT EXISTS kg_rels (
  src INTEGER NOT NULL, dst INTEGER NOT NULL, rel TEXT NOT NULL, item_id INTEGER NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY (src, dst, rel, item_id)
);
CREATE INDEX IF NOT EXISTS kg_rels_item ON kg_rels (item_id);
CREATE TABLE IF NOT EXISTS kg_edges (
  src INTEGER NOT NULL, dst INTEGER NOT NULL, rel TEXT NOT NULL, weight REAL NOT NULL, last_ts INTEGER,
  PRIMARY KEY (src, dst, rel)
);
CREATE INDEX IF NOT EXISTS kg_edges_dst ON kg_edges (dst);
CREATE TABLE IF NOT EXISTS kg_item_areas (
  item_id INTEGER NOT NULL, area TEXT NOT NULL, source TEXT NOT NULL, ts INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT 'd',
  PRIMARY KEY (item_id, area)
);
CREATE INDEX IF NOT EXISTS kg_item_areas_area ON kg_item_areas (area, ts DESC);
CREATE TABLE IF NOT EXISTS kg_items (
  item_id INTEGER PRIMARY KEY,
  seen_upd INTEGER NOT NULL,   -- the item's updated_at when the free pass read it
  llm_upd INTEGER              -- the item's updated_at when the AI pass read it
);
CREATE TABLE IF NOT EXISTS kg_areas (
  id TEXT PRIMARY KEY,
  summary TEXT,
  sources TEXT NOT NULL DEFAULT '[]',
  basis TEXT,
  runner TEXT,
  updated_at INTEGER
);
CREATE VIRTUAL TABLE IF NOT EXISTS kg_entities_fts USING fts5(name, aliases, summary, content='kg_entities', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS kg_entities_ai AFTER INSERT ON kg_entities BEGIN
  INSERT INTO kg_entities_fts(rowid, name, aliases, summary) VALUES (new.id, new.name, new.aliases, COALESCE(new.summary, ''));
END;
CREATE TRIGGER IF NOT EXISTS kg_entities_ad AFTER DELETE ON kg_entities BEGIN
  INSERT INTO kg_entities_fts(kg_entities_fts, rowid, name, aliases, summary) VALUES ('delete', old.id, old.name, old.aliases, COALESCE(old.summary, ''));
END;
CREATE TRIGGER IF NOT EXISTS kg_entities_au AFTER UPDATE OF name, aliases, summary ON kg_entities BEGIN
  INSERT INTO kg_entities_fts(kg_entities_fts, rowid, name, aliases, summary) VALUES ('delete', old.id, old.name, old.aliases, COALESCE(old.summary, ''));
  INSERT INTO kg_entities_fts(rowid, name, aliases, summary) VALUES (new.id, new.name, new.aliases, COALESCE(new.summary, ''));
END;
`;

/* ---------------------------------------------------------------- helpers */

export const normKey = (s) =>
  String(s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const hash = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 24);
const oneLine = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

/** Depth as a word. Never a raw number in the UI. */
export function rateDepth({ evidence = 0, sure = evidence, guess = 0, sources = 0, entities = 0, latest }, now = Date.now()) {
  if (!sure && !guess) return "none";
  if (latest && now - latest > 30 * DAY) return "stale";
  // Word-hint guesses only count a quarter, so depth grows as the AI actually reads.
  if (sure >= 300 && sources >= 4 && entities >= 20) return "deep";
  if ((sure >= 60 && sources >= 2) || (sure + guess / 4 >= 300 && sources >= 3)) return "solid";
  return "thin";
}
export function freshness(latest, now = Date.now()) {
  if (!latest) return null;
  const age = now - latest;
  if (age < DAY) return "today";
  if (age < 7 * DAY) return "this week";
  if (age < 31 * DAY) return "this month";
  return "a while ago";
}

/* ----------------------------------------------------------------- runner */

/** Which AI does the understanding. "off" until the user picks one. */
export function runnerInfo(store) {
  const runner = store.getSetting("kg_runner", "off");
  return { runner, claude: !!findCli("claude"), codex: !!findCli("codex") };
}

/**
 * One prompt in, text out. Claude and Codex run locked down like chat: no tools, no MCP,
 * no user settings, an empty folder, no saved session. Ollama stays on 127.0.0.1.
 */
export async function ask(runner, { system, prompt, sandbox, model, timeoutMs = 240_000 }) {
  if (runner === "ollama") {
    const r = await fetch("http://127.0.0.1:11434/api/generate", {
      method: "POST",
      body: JSON.stringify({ model: model || "llama3.2", system, prompt, stream: false, format: "json" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`ollama ${r.status}`);
    return (await r.json()).response || "";
  }
  const bin = findCli(runner);
  if (!bin) throw new Error(`${runner} is not installed`);
  fs.mkdirSync(sandbox, { recursive: true, mode: 0o700 });
  let args;
  if (runner === "claude") {
    args = ["-p", "--output-format", "json", "--model", model || "haiku", "--tools", "", "--disallowedTools", ...CLAUDE_BUILTINS, "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--system-prompt", system];
  } else {
    args = ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only"];
    for (const f of CODEX_DISABLED) args.push("--disable", f);
    args.push("-c", `developer_instructions=${JSON.stringify(system)}`, "-c", 'web_search="disabled"', "-c", 'approval_policy="never"');
    if (model) args.push("-m", model);
    args.push("-");
  }
  return new Promise((resolve, reject) => {
    // Pulling names out of short excerpts needs no extended thinking. Off, a call is about 5x faster.
    const env = { ...cleanEnv(process.env, bin), ...(runner === "claude" ? { MAX_THINKING_TOKENS: "0" } : {}) };
    const child = spawn(bin, args, { cwd: sandbox, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err = (err + c).slice(-2000)));
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (runner === "claude") {
        try {
          const o = JSON.parse(out);
          if (o.is_error) return reject(new Error(String(o.result || "claude failed").slice(0, 300)));
          return resolve(String(o.result || ""));
        } catch {
          return reject(new Error(`claude exit ${code}: ${err.slice(-300)}`));
        }
      }
      let text = "";
      for (const line of out.split("\n")) {
        try {
          const o = JSON.parse(line);
          if (o.type === "item.completed" && o.item?.type === "agent_message") text = o.item.text || text;
        } catch {}
      }
      if (!text) return reject(new Error(`codex exit ${code}: ${err.slice(-300)}`));
      resolve(text);
    });
  });
}

/** The first JSON object in a reply, tolerant of code fences and chatter around it. */
export function parseJson(text) {
  const s = String(text || "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ graph */

export function createGraph(store, { dataDir, log = () => {} } = {}) {
  store.db.exec(SCHEMA);
  const db = store.db;
  const prep = store.prep;
  const sandbox = path.join(dataDir || store.dir, "graph-sandbox");
  const selfName = selfNameOf(store);
  const selfKeys = new Set([normKey(selfName), normKey(selfName.split(/\s+/)[0] || ""), "me", "you", "user", "the user"].filter(Boolean));
  const selfLast = normKey(selfName).split(" ").length > 1 ? normKey(selfName).split(" ").at(-1) : null;
  let state = { running: false, phase: null, done: 0, total: 0, error: null };

  /* --- entities */
  const byKey = new Map();
  const getEnt = prep("SELECT id, type, name, aliases, facts FROM kg_entities WHERE key = ?");
  const insEnt = prep("INSERT INTO kg_entities(type, name, key, updated_at) VALUES(?, ?, ?, ?)");
  const firstNameHits = prep("SELECT id, name FROM kg_entities WHERE type = 'person' AND key LIKE ? LIMIT 3");

  /** Find or make an entity. A lone first name folds into the one full name it can only mean. */
  function entity(type, name) {
    if (!TYPES.has(type)) type = "topic";
    name = oneLine(name, 80);
    let k = normKey(name);
    if (!k || k.length < 2) return null;
    if (type === "person" && selfKeys.has(k)) return null;
    const key = `${type}:${k}`;
    if (byKey.has(key)) return byKey.get(key);
    let row = getEnt.get(key);
    if (!row && type === "person" && !k.includes(" ")) {
      const hits = firstNameHits.all(`person:${k} %`);
      if (hits.length === 1) {
        row = getEnt.get(`person:${normKey(hits[0].name)}`);
        if (row && !String(row.aliases || "").split("|").includes(name)) prep("UPDATE kg_entities SET aliases = ? WHERE id = ?").run([row.aliases, name].filter(Boolean).join("|"), row.id);
      }
    }
    if (!row) {
      const id = Number(insEnt.run(type, name, key, Date.now()).lastInsertRowid);
      row = { id, type, name };
    }
    byKey.set(key, row.id);
    return row.id;
  }
  const addMention = prep("INSERT OR IGNORE INTO kg_mentions(entity_id, item_id, source, ts, origin) VALUES(?, ?, ?, ?, ?)");
  const addArea = prep("INSERT OR IGNORE INTO kg_item_areas(item_id, area, source, ts, origin) VALUES(?, ?, ?, ?, ?)");
  const addRel = prep("INSERT OR IGNORE INTO kg_rels(src, dst, rel, item_id, source) VALUES(?, ?, ?, ?, ?)");
  const selfId = () => {
    const key = "self:me";
    let r = getEnt.get(key);
    if (!r) return Number(prep("INSERT INTO kg_entities(type, name, key, updated_at) VALUES('self', ?, ?, ?)").run(selfName || "You", key, Date.now()).lastInsertRowid);
    return r.id;
  };

  /* --- step 1: the free pass */
  function freePass(limit = 5000) {
    const rows = prep(`SELECT i.id, i.source, i.kind, i.title, i.body, i.ts, i.people, i.meta, i.updated_at FROM items i
      LEFT JOIN kg_items k ON k.item_id = i.id WHERE k.item_id IS NULL OR k.seen_upd < i.updated_at LIMIT ?`).all(limit);
    if (!rows.length) return 0;
    const me = selfId();
    store.tx(() => {
      for (const it of rows) {
        prep("DELETE FROM kg_mentions WHERE item_id = ? AND origin = 'd'").run(it.id);
        prep("DELETE FROM kg_item_areas WHERE item_id = ? AND origin IN ('d', 'k')").run(it.id);
        prep("INSERT INTO kg_items(item_id, seen_upd) VALUES(?, ?) ON CONFLICT(item_id) DO UPDATE SET seen_upd = excluded.seen_upd").run(it.id, it.updated_at);
        if (it.kind === "contact") continue; // a contact card alone says nothing about a life
        // Money and health stay out of the graph, so nothing the background AI reads can carry them.
        if (connector(it.source)?.private) continue;
        const meta = safeJson(it.meta);
        if (OTHER_MAIL.has(meta.category) || meta.bot) continue; // newsletters and apps talking
                const areas = new Set();
        // People the data names for sure.
        const people = [...new Set(String(it.people || "").split(",").map(cleanPerson).filter(Boolean))].slice(0, 8);
        for (const p of people) {
          const id = entity("person", p);
          if (!id) continue;
          addMention.run(id, it.id, it.source, it.ts, "d");
          const last = normKey(p).split(" ");
          if (selfLast && last.length > 1 && last.at(-1) === selfLast) {
            areas.add("family");
            addRel.run(me, id, "family", it.id, it.source);
          }
        }
        // Repos are projects.
        const repo = meta.repo && String(meta.repo).split("/").filter(Boolean).at(-1);
        if (repo && (it.source === "git" || CODING.has(it.source)) && !/^(users|home|desktop|documents|downloads|code|projects)$/i.test(repo) && repo !== String(meta.repo).split("/")[2]) {
          const id = entity("project", repo);
          if (id) addMention.run(id, it.id, it.source, it.ts, "d");
          areas.add("projects");
        } else if (it.source === "git" || CODING.has(it.source)) areas.add("projects");
        // Places from calendar events and photo days.
        const loc = typeof meta.location === "string" ? meta.location : null;
        if (loc && it.source === "calendar" && !/https?:|zoom|meet\.google|teams/i.test(loc) && !/°/.test(it.title)) {
          const place = loc.split(/\n|,/)[0].trim();
          const id = place.length > 2 && place.length < 60 ? entity("place", place) : null;
          if (id) addMention.run(id, it.id, it.source, it.ts, "d");
        }
        // Areas by source and words.
        const cal = String(meta.calendar || "");
        if (it.source === "calendar" && /°/.test(it.title)) continue; // weather calendars
        if (/work/i.test(cal)) areas.add("work");
        if (/volunteer|community/i.test(cal)) areas.add("friends");
        // A group chat is friends or community, unless it's the family group.
        const kin = people.filter((p) => selfLast && normKey(p).split(" ").at(-1) === selfLast).length;
        if (meta.group && (it.source === "whatsapp" || it.source === "imessage" || (it.source === "slack" && meta.chat === "group")) && kin < Math.max(1, people.length - 1)) areas.add("friends");
        if (it.source === "photos" && meta.places) areas.add("places");
        if (["books", "podcasts"].includes(it.source)) areas.add("learning");
        for (const a of areas) addArea.run(it.id, a, it.source, it.ts, "d");
        // Word hints are a guess, so they only look at the start, and the AI pass replaces them.
        if (!["safari", "chrome", "arc", "screentime", "recentfiles", "files"].includes(it.source)) {
          const head = `${it.title}\n${String(it.body).slice(0, 300)}`;
          for (const [a, re] of Object.entries(KEYWORDS)) if (!areas.has(a) && re.test(head)) addArea.run(it.id, a, it.source, it.ts, SURE_WORDS.has(a) ? "d" : "k");
        }
      }
    });
    return rows.length;
  }

  /* --- step 2: the AI pass */
  const SYSTEM_ITEMS = [
    "You read short excerpts from one person's own messages, notes, calendar, mail and recorded conversations, on their own computer, to build their private memory index.",
    `The person is ${selfName || "the user"}. Call them USER. Never list USER as an entity.`,
    "For each excerpt, return the life areas it touches and the named entities in it. Only real names: people, projects or products, places, organizations, and specific topics. No generic words, no dates, no phone numbers, no app names unless the person works on that app.",
    "Tag an area only when the excerpt is plainly about it. Most excerpts touch one area, some none.",
    "Add a relation only when the text says it, for example [\"Rohan Shah\",\"family\",\"USER\"] or [\"Maya\",\"works_with\",\"USER\"].",
    `Areas: ${AREAS.map((a) => `${a.id} (${a.hint})`).join("; ")}.`,
    `Relations: ${[...RELS].join(", ")}. Entity types: person, project, place, org, topic.`,
    'Reply with JSON only: {"items":[{"i":1,"a":["work"],"e":[["person","Full Name"],["project","Name"]],"r":[["A","rel","B"]]}]}. Skip excerpts with nothing in them.',
  ].join("\n");

  /** The people already known, so "Dad" or "Mom" lands on the right full name. Cached per run. */
  let known = null;
  function knownPeople() {
    if (known !== null) return known;
    const rows = prep("SELECT name, facts FROM kg_entities WHERE type = 'person' AND mentions >= 5 ORDER BY mentions DESC LIMIT 30").all();
    known = rows.length
      ? `\nPeople already known (use these exact names when an excerpt means them, e.g. "Dad" when one of them is the dad): ${rows.map((r) => `${r.name}${safeJson(r.facts).role ? ` (${safeJson(r.facts).role})` : ""}`).join(", ")}.`
      : "";
    return known;
  }

  function aiBatch(limit) {
    const srcs = [...AI_SOURCES].filter((s) => store.source(s).enabled === 1);
    if (!srcs.length) return [];
    return prep(`SELECT i.id, i.source, i.title, i.body, i.ts, i.people, i.updated_at FROM items i JOIN kg_items k ON k.item_id = i.id
      WHERE (k.llm_upd IS NULL OR k.llm_upd < i.updated_at) AND i.kind != 'contact' AND i.ts < ?
        AND i.source IN (${srcs.map(() => "?").join(",")}) AND LENGTH(i.title) + LENGTH(i.body) > 30
        AND COALESCE(json_extract(i.meta, '$.category'), '') NOT IN ('newsletter', 'notification') AND COALESCE(json_extract(i.meta, '$.bot'), 0) = 0
      ORDER BY i.ts DESC LIMIT ?`).all(Date.now() + 30 * DAY, ...srcs, limit);
  }

  function packs(rows, maxItems = 40, maxChars = 16000) {
    const out = [];
    let cur = [];
    let chars = 0;
    for (const r of rows) {
      const line = `${oneLine(r.title, 120)}${r.people ? ` · with ${oneLine(r.people, 120)}` : ""} · ${oneLine(r.body, 400)}`;
      if (cur.length && (cur.length >= maxItems || chars + line.length > maxChars)) {
        out.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push({ r, line });
      chars += line.length;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  async function understand(runner, pack) {
    const prompt = pack.map((p, i) => `[${i + 1}] ${connector(p.r.source)?.name || p.r.source} · ${trackOf(store).dayLabel(p.r.ts)} · ${p.line}`).join("\n");
    const ck = `kg:items:${hash(runner + prompt)}`;
    let out = store.cacheGet(ck);
    if (!out) {
      const text = await ask(runner, { system: SYSTEM_ITEMS + knownPeople(), prompt, sandbox });
      out = parseJson(text);
      if (!out?.items) throw new Error("the AI reply was not JSON");
      store.cacheSet(ck, out);
    }
    const me = selfId();
    store.tx(() => {
      for (const p of pack) {
        prep("DELETE FROM kg_mentions WHERE item_id = ? AND origin = 'l'").run(p.r.id);
        prep("DELETE FROM kg_item_areas WHERE item_id = ? AND origin IN ('l', 'k')").run(p.r.id);
        prep("DELETE FROM kg_rels WHERE item_id = ?").run(p.r.id);
        prep("UPDATE kg_items SET llm_upd = ? WHERE item_id = ?").run(p.r.updated_at, p.r.id);
      }
      for (const x of out.items || []) {
        const p = pack[Number(x.i) - 1];
        if (!p) continue;
        const { id: itemId, source, ts } = p.r;
        for (const a of Array.isArray(x.a) ? x.a : []) if (AREA_IDS.has(a)) addArea.run(itemId, a, source, ts, "l");
        const names = new Map();
        for (const e of Array.isArray(x.e) ? x.e : []) {
          if (!Array.isArray(e) || e.length < 2) continue;
          const id = entity(String(e[0]).toLowerCase(), e[1]);
          if (!id) continue;
          names.set(normKey(e[1]), id);
          addMention.run(id, itemId, source, ts, "l");
        }
        for (const rel of Array.isArray(x.r) ? x.r : []) {
          if (!Array.isArray(rel) || rel.length < 3) continue;
          const end = (n) => (/^user$/i.test(String(n)) || selfKeys.has(normKey(n)) ? me : names.get(normKey(n)) ?? entity("person", n));
          const a = end(rel[0]);
          const b = end(rel[2]);
          const kind = RELS.has(rel[1]) ? rel[1] : "related";
          // Links to the user always start at the user: (USER, family, Rohan).
          if (a && b && a !== b) addRel.run(b === me ? me : a, b === me ? a : b, kind, itemId, source);
        }
      }
    });
  }

  /* --- step 3: merge into derived tables */
  /** "Rohan" and "Rohan Shah" are one person when he is the only Rohan with a full name. */
  function foldFirstNames() {
    const singles = prep("SELECT id, name, key, aliases FROM kg_entities WHERE type = 'person' AND key NOT LIKE 'person:% %'").all();
    for (const e of singles) {
      const first = e.key.slice("person:".length);
      const full = prep("SELECT id, aliases FROM kg_entities WHERE type = 'person' AND key LIKE ? LIMIT 2").all(`person:${first} %`);
      if (full.length !== 1) continue;
      const to = full[0];
      prep("UPDATE OR IGNORE kg_mentions SET entity_id = ? WHERE entity_id = ?").run(to.id, e.id);
      prep("UPDATE OR IGNORE kg_rels SET src = ? WHERE src = ?").run(to.id, e.id);
      prep("UPDATE OR IGNORE kg_rels SET dst = ? WHERE dst = ?").run(to.id, e.id);
      prep("DELETE FROM kg_mentions WHERE entity_id = ?").run(e.id);
      prep("DELETE FROM kg_rels WHERE src = ? OR dst = ?").run(e.id, e.id);
      const aliases = [...new Set([...String(to.aliases || "").split("|").filter(Boolean), e.name])].join("|");
      prep("UPDATE kg_entities SET aliases = ? WHERE id = ?").run(aliases, to.id);
      prep("DELETE FROM kg_entities WHERE id = ?").run(e.id);
    }
  }

  function rebuild() {
    byKey.clear();
    store.tx(foldFirstNames);
    store.tx(() => {
      db.exec(`
        UPDATE kg_entities SET mentions = COALESCE((SELECT COUNT(DISTINCT item_id) FROM kg_mentions m WHERE m.entity_id = kg_entities.id), 0),
          first_ts = (SELECT MIN(ts) FROM kg_mentions m WHERE m.entity_id = kg_entities.id),
          last_ts = (SELECT MAX(ts) FROM kg_mentions m WHERE m.entity_id = kg_entities.id);
        DELETE FROM kg_entities WHERE mentions = 0 AND type != 'self' AND id NOT IN (SELECT src FROM kg_rels UNION SELECT dst FROM kg_rels);
        DELETE FROM kg_edges;
        INSERT INTO kg_edges(src, dst, rel, weight, last_ts)
          SELECT a.entity_id, b.entity_id, 'with', COUNT(*), MAX(a.ts) FROM kg_mentions a JOIN kg_mentions b ON a.item_id = b.item_id AND a.entity_id < b.entity_id
          GROUP BY a.entity_id, b.entity_id HAVING COUNT(*) >= 2;
        INSERT INTO kg_edges(src, dst, rel, weight, last_ts)
          SELECT r.src, r.dst, r.rel, COUNT(*), MAX(i.ts) FROM kg_rels r JOIN items i ON i.id = r.item_id GROUP BY r.src, r.dst, r.rel
          ON CONFLICT(src, dst, rel) DO UPDATE SET weight = weight + excluded.weight;
      `);
      // Each entity's areas: the ones at least a fifth of its items are tagged with.
      const rows = prep(`SELECT m.entity_id e, a.area, COUNT(*) n FROM kg_mentions m JOIN kg_item_areas a ON a.item_id = m.item_id GROUP BY m.entity_id, a.area`).all();
      const by = new Map();
      for (const r of rows) (by.get(r.e) || by.set(r.e, []).get(r.e)).push(r);
      const mentions = new Map(prep("SELECT id, mentions FROM kg_entities").all().map((r) => [r.id, r.mentions]));
      const set = prep("UPDATE kg_entities SET areas = ? WHERE id = ?");
      for (const [e, list] of by) {
        const total = mentions.get(e) || 1;
        set.run(JSON.stringify(list.filter((r) => r.n / total >= 0.2).sort((a, b) => b.n - a.n).slice(0, 3).map((r) => r.area)), e);
      }
      // Roles the user's own items state ("Rohan is my dad"), kept as a fact on the entity.
      const me = selfId();
      for (const r of prep("SELECT dst, rel, COUNT(*) n FROM kg_rels WHERE src = ? AND rel IN ('family','partner','friend','works_with') GROUP BY dst, rel ORDER BY n DESC").all(me)) {
        const e = prep("SELECT facts FROM kg_entities WHERE id = ?").get(r.dst);
        if (!e) continue;
        const f = safeJson(e.facts);
        if (!f.role || (f.roleN || 0) < r.n) prep("UPDATE kg_entities SET facts = ? WHERE id = ?").run(JSON.stringify({ ...f, role: r.rel, roleN: r.n }), r.dst);
      }
      // Everything with the partner or a family member belongs to that area, once a role is known.
      db.exec(`DELETE FROM kg_item_areas WHERE origin = 'r';
        INSERT OR IGNORE INTO kg_item_areas(item_id, area, source, ts, origin)
          SELECT m.item_id, CASE json_extract(e.facts, '$.role') WHEN 'partner' THEN 'partner' WHEN 'friend' THEN 'friends' ELSE 'family' END, m.source, m.ts, 'r'
          FROM kg_mentions m JOIN kg_entities e ON e.id = m.entity_id WHERE json_extract(e.facts, '$.role') IN ('partner', 'family', 'friend');`);
    });
  }

  /* --- step 4: area summaries */
  function areaStats(visible, now = Date.now()) {
    const vis = [...visible];
    if (!vis.length) return Object.fromEntries(AREAS.map((a) => [a.id, { evidence: 0, sources: [], entities: 0, latest: null }]));
    const inVis = `(${vis.map(() => "?").join(",")})`;
    const since = now - 365 * DAY;
    // Per area and source: items placed for sure (by the data, a known role or the AI) and word-hint guesses.
    const rows = prep(`SELECT area, source, SUM(k = 0) sure, SUM(k = 1) guess, MAX(ts) latest FROM (SELECT area, source, item_id, MAX(ts) ts, MIN(origin = 'k') k
      FROM kg_item_areas WHERE ts >= ? AND ts < ? AND source IN ${inVis} GROUP BY area, source, item_id) GROUP BY area, source`).all(since, now + DAY, ...vis);
    const out = Object.fromEntries(AREAS.map((a) => [a.id, { evidence: 0, sources: [], entities: 0, latest: null }]));
    for (const r of rows) {
      const o = out[r.area];
      if (!o) continue;
      o.sure = (o.sure || 0) + r.sure;
      o.guess = (o.guess || 0) + r.guess;
      o.sources.push({ id: r.source, n: r.sure + r.guess / 4 });
      o.latest = Math.max(o.latest || 0, r.latest);
    }
    for (const o of Object.values(out)) {
      o.evidence = Math.round((o.sure || 0) + (o.guess || 0) / 4);
      // A source counts toward an area when it brings a real share, not one stray hit.
      o.sources = o.sources.filter((s) => s.n >= 3).sort((a, b) => b.n - a.n).map((s) => s.id);
    }
    for (const a of AREAS) out[a.id].entities = topEntities(a.id, visible, 40).length;
    return out;
  }

  /** Entities in an area, backed by sources that are on, strongest first. */
  function topEntities(area, visible, n = 12) {
    const vis = [...visible];
    if (!vis.length) return [];
    return prep(`SELECT e.id, e.type, e.name, e.summary, e.facts, COUNT(DISTINCT m.item_id) n, MAX(m.ts) last FROM kg_entities e
      JOIN kg_mentions m ON m.entity_id = e.id JOIN kg_item_areas a ON a.item_id = m.item_id AND a.area = ?
      WHERE m.source IN (${vis.map(() => "?").join(",")}) AND e.type != 'self' AND m.ts >= ?
      GROUP BY e.id HAVING n >= 2 ORDER BY n DESC LIMIT ?`).all(area, ...vis, Date.now() - 365 * DAY, n);
  }

  const SYSTEM_AREA = [
    "You write the short read on one area of a person's life for their private memory app. It shows what any AI connected to their memory now understands about them.",
    "Write in second person (You...). Two or three short plain sentences, under 45 words. Name the real people, projects and places. Say what is going on lately and what has been true for a while, not a list of facts.",
    "Stay inside this one area. Leave out big events that belong to another part of life (a relationship milestone, a family illness, a trip) unless the evidence shows they changed this area. Mention people only for what they do in this area.",
    "State only what the evidence says. Never guess how people are related or where someone works.",
    "No numbers of items, no app names, no em dashes, no filler words. If the evidence is thin, say what is known and stop.",
    'Reply with JSON only: {"summary":"...","gap":"one short line on what is missing, or empty"}',
  ].join("\n");

  async function summarizeAreas(runner, visible, { force = false } = {}) {
    const stats = areaStats(visible);
    const jobs = [];
    for (const a of AREAS) {
      const s = stats[a.id];
      if (!s.evidence) continue;
      const ents = topEntities(a.id, visible, 14);
      const basis = hash(JSON.stringify([ents.slice(0, 8).map((e) => e.id), Math.round(Math.log(s.evidence) * 10), s.sources.slice(0, 4)]));
      const prev = prep("SELECT * FROM kg_areas WHERE id = ?").get(a.id);
      const fresh = prev?.updated_at && Date.now() - prev.updated_at < DAY;
      const hiddenSource = prev && safeJsonArr(prev.sources).some((x) => !visible.has(x));
      if (!force && prev?.summary && prev.basis === basis && fresh && !hiddenSource) continue;
      jobs.push({ a, s, ents, basis });
    }
    state.phase = "summaries";
    state.total = jobs.length;
    state.done = 0;
    await pool(jobs, 2, async ({ a, s, ents, basis }) => {
      const vis = [...visible];
      // Newest 25, then 20 spread over the past year, so one loud week can't speak for the whole area.
      // Items the AI tagged come first; word-hint guesses only fill in.
      const q = (from, to, n) =>
        prep(`SELECT i.id, i.source, i.title, i.body, i.ts, i.people, MIN(CASE x.origin WHEN 'k' THEN 1 ELSE 0 END) guess FROM kg_item_areas x JOIN items i ON i.id = x.item_id
          WHERE x.area = ? AND x.source IN (${vis.map(() => "?").join(",")}) AND x.ts >= ? AND x.ts < ? GROUP BY i.id ${(s.sure || 0) >= 25 ? "HAVING guess = 0" : ""} ORDER BY guess, x.ts DESC LIMIT ?`).all(a.id, ...vis, from, to, n);
      const now = Date.now();
      const seen = new Set();
      const lines = [];
      for (const r of [...q(now - 30 * DAY, now + DAY, 25), ...[1, 2, 3, 4, 6, 9, 12].flatMap((m, i, arr) => q(now - (arr[i + 1] || 13) * 30 * DAY, now - m * 30 * DAY, 3))]) {
        if (!seen.has(r.id)) seen.add(r.id), lines.push(r);
      }
      const prompt = [
        `Area: ${a.name} (${a.hint}).`,
        `Person: ${selfName || "the user"}.`,
        "Key people and things:",
        ...ents.map((e) => `- ${e.name} (${e.type}${safeJson(e.facts).role ? `, ${safeJson(e.facts).role}` : ""})${e.summary ? `: ${e.summary}` : ""}`),
        "Evidence, newest first:",
        ...lines.map((l) => `- ${trackOf(store).dayLabel(l.ts)} · ${oneLine(l.title, 90)}${l.people ? ` · with ${oneLine(l.people, 60)}` : ""} · ${oneLine(l.body, 160)}`),
      ].join("\n");
      try {
        const out = parseJson(await ask(runner, { system: SYSTEM_AREA, prompt, sandbox }));
        if (out?.summary) {
          const summary = stripDashes(oneLine(out.summary, 420));
          const gap = stripDashes(oneLine(out.gap || "", 160));
          prep(`INSERT INTO kg_areas(id, summary, sources, basis, runner, updated_at) VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET summary = excluded.summary, sources = excluded.sources, basis = excluded.basis, runner = excluded.runner, updated_at = excluded.updated_at`).run(
            a.id,
            JSON.stringify({ text: summary, gap }),
            JSON.stringify(s.sources),
            basis,
            runner,
            Date.now(),
          );
          emit("graph", { area: a.id });
        }
      } catch (e) {
        log(`[graph] ${a.id} summary failed: ${e.message}`);
      }
      state.done++;
    });
  }

  const SYSTEM_ENT = [
    "You write one-line notes on people and projects in a person's private memory app, from excerpts of their own data.",
    "Each note: under 18 words, plain, says who or what it is to the person (e.g. 'Your sister. Training for a marathon in Denver.'). No em dashes. Do not guess beyond the excerpts.",
    'Reply with JSON only: {"notes":[{"id":12,"note":"..."}]}',
  ].join("\n");

  async function summarizeEntities(runner, n = 30) {
    const ents = prep(`SELECT id, type, name, facts FROM kg_entities WHERE type IN ('person','project','org','place') AND mentions >= 5
      AND (summary IS NULL OR updated_at < ?) ORDER BY mentions DESC LIMIT ?`).all(Date.now() - 7 * DAY, n);
    if (!ents.length) return;
    const groups = [];
    for (let i = 0; i < ents.length; i += 15) groups.push(ents.slice(i, i + 15));
    await pool(groups, 2, async (g) => {
      const prompt = g
        .map((e) => {
          const ev = prep("SELECT i.title, i.body, i.ts FROM kg_mentions m JOIN items i ON i.id = m.item_id WHERE m.entity_id = ? ORDER BY m.ts DESC LIMIT 6").all(e.id);
          return [`#${e.id} ${e.name} (${e.type}${safeJson(e.facts).role ? `, ${safeJson(e.facts).role}` : ""})`, ...ev.map((x) => `  - ${trackOf(store).dayLabel(x.ts)} · ${oneLine(x.title, 80)} · ${oneLine(x.body, 140)}`)].join("\n");
        })
        .join("\n");
      try {
        const out = parseJson(await ask(runner, { system: SYSTEM_ENT, prompt, sandbox }));
        for (const x of out?.notes || []) {
          if (g.some((e) => e.id === Number(x.id)) && x.note) prep("UPDATE kg_entities SET summary = ?, updated_at = ? WHERE id = ?").run(stripDashes(oneLine(x.note, 200)), Date.now(), Number(x.id));
        }
      } catch (e) {
        log(`[graph] entity notes failed: ${e.message}`);
      }
    });
  }

  /* --- the run */
  const visibleNow = () => new Set(prep("SELECT id FROM sources WHERE enabled = 1").all().map((r) => r.id));

  /** One indexing run. budget = max AI calls for the item pass. Safe to call often: one at a time. */
  async function run({ budget = 20, force = false, concurrency = 2 } = {}) {
    if (state.running) return status();
    const lock = store.getSetting("kg_lock", null);
    if (lock && lock.pid !== process.pid && Date.now() - lock.at < 30 * 60_000 && alive(lock.pid)) return status();
    store.setSetting("kg_lock", { pid: process.pid, at: Date.now() });
    state = { running: true, phase: "reading", done: 0, total: 0, error: null, startedAt: Date.now() };
    known = null;
    emit("graph", {});
    try {
      let n;
      while ((n = freePass()) > 0) state.done += n;
      rebuild();
      const runner = store.getSetting("kg_runner", "off");
      if (runner !== "off") {
        const rows = aiBatch(budget * 40);
        const ps = packs(rows).slice(0, budget);
        state.phase = "understanding";
        state.total = ps.length;
        state.done = 0;
        await pool(ps, concurrency, async (p) => {
          try {
            await understand(runner, p);
          } catch (e) {
            log(`[graph] batch failed: ${e.message}`);
            state.error = e.message;
          }
          state.done++;
          if (state.done % 5 === 0) emit("graph", {});
        });
        rebuild();
        state.phase = "people";
        await summarizeEntities(runner);
        await summarizeAreas(runner, visibleNow(), { force });
      }
      store.setSetting("kg_last_run", Date.now());
    } catch (e) {
      state.error = e.message;
      log(`[graph] run failed: ${e.stack || e.message}`);
    } finally {
      state.running = false;
      state.phase = null;
      store.setSetting("kg_lock", null);
      emit("graph", {});
    }
    return status();
  }

  function status() {
    const items = prep("SELECT COUNT(*) n FROM items").get().n;
    const read = prep("SELECT COUNT(*) n, SUM(llm_upd IS NOT NULL) l FROM kg_items").get();
    const srcs = [...AI_SOURCES];
    const aiTotal = prep(`SELECT COUNT(*) n FROM items WHERE kind != 'contact' AND source IN (${srcs.map(() => "?").join(",")}) AND LENGTH(title) + LENGTH(body) > 30`).get(...srcs).n;
    return {
      ...runnerInfo(store),
      running: state.running,
      phase: state.phase,
      progress: state.total ? state.done / state.total : null,
      error: state.error,
      lastRun: store.getSetting("kg_last_run", null),
      items,
      read: read.n,
      understood: read.l || 0,
      understandable: aiTotal,
      entities: prep("SELECT COUNT(*) n FROM kg_entities WHERE type != 'self'").get().n,
    };
  }

  /** The overview's cards: one per life area, gated by the source switches. */
  function areas(visible = visibleNow(), { strict = false } = {}) {
    const stats = areaStats(visible);
    // A written read can carry anything the graph knows, so an AI with only some sources gets none
    // of them unless its sources cover everything the graph was built from.
    const whole = !strict || seesAll(prep("SELECT DISTINCT source FROM kg_mentions UNION SELECT DISTINCT source FROM kg_item_areas").all(), visible);
    const now = Date.now();
    return AREAS.map((a) => {
      const s = stats[a.id];
      const row = prep("SELECT * FROM kg_areas WHERE id = ?").get(a.id);
      const used = safeJsonArr(row?.sources);
      const ok = whole && row?.summary && !used.some((x) => !visible.has(x));
      const sum = ok ? safeJson(row.summary) : {};
      const ents = topEntities(a.id, visible, 5);
      return {
        id: a.id,
        name: a.name,
        depth: rateDepth({ sure: s.sure || 0, guess: s.guess || 0, sources: s.sources.length, entities: s.entities, latest: s.latest }, now),
        fresh: freshness(s.latest, now),
        latest: s.latest,
        summary: sum.text || null,
        gap: sum.gap || null,
        sources: s.sources.slice(0, 6),
        fill: a.fill.filter((id) => !s.sources.includes(id)),
        entities: ents.map((e) => ({ id: e.id, name: e.name, type: e.type })),
        updatedAt: ok ? row.updated_at : null,
      };
    });
  }

  /* --- reads for the MCP, through the source gate */
  const seesAll = (rows, visible) => rows.every((r) => visible.has(r.source));

  /**
   * strict is for an AI that was given only some of the sources that are on. Notes, roles, nicknames
   * and areas are written from everything, so it gets them only when it may read every source that
   * mentions this entity.
   */
  function visibleEntity(id, visible, { strict = false } = {}) {
    const vis = [...visible];
    if (!vis.length) return null;
    const e = prep("SELECT * FROM kg_entities WHERE id = ? AND type != 'self'").get(Number(id));
    if (!e) return null;
    const n = prep(`SELECT COUNT(DISTINCT item_id) n, MAX(ts) last, GROUP_CONCAT(DISTINCT source) srcs FROM kg_mentions WHERE entity_id = ? AND source IN (${vis.map(() => "?").join(",")})`).get(e.id, ...vis);
    if (!n.n) return null;
    if (strict && !seesAll(prep("SELECT DISTINCT source FROM kg_mentions WHERE entity_id = ?").all(e.id), visible)) Object.assign(e, { partial: true, summary: null, facts: "{}", areas: "[]", aliases: "", first_ts: null });
    return { ...e, seen: n.n, last: n.last, sources: String(n.srcs || "").split(",").filter(Boolean) };
  }

  function neighborsOf(id, visible, { rel, type, limit = 12, strict = false } = {}) {
    const vis = [...visible];
    const me = selfId();
    const rows = prep(`SELECT CASE WHEN src = ? THEN dst ELSE src END other, rel, weight, last_ts FROM kg_edges WHERE (src = ? OR dst = ?) ${rel ? "AND rel = ?" : ""} ORDER BY weight DESC LIMIT 200`).all(
      Number(id),
      Number(id),
      Number(id),
      ...(rel ? [rel] : []),
    );
    const out = [];
    const partial = strict && visibleEntity(id, visible, { strict })?.partial;
    for (const r of rows) {
      if (r.other === me) {
        if (r.rel !== "with" && !partial) out.push({ id: me, name: "the user", type: "self", rel: r.rel, weight: r.weight, evidence: [] });
        continue;
      }
      const e = visibleEntity(r.other, visible, { strict });
      if (!e || (type && e.type !== type)) continue;
      const hidden = partial || e.partial;
      if (hidden && rel && rel !== "with") continue;
      const evidence = prep(`SELECT a.item_id id FROM kg_mentions a JOIN kg_mentions b ON a.item_id = b.item_id AND b.entity_id = ?
        WHERE a.entity_id = ? AND a.source IN (${vis.map(() => "?").join(",")}) ORDER BY a.ts DESC LIMIT 4`).all(Number(id), r.other, ...vis).map((x) => x.id);
      if (hidden && (!evidence.length || out.some((o) => o.id === e.id))) continue; // the link itself comes from a source it can't read
      out.push({ id: e.id, name: e.name, type: e.type, role: safeJson(e.facts).role, rel: hidden ? "with" : r.rel, weight: hidden ? evidence.length : r.weight, last: r.last_ts, evidence });
      if (out.length >= limit) break;
    }
    return out;
  }

  function find(query, visible, { type, limit = 8, strict = false } = {}) {
    const words = normKey(query).split(" ").filter(Boolean);
    if (!words.length) return [];
    const match = words.map((w) => `"${w}"*`).join(" AND ");
    let rows = [];
    try {
      rows = prep(`SELECT e.id FROM kg_entities_fts f JOIN kg_entities e ON e.id = f.rowid WHERE kg_entities_fts MATCH ? AND e.type != 'self' ${type ? "AND e.type = ?" : ""}
        ORDER BY e.mentions DESC LIMIT 60`).all(match, ...(type ? [type] : []));
    } catch {}
    const out = [];
    for (const r of rows) {
      const e = visibleEntity(r.id, visible, { strict });
      // The index also covers notes and nicknames. Matching on one of those would give it away.
      if (e?.partial && !words.every((w) => normKey(e.name).split(" ").some((x) => x.startsWith(w)))) continue;
      if (e) out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** What has been on the user's mind over 8 weeks, for the overview. Only sources that are on. */
  function topics(visible = visibleNow(), { now = Date.now(), n = 24 } = {}) {
    const vis = [...visible];
    if (!vis.length) return [];
    const from = now - 56 * DAY;
    const inVis = vis.map(() => "?").join(",");
    const rows = prep(`SELECT e.name, e.type, m.item_id item, m.source, m.ts FROM kg_entities e JOIN kg_mentions m ON m.entity_id = e.id
      WHERE e.type != 'self' AND e.type != 'place' AND m.ts > ? AND m.ts <= ? AND m.source IN (${inVis})`).all(from, now, ...vis);
    // Every AI-made commit names its project too. What counts is how much of it was the user.
    const rel = relevance(store, { now });
    const items = new Map();
    for (const r of prep(`SELECT * FROM items WHERE id IN (SELECT item_id FROM kg_mentions WHERE ts > ? AND ts <= ?)`).iterate(from, now)) items.set(r.id, { key: `${r.source} ${r.ext_id}`, w: rel.weight(r) });
    return rankTopics(rows.map((r) => ({ ...r, item: items.get(r.item)?.key ?? r.item, w: items.get(r.item)?.w ?? 0 })), { now, n });
  }

  return { run, status, topics, areas, areaStats, topEntities, find, neighborsOf, visibleEntity, selfId, get selfName() { return selfName; } };
}

/* ------------------------------------------------------------- utilities */

async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) await fn(list[i++]);
    }),
  );
}
function safeJson(s) {
  try {
    const v = typeof s === "string" ? JSON.parse(s || "{}") : s || {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function safeJsonArr(s) {
  try {
    const v = JSON.parse(s || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
const stripDashes = (s) => String(s).replace(/\s*[—–]\s*/g, ", ");
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
