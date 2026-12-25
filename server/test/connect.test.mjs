// The sources someone connects by hand: folders, a Health export, Slack, Lunch Money and Spark.
// Every service is faked and every name and number is made up.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.OC_KEYCHAIN_DIR = tmp("oc-kc-");

const { openStore } = await import("../src/store.mjs");
const { createSync } = await import("../src/sync.mjs");
const { createPolicy } = await import("../src/policy.mjs");
const { getSecret, setSecret } = await import("../src/keychain.mjs");
const { covers, foldersOf, forgetOutside, folderList, migrateFolders, roots, skipIn, withFolders } = await import("../src/folders.mjs");
const { bills, finance, netWorth, spending, subscriptions } = await import("../src/finance/summary.mjs");
const { recurringFrom, stepEvery } = await import("../src/finance/providers/lunchmoney.mjs");
const { health, sleepNights, steps, weight } = await import("../src/health/summary.mjs");
const { slackWaiting } = await import("../src/slack/summary.mjs");
const { checkToken } = await import("../src/slack/api.mjs");
const { plain } = await import("../src/slack/text.mjs");
const { openLoops } = await import("../src/loops.mjs");
const { dayView } = await import("../src/daybook.mjs");
const { dayKey } = await import("../src/util.mjs");
const { stepDay } = await import("../src/zone.mjs");
const connectRoutes = (await import("../src/routes/connect.mjs")).default;

