// App screenshots with made-up sample data, for docs and design work. The built UI
// (app/dist) runs in Chromium and every /api call is answered from the fixtures below, so no
// real data can ever end up in a shot. Usage: node scripts/sample-shots.mjs [outDir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONNECTORS } from "../server/src/registry.mjs";
import { typeOf } from "../server/src/types.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] || path.join(root, "shots/app"));
const PORT = 4792;
const base = `http://localhost:${PORT}/`;
// The made-up person lives in California, and it's always the afternoon there.
const ZONE = "America/Los_Angeles";
process.env.TZ = ZONE;
const now = new Date().setHours(15, 40, 0, 0);
const H = 3600e3;

const COUNTS = { imessage: 2140, whatsapp: 860, contacts: 412, calendar: 3120, notes: 1480, reminders: 640, mail: 5210, claudecode: 184, codex: 96, cursor: 41, files: 730, safari: 380, chrome: 920, photos: 610, voicememos: 38, git: 290, screentime: 120, location: 9, spark: 1860, slack: 940, health: 214, lunchmoney: 1320 };
// Sources switched off, so the blocked rows below match what Sources shows.
const OFF = new Set(["whatsapp", "photos", "voicememos"]);
const MISSING = new Set(["aider", "opencode", "cline", "windsurf", "arc", "gemini", "obsidian"]);
const AIS = [
  { id: "ai_code", name: "Claude Code", client: "claudecode", info: "claude-code" },
  { id: "ai_desk", name: "Claude Desktop", client: "claudedesktop", info: "claude-ai" },
  { id: "ai_cursor", name: "Cursor", client: "cursor", info: "cursor" },
];