const realFetch = globalThis.fetch;
const realPath = process.env.PATH;
const dirs = [process.env.OC_KEYCHAIN_DIR];
after(() => {
  globalThis.fetch = realFetch;
  process.env.PATH = realPath;
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const setup = () => {
  const dir = tmp("oc-connect-");
  dirs.push(dir);
  const store = openStore(path.join(dir, "data"));
  return { dir, store, sync: createSync(store, { tool: null, log: () => {} }) };
};
const today = dayKey(Date.now());
const ago = (n) => stepDay(today, -n);
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const count = (store, source) => store.prep("SELECT COUNT(*) n FROM items WHERE source = ?").get(source).n;

/* ------------------------------------------------------------------ folders */

test("the single-folder setting becomes a list, and a folder inside another is walked once", () => {
  const { store } = setup();
  store.updateSource("files", { config: { folder: "/x/Notes/", keep: 1 } });
  migrateFolders(store, "files");
  assert.deepEqual(store.source("files").config, { keep: 1, folders: ["/x/Notes"] });
  const both = withFolders(store.source("files").config, ["/x/Notes", "/x/Notes/Old", "/x/Notes2", "/x/Notes"]);
  assert.deepEqual(foldersOf(both), ["/x/Notes", "/x/Notes/Old", "/x/Notes2"]);
  assert.deepEqual(roots(both), ["/x/Notes", "/x/Notes2"]);
});

test("picking your whole home leaves the Library folder out, unless you pick something in it", () => {
  const home = os.homedir();
  const lib = path.join(home, "Library");
  assert.equal(covers([home], path.join(home, "Documents/a.md")), true);
  assert.equal(covers([home], path.join(lib, "Caches/a.txt")), false);
  assert.equal(covers([home, path.join(lib, "Notes")], path.join(lib, "Notes/a.md")), true);
  assert.equal(skipIn(home), lib);
  assert.equal(skipIn(path.join(lib, "Notes")), null);
});

test("every folder is read, and dropping one takes its documents with it", async () => {
  const { dir, store, sync } = setup();
  const [a, b] = ["Work", "Home"].map((n) => path.join(dir, n));
  for (const [f, name] of [[a, "plan.md"], [a, "todo.txt"], [b, "recipe.md"]]) {
    fs.mkdirSync(f, { recursive: true });
    fs.writeFileSync(path.join(f, name), `About ${name}`);
  }
  store.updateSource("files", { enabled: 1, config: { folders: [a, b] } });
  await sync.enqueue("files", true);
  assert.deepEqual(folderList(store, "files").map((f) => [f.name, f.state, f.count]), [["Work", "ok", 2], ["Home", "ok", 1]]);
  store.updateSource("files", { config: { folders: [b] } });
  assert.equal(forgetOutside(store, "files"), 2);
  assert.equal(count(store, "files"), 1);
  // Picked again, the files come back even though they never changed.
  store.updateSource("files", { config: { folders: [b, a] } });
  await sync.enqueue("files", true);
  assert.equal(count(store, "files"), 3);
  // An unplugged drive keeps what was read.
  fs.renameSync(a, `${a}-away`);
  await sync.enqueue("files", true);
  assert.equal(count(store, "files"), 3);
  assert.equal(folderList(store, "files").find((f) => f.name === "Work").state, "missing");
});

/* ------------------------------------------------------------------- health */

const rec = (type, start, end, value, unit, from = "Watch") => `<Record type="HK${type}" sourceName="${from}" unit="${unit}" startDate="${start} -0800" endDate="${end} -0800" value="${value}"/>\n`;

test("a Health export and a synced folder add up to one set of days", async () => {
  const { dir, store, sync } = setup();
  const out = path.join(dir, "apple_health_export");
  fs.mkdirSync(out);
  let xml = `<?xml version="1.0"?>\n<HealthData locale="en_US">\n`;
  for (let i = 5; i >= 1; i--)
    xml +=
      rec("QuantityTypeIdentifierStepCount", `${ago(i)} 09:00:00`, `${ago(i)} 09:30:00`, 9000, "count") +
      rec("QuantityTypeIdentifierStepCount", `${ago(i)} 09:00:00`, `${ago(i)} 09:30:00`, 7000, "count", "Phone") +
      rec("QuantityTypeIdentifierBodyMass", `${ago(i)} 07:00:00`, `${ago(i)} 07:00:00`, 70 + i / 10, "kg") +
      rec("CategoryTypeIdentifierSleepAnalysis", `${ago(i + 1)} 23:00:00`, `${ago(i)} 06:00:00`, "HKCategoryValueSleepAnalysisAsleepCore", "");
  xml += `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" sourceName="Watch" startDate="${today} 07:00:00 -0800" endDate="${today} 07:30:00 -0800"/>\n</HealthData>`;
  fs.writeFileSync(path.join(out, "export.xml"), xml);
  execFileSync("/usr/bin/zip", ["-qr", "export.zip", "apple_health_export"], { cwd: dir });
  const watched = path.join(dir, "synced");
  fs.mkdirSync(watched);
  fs.writeFileSync(path.join(watched, "a.json"), JSON.stringify({ data: { metrics: [{ name: "step_count", units: "count", data: [{ date: `${today} 00:00:00 -0800`, qty: 12000 }] }] } }));
  fs.writeFileSync(path.join(watched, "broken.json"), "{ not json");

  store.updateSource("health", { enabled: 1, config: { path: path.join(dir, "export.zip"), folders: [watched] } });
  await sync.enqueue("health", true);
  assert.equal(store.source("health").last_error, null);
  const s = steps(store);
  assert.deepEqual([s.today, s.days.at(-2).steps, s.streak], [12000, 9000, 6], "two devices on one walk count once");
  assert.equal(sleepNights(store).avg, 420);
  assert.deepEqual([weight(store).now.kg, weight(store).change], [70.1, -0.4]);
  const h = health(store);
  assert.deepEqual([h.current, h.days.length, h.days.at(-1).day, h.sleepAvg], [true, 14, today, 420]);
  assert.deepEqual(h.days.at(-1).workouts.map((w) => [w.name, w.minutes]), [["Running", 30]]);
  assert.deepEqual([h.days.at(-1).sleep, h.days.at(-1).kg, h.days[0].steps], [null, null, null], "a day with nothing is empty, not zero");
  const n = count(store, "health");
  await sync.enqueue("health", true);
  assert.equal(count(store, "health"), n, "reading it again adds nothing");
});

/* ------------------------------------------------------------------ finance */

test("repeating charges land on real days", () => {
  const month = { n: 1, unit: "month" };
  assert.deepEqual([1, 2].map((i) => stepEvery("2027-01-31", month, i)), ["2027-02-28", "2027-03-31"]);
  const tx = (date, payee, extra) => ({ date, payee, to_base: 12, recurring_id: 1, recurring_granularity: "month", recurring_quantity: 1, ...extra });
  const out = recurringFrom([], [tx("2026-11-05", "Streamly"), tx("2026-12-05", "Streamly"), tx("2026-06-01", "Old Gym"), tx("2026-07-01", "Old Gym"), tx("2026-12-01", "Once Only")], "2026-12-20");
  assert.deepEqual(out.map((r) => [r.payee, r.next[0]]), [["Streamly", "2027-01-05"]]);
});

const lunch = (url, { headers }) => {
  const p = new URL(url).pathname;
  if (headers.Authorization !== "Bearer good") return reply({ message: "Access token does not exist." }, 401);
  const tx = (id, date, payee, amount, extra = {}) => ({ id, date, payee, to_base: amount, category_name: "Groceries", ...extra });
  const rows = [
    tx(1, today, "Corner Market", 40),
    tx(2, today, "Amex Payment", 900, { category_name: "Payment, Transfer" }),
    tx(3, today, "Employer", -2000, { is_income: true, category_name: "Pay" }),
    tx(4, ago(30), "Streamly", 15, { recurring_id: 9, recurring_granularity: "month", recurring_quantity: 1, category_name: "Fun" }),
    tx(5, ago(61), "Streamly", 15, { recurring_id: 9, recurring_granularity: "month", recurring_quantity: 1, category_name: "Fun" }),
  ];
  return reply(
    {
      "/v1/me": { budget_name: "Sample budget", primary_currency: "usd" },
      "/v1/plaid_accounts": { plaid_accounts: [{ id: 1, name: "Checking", type: "depository", balance: "3000" }, { id: 2, name: "Card", type: "credit", balance: "500" }] },
      "/v1/assets": { assets: [] },
      "/v1/crypto": { crypto: [] },
      "/v1/recurring_items": [],
      "/v2/balance_history": { balance_history: [{ source: { plaid_account_id: 1 }, balances: [{ month: ago(62).slice(0, 7), to_base: 2000 }] }] },
      "/v1/categories": { categories: [] },
      "/v1/transactions": { transactions: rows, has_more: false },
    }[p] ?? { error: `unexpected ${p}` },
  );
};

/** The connect routes on their own, called like the server would. */
const routes = (store, sync) => {
  const all = {};
  connectRoutes({ on: (m, p, fn) => (all[`${m} ${p}`] = fn), store, sync: { enqueue: () => {}, detectAll: () => {} }, emit: () => {}, httpError: (status, m) => Object.assign(new Error(m), { status }) });
  return (what, params, body = {}) => all[what](params, new URLSearchParams(), body);
};

test("Lunch Money: a bad token is refused, a good one goes to the Keychain and brings in the numbers", async () => {
  const { store, sync } = setup();
  const call = routes(store);
  globalThis.fetch = lunch;
  await assert.rejects(call("POST /api/sources/:id/connect", { id: "lunchmoney" }, { token: "bad" }), /didn't accept that token/);
  assert.equal(getSecret("lunchmoney"), null);
  assert.equal(store.source("lunchmoney").enabled, 0);
  await call("POST /api/sources/:id/connect", { id: "lunchmoney" }, { token: " good " });
  assert.equal(getSecret("lunchmoney"), "good");
  assert.doesNotMatch(JSON.stringify(store.source("lunchmoney")), /good/, "the token is never in the database");
  await sync.enqueue("lunchmoney", true);
  assert.equal(store.source("lunchmoney").last_error, null);

  const w = netWorth(store);
  assert.deepEqual([w.net, w.assets, w.debts, w.points.length], [2500, 3000, 500, 2]);
  const s = spending(store);
  assert.equal(s.categories.find((c) => c.name === "Groceries").amount, 40);
  assert.ok(!s.categories.some((c) => /Transfer/.test(c.name)), "a card payment isn't spending");
  assert.equal(s.income, 2000);
  assert.deepEqual(subscriptions(store).items.map((i) => [i.payee, i.perMonth]), [["Streamly", 15]]);
  assert.equal(bills(store).items[0].payee, "Streamly");
  const f = finance(store);
  assert.deepEqual([f.worth.net, f.worth.points.length, f.months.at(-1).income, f.months.at(-1).spent], [2500, 2, 2000, s.total]);

  await call("POST /api/sources/:id/disconnect", { id: "lunchmoney" });
  assert.deepEqual([getSecret("lunchmoney"), count(store, "lunchmoney"), store.source("lunchmoney").enabled], [null, 0, 0]);
});

test("the Finance card has income, spending and what's left for each month kept", () => {
  const { store } = setup();
  const now = new Date(2026, 5, 10, 12).getTime();
  assert.equal(finance(store, { now }), null);
  const tx = (day, amount, category = "Groceries", extra = {}) => ({ ext_id: `tx:${day}:${category}`, kind: "transaction", title: extra.payee || "Shop", body: "", ts: new Date(`${day}T12:00:00`).getTime(), people: "", meta: { day, amount, currency: "USD", payee: "Shop", category, ...extra } });
  store.upsertItems("lunchmoney", [
    tx("2026-04-20", 60),
    tx("2026-05-01", -3000, "Income", { income: true, payee: "Acme payroll" }),
    tx("2026-05-05", 80),
    tx("2026-05-07", 500, "Transfers", { exclude: true }),
    tx("2026-05-20", 1200, "Rent"),
    tx("2026-06-02", 30),
  ]);
  const f = finance(store, { now });
  assert.equal(f.worth, null);
  assert.deepEqual(f.months.map((m) => [m.month, m.income, m.spent, m.net, m.partial]), [["2026-04", 0, 60, -60, false], ["2026-05", 3000, 1280, 1720, false], ["2026-06", 0, 30, -30, true]], "it starts with the first month kept, and transfers don't count");
  assert.deepEqual(f.months[1].from, [{ name: "Acme payroll", amount: 3000 }]);
  assert.deepEqual(f.months[1].to.map((c) => [c.name, c.amount]), [["Rent", 1200], ["Groceries", 80]]);
});

test("the Health card shows partial data, and an old export ends on its own last day", () => {
  const { store } = setup();
  assert.equal(health(store), null);
  const row = (day, meta) => ({ ext_id: `day:${day}`, kind: "health-day", title: "Health", body: "", ts: NOW - 1000, people: "", meta: { day, ...meta } });
  store.upsertItems("health", [row(ago(40), { steps: 5000 }), row(ago(42), { steps: 7000 })]);
  const old = health(store);
  assert.deepEqual([old.current, old.days.at(-1).day, old.stepsAvg, old.sleepAvg], [false, ago(40), 6000, null]);
  store.upsertItems("health", [row(ago(1), { steps: 8000 }), row(today, { steps: 100 })]);
  const h = health(store);
  assert.deepEqual([h.current, h.days.at(-1).steps, h.stepsAvg], [true, 100, 8000], "today isn't over, so it isn't averaged");
});

/* -------------------------------------------------------------------- slack */

const NOW = Date.now();
const ts = (minAgo) => ((NOW - minAgo * 60_000) / 1000).toFixed(6);
const PEOPLE = { U1: "Me Myself", U2: "Ada Sample", U3: "Ben Sample" };
const msg = (user, minAgo, text, extra = {}) => ({ type: "message", user, ts: ts(minAgo), text, ...extra });
const parent = ts(50);
const ROOM = {
  D1: [msg("U2", 10, "Are you free &amp; around on Friday?"), msg("U1", 20, "Hi Ada")],
  D2: [msg("U1", 5, "Done, thanks"), msg("U3", 9, "Can you check this?")],
  C1: [msg("U3", 40, "<@U1> can you look at <https://example.com|the doc>?"), msg("U3", 45, "joined", { subtype: "channel_join" }), { ...msg("U2", 50, "Launch plan"), ts: parent, thread_ts: parent, reply_count: 1, reply_users: ["U1"], latest_reply: ts(30) }],
};
const asked = [];
const slack = async (url, { headers, body }) => {
  const method = url.split("/").at(-1);
  const a = Object.fromEntries(body);
  asked.push(method);
  if (headers.authorization !== "Bearer xoxp-good") return reply({ ok: false, error: "invalid_auth" });
  return reply({
    ok: true,
    ...({
      "auth.test": { team_id: "T1", team: "Sample Co", url: "https://sample.slack.com/", user_id: "U1", user: "me" },
      "users.conversations": { channels: [{ id: "D1", is_im: true, user: "U2" }, { id: "D2", is_im: true, user: "U3" }, { id: "C1", name: "launch", num_members: 9 }] },
      "users.info": { user: { id: a.user, name: "x", profile: { display_name: PEOPLE[a.user] } } },
      "search.messages": { messages: { matches: [] } },
      "conversations.history": { messages: ROOM[a.channel] },
      "conversations.replies": { messages: [ROOM.C1.at(-1), msg("U1", 30, "On it", { thread_ts: parent })] },
    }[method]),
  });
};

test("Slack: only a person's own token will do", async () => {
  globalThis.fetch = slack;
  await assert.rejects(checkToken("xoxb-1"), /bot token/);
  await assert.rejects(checkToken("hello"), /starts with xoxp-/);
  await assert.rejects(checkToken("xoxp-bad"), /didn't accept/);
  assert.equal(plain("<!here> see <#C9|general> &lt;3"), "@here see #general <3");
});

test("Slack: chats and threads are kept, and only what's waiting on you is waiting", async () => {
  const { store, sync } = setup();
  const call = routes(store);
  globalThis.fetch = slack;
  await call("POST /api/slack/workspaces", {}, { token: "xoxp-good" });
  assert.equal(getSecret("slack:T1"), "xoxp-good");
  asked.length = 0;
  await sync.enqueue("slack", true);
  assert.equal(store.source("slack").last_error, null);
  assert.ok(asked.every((m) => /^(users\.(conversations|info)|conversations\.(history|replies)|search\.messages)$/.test(m)), "nothing that writes");
  const kept = store.prep("SELECT kind, title, body FROM items WHERE source = 'slack'").all();
  assert.ok(kept.some((k) => k.kind === "conversation" && k.title === "Ada Sample" && /free & around/.test(k.body)));
  assert.ok(kept.some((k) => k.kind === "thread" && k.title === "#launch: Launch plan" && /On it/.test(k.body)));
  assert.ok(!kept.some((k) => /joined/.test(k.body)));
  assert.deepEqual(slackWaiting(store).map((w) => [w.kind, w.who]), [["dm", "Ada Sample"], ["mention", "Ben Sample"]]);
  const n = kept.length;
  await sync.enqueue("slack", true);
  assert.equal(count(store, "slack"), n);

  await call("DELETE /api/slack/workspaces/:team", { team: "T1" });
  assert.deepEqual([getSecret("slack:T1"), count(store, "slack")], [null, 0]);
});

test("Slack: a pause isn't an error, and the thread it cut off is read next time", async () => {
  const { store, sync } = setup();
  let busy = true;
  globalThis.fetch = async (url, o) => {
    if (busy && url.endsWith("conversations.replies")) return new Response("", { status: 429, headers: { "retry-after": "9000" } });
    if (!busy && url.endsWith("conversations.history")) return reply({ ok: true, messages: [] });
    return slack(url, o);
  };
  await routes(store)("POST /api/slack/workspaces", {}, { token: "xoxp-good" });
  const threads = () => store.prep("SELECT COUNT(*) n FROM items WHERE source = 'slack' AND kind = 'thread'").get().n;
  await sync.enqueue("slack", true);
  assert.deepEqual([store.source("slack").last_error, threads()], [null, 0]);
  busy = false;
  await sync.enqueue("slack", true);
  assert.equal(threads(), 1);
});

/* -------------------------------------------------------------------- spark */

const fakeSpark = (dir) => {
  const iso = (h) => new Date(NOW - h * 3600e3).toISOString();
  const mail = (id, subject, who, h) => ({ id, subject, from: [{ name: who, email: `${id}@example.com` }], date: iso(h), account: "me@example.com", flags: ["unread"] });
  const all = [mail(1, "Contract to sign", "Cleo Sample", 3), mail(2, "Weekly digest", "News Desk", 5)];
  const answers = {
    accounts: { accounts: [{ email: "me@example.com" }] },
    all: { emails: all, page: { total_pages: 1 } },
    news: { emails: [all[1]] },
    reply: { emails: [all[0]] },
    none: { emails: [] },
    thread: { messages: [{ id: 1, body: "Can you sign by Friday?", from: all[0].from, to: [] }] },
  };
  for (const [k, v] of Object.entries(answers)) fs.writeFileSync(path.join(dir, `${k}.json`), JSON.stringify(v));
  fs.writeFileSync(
    path.join(dir, "spark"),
    `#!/bin/sh
echo "$1" >> "${dir}/ran"
case "$*" in
  accounts*) f=accounts;; thread*) f=thread;; *is:unreplied*) f=reply;; *category:newsletter*) f=news;; *category:*) f=none;; search*) f=all;; *) exit 1;;
esac
/bin/cat "${dir}/$f.json"\n`,
    { mode: 0o755 },
  );
};

test("Spark: mail comes in with what needs a reply, and only reading commands run", async () => {
  const { dir, store, sync } = setup();
  fakeSpark(dir);
  process.env.PATH = `${dir}:${realPath}`;
  store.updateSource("spark", { enabled: 1 });
  await sync.enqueue("spark", true);
  process.env.PATH = realPath;
  assert.equal(store.source("spark").last_error, null);
  assert.deepEqual(openLoops(store), [], "a stranger's email isn't a loop");
  store.upsertItems("mail", [{ ext_id: "s1", kind: "email", title: "Hello", body: "", ts: NOW - 9 * 864e5, people: "Cleo Sample", meta: { mailbox: "Sent Messages" } }]);
  assert.deepEqual(openLoops(store).map((m) => [m.title, m.who, m.text]), [["Contract to sign", "Cleo Sample", "Can you sign by Friday?"]]);
  assert.deepEqual([...new Set(fs.readFileSync(path.join(dir, "ran"), "utf8").trim().split("\n"))].sort(), ["accounts", "emails", "search", "thread"]);
});

/* ------------------------------------------------------------------ privacy */

test("money and health start off, answer only when on, and stay out of the background", async () => {
  const { store } = setup();
  for (const id of ["slack", "spark", "health", "lunchmoney"]) assert.equal(store.source(id).enabled, 0, id);
  store.upsertItems("lunchmoney", [{ ext_id: "networth:x", kind: "networth", title: "Net worth $1,234.00", body: "", ts: NOW - 1000, people: "", meta: { day: today, net: 1234, assets: 1234, debts: 0, currency: "USD" } }]);
  store.upsertItems("health", [{ ext_id: `day:${today}`, kind: "health-day", title: "Health", body: "9,000 steps", ts: NOW - 1000, people: "", meta: { day: today, steps: 9000 } }]);
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', 1)").run();
  const ai = store.prep("SELECT * FROM ais WHERE id = 't'").get();
  const p = createPolicy(store);
  const say = async (r) => (await r).content[0].text;
  assert.doesNotMatch(await say(p.financeSummary(ai, {})), /1,234/);
  assert.doesNotMatch(await say(p.healthSummary(ai, {})), /9,000/);
  assert.ok(store.activity({ ai: "t" }).filter((r) => r.blocked).length >= 2, "a refused read is logged");
  store.updateSource("lunchmoney", { enabled: 1 });
  store.updateSource("health", { enabled: 1 });
  assert.match(await say(p.financeSummary(ai, {})), /1,234/);
  assert.match(await say(p.healthSummary(ai, {})), /9,000/);
  assert.doesNotMatch(JSON.stringify(dayView(store, today)), /1,234|Net worth/);
});