const sources = CONNECTORS.filter((c) => c.id !== "bee").map((c) => {
  const n = COUNTS[c.id] || 0;
  const missing = MISSING.has(c.id);
  return {
    id: c.id, name: c.name, catalog: c.catalog, kind: c.kind, type: typeOf(c.id, c.kind), unit: c.unit, sensitive: !!c.sensitive, permission: c.permission || null, setup: c.setup || null,
    reads: c.reads || [], never: c.never || [], enabled: !missing && !OFF.has(c.id) && c.id !== "chatgpt", state: missing ? "not_found" : n || c.id === "chatgpt" ? (c.id === "chatgpt" ? "needs_setup" : "available") : "available",
    detail: missing ? "Not installed on this Mac" : c.id === "chatgpt" ? "Pick your ChatGPT export" : null, syncing: false, lastSyncAt: now - 4 * 60e3, lastSyncMs: 820, lastAdded: 3, lastError: null,
    count: n, bytes: n * 2100, indexedBytes: n * 900, latest: n ? now - 2 * H : null, earliest: n ? now - 400 * 24 * H : null, config: {},
  };
});
// Sources a person connects by hand, already connected.
const CONFIG = {
  files: { folders: ["/Users/sam/Documents/Projects", "/Users/sam/Desktop/House", "/Volumes/Archive/Scans"] },
  health: { folders: ["/Users/sam/Library/Mobile Documents/Health Export"] },
  lunchmoney: { account: { name: "Sam's budget" } },
  slack: { workspaces: [{ team: "T1", name: "Acme", domain: "acme.slack.com" }, { team: "T2", name: "Book club", domain: "bookclub.slack.com" }] },
};
for (const s of sources) {
  const c = CONNECTORS.find((x) => x.id === s.id);
  Object.assign(s, { private: !!c.private, token: c.token || null, config: CONFIG[s.id] || {} });
}
const total = sources.reduce((a, s) => a + s.count, 0);
const ais = AIS.map((a, i) => ({ id: a.id, name: a.name, client: a.client, createdAt: now - 30 * 24 * H, lastCallAt: now - (i + 1) * 9 * 60e3, clientInfo: { name: a.info } }));
const devices = [
  { id: "dev_mbp", name: "MacBook Pro", icon: "macbook", model: "MacBook Pro", self: true, lastSeen: now, paired: true },
  { id: "dev_mini", name: "Mac mini", icon: "macmini", model: "Mac mini", self: false, lastSeen: now - 60e3, paired: true },
];
const state = {
  machine: "MacBook Pro", device: devices[0], devices, fullDiskAccess: true, port: 47615, sources, ais, clients: { chatgpt: { name: "ChatGPT", live: false } },
  totals: { items: total, bytes: total * 900, dbBytes: 612e6 }, sync: { running: null, queued: [] },
  remote: null,
  settings: { syncIntervalMin: 15, dataDir: "/Users/sam/Library/Application Support/One Context" },
};
const READS = [
  ["ai_code", "search", "pricing page copy", "notes", "full", "4 notes"],
  ["ai_code", "sessions", "acme/web", "claudecode", "full", "6 sessions"],
  ["ai_desk", "timeline", "tomorrow", "calendar", "full", "5 events"],
  ["ai_desk", "search", "flight to Denver", "mail", "full", "3 emails"],
  ["ai_cursor", "search", "auth refactor", "git", "full", "12 commits"],
  ["ai_desk", "search", "dinner Friday", "imessage", "full", "2 chats"],
  ["ai_code", "search", "dinner Friday", "whatsapp", "off", "Blocked · source is off", 1],
  ["ai_code", "recent", null, "reminders", "full", "8 reminders"],
  ["ai_cursor", "search", "standup recording", "voicememos", "off", "Blocked · source is off", 1],
  ["ai_desk", "people", "Priya", "contacts", "full", "1 contact"],
  ["ai_code", "search", "invoice template", "files", "full", "3 documents"],
  ["ai_desk", "search", "photos from the lake trip", "photos", "off", "Blocked · source is off", 1],
  ["ai_code", "session", "fix flaky upload test", "codex", "full", "1 session"],
  ["ai_desk", "timeline", "last week", "calendar", "full", "31 events"],
];
const activity = READS.map(([ai_id, tool, query, source, level, result, blocked = 0], i) => ({ id: 100 - i, ts: now - (i * 47 + 6) * 60e3, ai_id, tool, query, source, level, result, count: blocked ? 0 : 1, blocked }));
const devInfo = {
  self: { id: "dev_mbp", name: "MacBook Pro", icon: "macbook", model: "MacBook Pro" }, listening: { ip: "100.101.12.7", port: 47616 }, tailscale: true,
  selfCounts: Object.fromEntries(sources.filter((s) => s.count).map((s) => [s.id, Math.round(s.count * 0.6)])),
  peers: [{ id: "dev_mini", name: "Mac mini", icon: "macmini", model: "Mac mini", url: "", pairedAt: now - 20 * 24 * H, lastSeen: now - 60e3, lastPullAt: now - 60e3, lastError: null, online: true, pulled: 0, counts: Object.fromEntries(sources.filter((s) => s.count).map((s) => [s.id, Math.round(s.count * 0.4)])) }],
  discovered: [],
};
const DAY = 864e5;
const seed = (i) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
const graph = {
  status: { runner: "claude", claude: true, codex: true, running: false },
  // How much each came up, and when: 0 is 8 weeks ago, 7 is now.
  topics: Object.entries({ "Pricing page": [46, 5.6], "Upload rewrite": [34, 6.4], "Lake trip": [30, 2.4], "Kitchen reno": [24, 4.2], "Half marathon": [21, 5], "Book club": [18, 3.6], Onboarding: [17, 1.6], "Tile quotes": [14, 6], "Denver flight": [13, 5.8], "Free tier": [12, 4.6], "Canoe rental": [10, 1.9], Sourdough: [9, 0.9], "Passport renewal": [8, 6.7], "Piano lessons": [7, 3.4], "Tax folder": [6, 1.2], "Garden beds": [6, 2.8], "Movie night": [5, 4.4], "Bike tune-up": [4, 3] }).map(([name, [n, when]]) => ({ name, n, score: n, when })),
};
// One made-up day: [source, title, note, start, end], times in hours.
const DAY_ITEMS = [
  ["calendar", "Morning run", "45 min", 7, 7.75], ["imessage", "Priya Shah", "6 messages", 8.2], ["mail", "Your flight to Denver is confirmed", "Airline", 8.5], ["claudecode", "Rewrite the upload queue", "Claude Code, 1h 40m", 9, 10.67], ["git", "acme/web", "4 commits", 9.6],
  ["safari", "stripe.com", "5 pages", 10.2], ["calendar", "Pricing review", "45 min, Maya Chen, Jordan Lee", 11, 11.75], ["notes", "Pricing page ideas", "", 11.9], ["calendar", "Lunch with Sam", "1h, Sam Ortiz", 12.5, 13.5], ["imessage", "Dinner Friday", "9 messages", 13.7], ["safari", "canoes.example", "3 pages", 14.1],
  ["calls", "Call with Priya Shah", "18 min", 14.5, 14.8], ["codex", "Fix flaky upload test", "Codex, 50 min", 15, 15.83], ["files", "Tile quote.pdf", "", 15.4], ["git", "acme/web", "2 commits", 15.9], ["reminders", "Book the canoe", "Done", 16.3], ["calendar", "Piano lesson", "1h", 17.5, 18.5], ["imessage", "Sam Ortiz", "4 messages", 18.7], ["chrome", "recipes.example", "4 pages", 19.2],
].map(([source, title, note, start, end]) => ({ source, type: sources.find((s) => s.id === source).type, title, note, n: Number.parseInt(note) || 1, kind: /run/.test(title) ? "move" : /lunch|call/i.test(title) ? "people" : /piano/i.test(title) ? "other" : "work", start: Math.round(start * 60), end: end ? Math.round(end * 60) : null }));
const todayKey = new Date(now).toLocaleDateString("en-CA");
const ago = (days) => new Date(now - days * DAY).toLocaleDateString("en-CA");
// Trips, newest first: place, how many days ago it began, how long it was.
const TRIPS = [["Denver", 10, 3], ["Lake Tahoe", 54, 5], ["Portland", 98, 6], ["Chicago", 160, 4], ["Austin", 211, 4]];
const monday = (new Date(now).getDay() + 6) % 7;
// A made-up week: [kind, from, to, title] by day, in hours. The days still to come only have plans.
const WEEK = [
  [["move", 7, 7.75, "Morning run"], ["work", 9, 12, "Rewrite the upload queue"], ["people", 12.5, 13.5, "Lunch with Sam"], ["work", 14, 17.5, "acme/web"], ["other", 18, 19, "Piano lesson"]],
  [["work", 8.75, 11, "Pricing page"], ["people", 11, 11.75, "Pricing review"], ["work", 13, 18, "Rewrite the upload queue"], ["people", 19.5, 22, "Book club"]],
  [["move", 6.75, 7.5, "Strength"], ["work", 9, 11.5, "Onboarding copy"], ["people", 14, 15, "Call with Priya Shah"], ["work", 15.25, 18.5, "Fix flaky upload test"]],
  [["move", 7, 7.75, "Morning run"], ["work", 9, 10.67, "Rewrite the upload queue"], ["people", 11, 11.75, "Pricing review"], ["people", 12.5, 13.5, "Lunch with Sam"], ["work", 14, 17, "Fix flaky upload test"], ["other", 17.5, 18.5, "Piano lesson"]],
  [["work", 9.5, 12, "Pricing page"], ["people", 16, 16.5, "Weekly call"], ["people", 19.5, 22, "Dinner at Priya's"]],
  [["move", 8, 9.75, "Long run along the bay"], ["other", 11, 12.5, "Tile shop"], ["people", 18, 21, "Movie night"]],
  [["other", 10, 11, "Farmers market"]],
];
const week = (back) => {
  const start = ago(monday + back * 7);
  const at = new Date(now).getHours() * 60 + new Date(now).getMinutes();
  const days = WEEK.map((list, i) => {
    const day = ago(monday - i + back * 7);
    const soon = day > todayKey;
    const bed = [["sleep", 0, 6.4 + seed(i + back) * 0.6, "Sleep"], ["sleep", 23 + seed(i + 4) * 0.6, 24, "Sleep"]].filter(([, from]) => !soon && (day < todayKey || from * 60 < at));
    const blocks = [...bed, ...list].map(([kind, from, to, title]) => ({ kind, from: Math.round(from * 60), to: Math.round(to * 60), titles: [title] })).sort((a, b) => a.from - b.from);
    return { day, place: soon ? null : "Alameda", spent: soon ? null : Math.round(20 + seed(i + back * 7) * 140), steps: soon ? null : Math.round(5200 + seed(i * 3 + back) * 7000), blocks, allDay: i === 4 ? ["Priya's birthday"] : [] };
  });
  const spent = (kind) => days.reduce((n, d) => n + d.blocks.filter((b) => b.kind === kind && (d.day < todayKey || (d.day === todayKey && b.from < at))).reduce((m, b) => m + Math.min(b.to, d.day === todayKey ? at : 1440) - b.from, 0), 0);
  return { start, today: todayKey, now: at, first: back > 11, currency: "USD", days, hours: [["work", 0.86], ["people", 1.35], ["move", 1.1], ["sleep", 0.98], ["other", null]].map(([kind, was]) => ({ kind, min: spent(kind), usual: was && Math.round(spent(kind) * was) })) };
};
const loop = (l, i) => ({ id: `l${i}`, who: null, text: "", due: null, ts: now, url: null, more: 0, ...l });
const monthOf = (i) => new Date(new Date(now).getFullYear(), new Date(now).getMonth() - 11 + i, 15).toLocaleDateString("en-CA").slice(0, 7);
const SPENDING = [["Rent", 1950], ["Groceries", 612], ["Eating out", 438], ["Travel", 320], ["Home", 260], ["Clothing", 180], ["Everything else", 210]];
const widgets = {
  loops: {
    loops: [
      { side: "them", kind: "reply", source: "imessage", who: "Sam Ortiz", text: "Want me to bring the canoe rack Friday?", ts: now - 3 * H },
      { side: "them", kind: "reply", source: "slack", who: "Maya Chen", text: "Can you look at the pricing copy before 5?", ts: now - 1 * H, url: "slack://open" },
      { side: "them", kind: "reply", source: "spark", who: "Rosa Lindt", title: "Second tile quote", ts: now - 21 * H, more: 2 },
      { side: "them", kind: "call", source: "calls", who: "Nina Park", text: "Missed call", ts: now - 2 * DAY },
      { side: "you", kind: "reminder", source: "reminders", title: "Send Maya the pricing draft", due: ago(1) },
      { side: "you", kind: "promise", source: "voicememos", title: "Ask the tile shop about the grout color", ts: now - DAY },
      { side: "you", kind: "reminder", source: "reminders", title: "Renew passport", text: "Photos are in the top drawer", due: ago(-1) },
      { side: "you", kind: "reminder", source: "reminders", title: "Pick the May book", due: ago(-5) },
    ].map(loop),
  },
  people: {
    on: true,
    close: [["Priya Shah", [5, 6, 5, 6, 4, 6, 5, 6, 7, 6, 6, 3], 5.6], ["Maya Chen", [2, 1, 2, 3, 2, 3, 3, 4, 4, 5, 5, 2], 3.1], ["Sam Ortiz", [3, 3, 2, 4, 3, 3, 2, 3, 3, 3, 3, 1], 2.9], ["Nina Park", [1, 1, 0, 1, 1, 2, 1, 1, 0, 1, 1, 1], 1]].map(([name, weeks, usual]) => ({ name, weeks, usual })),
    quiet: [{ name: "Jordan Lee", weeks: [3, 2, 3, 3, 2, 3, 2, 1, 0, 0, 0, 0], usual: 2.4 }],
  },
  places: {
    on: true,
    now: { place: "Alameda", country: "United States", zone: ZONE },
    year: { from: ago(364), to: todayKey, away: TRIPS.reduce((n, t) => n + t[2], 0), countries: 1, trips: TRIPS.map(([label, a, days]) => ({ label, day: ago(a), days, cc: "US", current: false })).reverse() },
    points: [["Alameda", 37.77, -122.24, 246, 90], ["San Francisco", 37.77, -122.42, 41, 60], ["Portland", 45.52, -122.68, 6, 98], ["Lake Tahoe", 39.1, -120.03, 5, 54], ["Chicago", 41.88, -87.63, 4, 160], ["Austin", 30.27, -97.74, 4, 211], ["Denver", 39.74, -104.99, 3, 10]].map(([place, lat, lon, days, a], i) => ({ place, country: "United States", zone: ZONE, lat, lon, home: i < 2, days, visits: [{ from: ago(a), to: i ? ago(a - days + 1) : todayKey }] })),
    moves: [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6]],
  },
  finance: {
    data: {
      currency: "USD",
      worth: { net: 84210, points: [61200, 63900, 62700, 66100, 69400, 68800, 71900, 75300, 74100, 78600, 80900, 82300].map((net, i) => ({ day: new Date(new Date(now).getFullYear(), new Date(now).getMonth() - 11 + i, 0).toLocaleDateString("en-CA"), net })).concat({ day: todayKey, net: 84210 }) },
      months: Array.from({ length: 12 }, (_, i) => {
        const part = i === 11 ? 0.62 : 1;
        const from = [["Salary", 5600 * (i === 11 ? 0.5 : 1)], ...(i % 3 === 1 ? [["Side work", 900]] : [])].map(([name, amount]) => ({ name, amount }));
        const to = SPENDING.map(([name, amount], k) => ({ name, amount: Math.round(name === "Rent" ? amount : amount * part * (0.6 + seed(i * 7 + k) * (i === 5 && name === "Travel" ? 6 : 1))), ...(name === "Everything else" && { rest: true }) })).sort((a, b) => !!a.rest - !!b.rest || b.amount - a.amount);
        const sum = (list) => list.reduce((n, p) => n + p.amount, 0);
        return { month: monthOf(i), partial: i === 11, income: sum(from), spent: sum(to), net: sum(from) - sum(to), from, to };
      }),
    },
  },
  body: {
    data: {
      current: true,
      today: todayKey,
      goal: 8700,
      sleepAvg: 443,
      stepsAvg: 8696,
      bed: -45,
      wake: 415,
      days: [[432, 6120, 76.4], [401, 9340, null, ["Strength", 48]], [468, 10480, 76.3], [377, 7210, null], [455, 8890, 76.1, ["Morning run", 45, 7.4]], [498, 11920, null, ["Hike", 95, 8.2]], [446, 4300, 76.2], [462, 9010, null, ["Strength", 50]], [425, 6880, null], [471, 8450, 75.9, ["Yoga", 30]], [440, 9720, null], [394, 12100, 75.7, ["Morning run", 52, 8.6], ["Strength", 25]], [482, 8630, null], [446, 5240, 75.8, ["Morning run", 38, 6.1]]].map(([sleep, steps, kg, ...w], i) => {
        const from = Math.round(-70 + seed(i + 2) * 70);
        return { day: ago(13 - i), sleep, from, to: from + sleep + 14, steps, kg, workouts: w.map(([name, minutes, km = null]) => ({ name, minutes, km })) };
      }),
      // The months before, then the same readings the two weeks above show.
      kgs: [
        ...Array.from({ length: 26 }, (_, i) => ({ day: ago(15 + (25 - i) * 3), kg: Math.round((78 - i * 0.07 + seed(i) * 0.5) * 10) / 10 })),
        ...[[13, 76.4], [11, 76.3], [9, 76.1], [7, 76.2], [4, 75.9], [2, 75.7], [0, 75.8]].map(([d, kg]) => ({ day: ago(d), kg })),
      ],
    },
  },
};
const relevance = { reasons: [["bulk", "Newsletters and automated email", 212, ["Tile Weekly", "Airline deals", "Bike Shop"]], ["auto", "Commits made on a schedule", 64, ["run-log"]], ["code", "Codes and alerts by text", 18, ["22395", "72975"]], ["call", "Spam calls", 9, []]].map(([id, name, n, of]) => ({ id, name, n, of })) };
// Every widget there is, for the shot with all of them on.
const EVERY = [...fs.readFileSync(path.join(root, "app/src/one-context/live/layout.tsx"), "utf8").matchAll(/\{ id: "([a-z-]+)", group/g)].map((m) => ({ id: m[1], on: true }));
const CONNECTED = ["finance", "body"].map((id) => ({ id, on: true }));
const CONNECTED_FROM = new Set(["health", "lunchmoney"]);
const RECENT = {
  notes: [
    ["Lake trip packing list", "Tent, two headlamps, the blue cooler. Ask Sam about the canoe."],
    ["Pricing page ideas", "Lead with the free tier. One plan, one price, no calculator."],
    ["Book club picks", "The Overstory, Piranesi, Tomorrow and Tomorrow and Tomorrow."],
    ["Kitchen reno", "Quote from the tile shop came in at 4,200. Second quote Friday."],
    ["Run plan", "Tue 5k easy, Thu intervals, Sat long run along the bay."],
  ],
};
const recentFor = (id) => (RECENT[id] || []).map(([title, snippet], i) => ({ id: i + 1, source: id, kind: "note", title, ts: now - (i * 7 + 2) * H, people: "", snippet, meta: {} }));
const chat = { id: "c0ffee01", title: "Plans with Priya on Friday", cli: "codex", createdAt: now - 40 * 60e3, updatedAt: now - 6 * 60e3, running: false };
const chats = [chat, { id: "c0ffee02", title: "Draft for the pricing page", cli: "claude", createdAt: now - 26 * H, updatedAt: now - 25 * H, running: false }, { id: "c0ffee03", title: "What changed in the upload code", cli: "claude", createdAt: now - 3 * DAY, updatedAt: now - 3 * DAY, running: false }];
const messages = [
  { id: 1, role: "user", text: "What did I tell Priya about Friday?", sources: [], error: null, cli: null, ts: now - 40 * 60e3 },
  { id: 2, role: "assistant", text: "You told Priya you'd **bring dessert** and be there by **7:30**. She asked if Sam is coming, and you said you'd check.\n\nYour calendar has Dinner at Priya's on Friday from 7:30 to 10.", sources: ["imessage", "calendar"], error: null, cli: "claude", ts: now - 39 * 60e3 },
  { id: 3, role: "user", text: "Did Sam reply?", sources: [], error: null, cli: null, ts: now - 7 * 60e3 },
  { id: 4, role: "assistant", text: "Yes. Sam wrote back this morning: \"In, I'll grab wine.\" So it's the three of you.", sources: ["imessage"], error: null, cli: "codex", ts: now - 6 * 60e3 },
];
const clis = { clis: [{ id: "claude", name: "Claude", found: true, install: "" }, { id: "codex", name: "Codex", found: true, install: "" }], preferred: "codex" };
const routes = (url) => {
  const p = url.pathname;
  if (p === "/api/layout") return { widgets: null, connected: { finance: true, body: true } };
  if (p === "/api/relevance") return relevance;
  if (p === "/api/widgets/week") return week(Number(url.searchParams.get("back")));
  if (p === "/api/day") return { day: url.searchParams.get("d") || todayKey, today: todayKey, len: 1440, now: (url.searchParams.get("d") || todayKey) === todayKey ? new Date(now).getHours() * 60 + new Date(now).getMinutes() : null, parts: [{ min: 0, clock: 0, zone: ZONE, label: null }], allDay: ["Priya's birthday"], items: DAY_ITEMS.filter((i) => i.source === "calendar" || i.start * 6e4 <= now - new Date(now).setHours(0, 0, 0, 0)) };
  if (p.startsWith("/api/widgets/")) return widgets[p.split("/").pop()];
  if (p === "/api/graph") return graph;
  if (p === "/api/chats") return { chats };
  if (p.startsWith("/api/chats/")) return { chat, messages };
  if (p === "/api/chat/clis") return clis;
  if (p === "/api/chat/starters") return { prompts: ["What's on my plate this week?", "Who have I been talking to most?", "What did I work on yesterday?"] };
  if (/^\/api\/sources\/[^/]+$/.test(p)) return { recent: recentFor(p.split("/").pop()), folders: (CONFIG[p.split("/").pop()]?.folders || []).map((f) => ({ path: f, name: f.split("/").pop(), where: path.dirname(f).replace("/Users/sam", "~"), state: f.startsWith("/Volumes") ? "missing" : "ok", count: f.startsWith("/Volumes") ? 0 : 60 + f.length * 7 })) };
  if (p === "/api/state") return state;
  if (p === "/api/activity") return { activity: url.searchParams.get("ai") ? activity.filter((a) => a.ai_id === url.searchParams.get("ai")) : activity };
  if (p === "/api/devices") return devInfo;
  if (p === "/api/permissions") return { fullDiskAccess: true, blocked: [], native: true };
  if (p === "/api/account") return { signedIn: false };
  if (/^\/api\/ais\/[^/]+\/setup$/.test(p)) return { ai: ais[0], setup: { url: "http://127.0.0.1:47615/mcp/oc_sample", claudeCode: "claude mcp add --transport http --scope user full-circle http://127.0.0.1:47615/mcp/oc_sample", claudeDesktop: "{}", cursor: "{}", cursorLink: "", desktopConfigPath: "" } };
  return {};
};

const srv = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { cwd: path.join(root, "app"), stdio: "ignore" });
for (let i = 0; i < 80; i++) {
  try {
    await fetch(base);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 250));
  }
}
const granted = { fda: "granted", contacts: "granted", calendar: "granted", reminders: "granted", photos: "granted", notifications: "granted", loginItem: "granted", automation: { notes: "granted", messages: "granted", reminders: "granted", systemEvents: "granted" } };
const b = await chromium.launch();
const shot = async (hash, name, after, viewport = { width: 1400, height: 920 }, layout = null, over = {}) => {
  const page = await b.newPage({ viewport, deviceScaleFactor: 2, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, timezoneId: ZONE });
  await page.clock.setFixedTime(now);
  await page.addInitScript((g) => {
    localStorage.setItem("oc.onboarded", "1");
    window.ocNative = { perms: async () => g, request: async () => g, openPane: async () => {}, setLoginItem: async () => g };
  }, granted);
  await page.route("**/api/**", (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === "/api/events") return r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: ": hi\n\n" });
    if (layout && u.pathname === "/api/layout") return r.fulfill({ json: { widgets: layout, connected: {} } });
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(over[u.pathname] ?? (CONNECTED.some((w) => u.pathname === `/api/widgets/${w.id}`) ? over.widgets : null) ?? routes(u)) });
  });
  await page.goto(base + (layout ? "?full" : "") + "#" + hash);
  await page.waitForTimeout(1200);
  if (after) await after(page);
  await page.screenshot({ path: path.join(out, name + ".png"), clip: viewport.clip });
  await page.close();
};
try {
  await shot("overview", "overview");
  // One chart in each of its views, with a point read.
  for (const [card, views] of [["finance", ["months", "categories", "worth"]], ["body", ["all", "sleep", "activity", "weight"]]])
    for (const v of views)
      await shot(`overview?${card === "body" ? "health" : card}=${v}`, `${card}-${v}`, async (page) => {
        const it = page.locator(`#widget-${card}`);
        await it.scrollIntoViewIfNeeded();
        await it.screenshot({ path: path.join(out, `card-${card}-${v}.png`) });
      });
  await shot("overview", "widgets", (page) => page.getByRole("button", { name: "Widgets" }).click().then(() => page.waitForTimeout(400)));
  await shot("overview", "day", async (page) => {
    await page.getByRole("button", { name: "Day before" }).click();
    await page.getByRole("button", { name: "Day before" }).evaluate((e) => e.closest("section").scrollIntoView({ block: "center" }));
    await page.waitForTimeout(600);
  });
  await shot("overview", "map", async (page) => {
    await page.locator("#widget-places").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.getByRole("button", { name: "Denver, 3 days" }).hover();
    await page.waitForTimeout(200);
  });
  await shot("overview", "widgets-all", null, { width: 1280, height: 3600 }, EVERY);
  await shot("overview", "phone-widgets-connected", null, { width: 390, height: 1300 }, CONNECTED);
  // The money and health widgets: connected, then not.
  await shot("overview", "widgets-connected", null, { width: 1280, height: 1100 }, CONNECTED);
  await shot("overview", "widgets-to-connect", null, { width: 1280, height: 500 }, CONNECTED, { "/api/state": { ...state, sources: state.sources.map((s) => (CONNECTED_FROM.has(s.id) ? { ...s, enabled: false, count: 0, state: "needs_setup", config: {} } : s)) }, widgets: { data: null } });
  await shot("source/notes", "source");
  for (const id of ["files", "slack", "health", "spark", "lunchmoney"]) await shot(`source/${id}`, `source-${id}`);
  await shot("chat/c0ffee01", "chat", null, { width: 1240, height: 815 });
  await shot("overview?sheet=connect", "connect");
  await shot("overview?sheet=settings", "settings");
  // The same two sheets on a Mac with a public address, one web AI connected.
  const web = { ...state, remote: { url: "https://mac.example.ts.net/one-context/mcp", on: true }, ais: [...ais.slice(0, 1), { id: "claude-web-1", name: "Claude on the web", client: "claude", remote: true, sources: ["calendar", "notes", "mail"], createdAt: now, lastCallAt: now - 4 * 60e3, clientInfo: null }] };
  const over = { "/api/state": web, "/api/remote/code": { code: "4821 0937", expiresAt: now + 600e3 } };
  const getCode = (page) => page.getByRole("button", { name: "Get a code" }).click().then(() => page.waitForTimeout(300));
  await shot("overview?sheet=settings", "settings-web", getCode, undefined, null, over);
  await shot("overview?sheet=settings", "phone-settings-web", getCode, { width: 390, height: 844 }, null, over);
  await shot("overview?sheet=connect", "connect-web", null, undefined, null, over);
  await shot("overview?sheet=connect", "connect-web-chatgpt", (page) => page.getByRole("button", { name: "ChatGPT On the web" }).click().then(() => page.waitForTimeout(300)), undefined, null, over);
  await shot("", "phone", null, { width: 390, height: 844, clip: { x: 0, y: 0, width: 390, height: 620 } });
  await shot("overview", "phone-overview", null, { width: 390, height: 844 });
  console.log("shots in", out);
} finally {
  await b.close();
  srv.kill();
}
