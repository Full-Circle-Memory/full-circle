// What is really theirs: which rows are left out and why, how much the rest counts, and what the app
// says it dropped. Every widget and the MCP timeline use this one rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { leftOut, relevance } from "../src/relevance.mjs";
import { createPolicy } from "../src/policy.mjs";
import { dayKey } from "../src/util.mjs";

const DAY = 864e5;
const NOW = new Date(2026, 11, 22, 20).getTime();
const ago = (d, h = 0) => NOW - d * DAY - h * 36e5;
const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-re-"));
  const store = openStore(dir);
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  return Promise.resolve()
    .then(() => fn(store))
    .finally(done);
};
let id = 0;
const put = (store, source, row) => store.upsertItems(source, [{ ext_id: `x${++id}`, kind: "x", title: "", body: "", ts: ago(1), people: "", meta: {}, ...row }]);
const whys = (store, source) => {
  const rel = relevance(store, { now: NOW });
  return Object.fromEntries(store.prep("SELECT * FROM items WHERE source = ?").all(source).map((r) => [r.title, rel.why(r)]));
};

test("calls: spam and numbers they never called go, people they talk with stay", () =>
  withStore((store) => {
    put(store, "calls", { title: "a", people: "Potential Spam", meta: { durationSec: 90 } });
    put(store, "calls", { title: "b", people: "+15550100100", meta: { missed: true } });
    put(store, "calls", { title: "c", people: "+15550100200", meta: { missed: true } });
    put(store, "calls", { title: "d", people: "+15550100200", meta: { direction: "outgoing", durationSec: 60 } });
    put(store, "calls", { title: "e", people: "Priya Shah", meta: { missed: true } });
    put(store, "contacts", { title: "Priya Shah" });
    assert.deepEqual(whys(store, "calls"), { a: "spam", b: "caller", c: null, d: null, e: null });
  }));

test("texts: codes, strangers and silent groups go, a chat they write in stays", () =>
  withStore((store) => {
    const chat = (title, body, people, meta = {}) => put(store, "imessage", { title, body, people, meta });
    chat("code", "9:00 AM 72727: Your code is 1234", "72727");
    chat("stranger", "9:00 AM +15550100300: Hi, is this Alex?", "+15550100300");
    chat("friend", "9:00 AM Me: hi\n9:01 AM Sam Ortiz: hey", "Sam Ortiz");
    chat("silent group", "9:00 AM Lee Park: who has a ladder", "Lee Park, Ana Ruiz, Bo Lin, Cy Dunn, Di Evans, Ed Fox, Flo Gray", { group: true });
    chat("my group", "9:00 AM Me: in\n9:01 AM Lee Park: me too", "Lee Park, Ana Ruiz, Bo Lin", { group: true });
    assert.deepEqual(whys(store, "imessage"), { code: "code", stranger: "text", friend: null, "silent group": "group", "my group": null });
  }));

test("mail: newsletters and strangers go, a thread they wrote in keeps the whole office", () =>
  withStore((store) => {
    const mail = (title, people, from, meta = {}) => put(store, "spark", { title, people, meta: { from, ...meta } });
    mail("Weekly digest", "News Desk", "hello@news.example", { category: "newsletter" });
    mail("Your receipt", "Shop", "no-reply@shop.example");
    mail("Quick question", "Cold Caller", "cold@sales.example");
    mail("Lease", "Dev Shah, Maya Chen", "dev@me.example", { sent: true });
    mail("Re: Lease", "Maya Chen", "maya@firm.example");
    mail("Papers to sign", "Omar Diaz", "omar@firm.example");
    put(store, "contacts", { title: "Ana Lucia" });
    mail("Passport", "Ruiz, Ana Lucia, Sam Ortiz", "aruiz24@school.example");
    mail("Offer", "Ruiz, Ana Lucia", "ruiz@sales.example");
    assert.deepEqual(whys(store, "spark"), { "Weekly digest": "bulk", "Your receipt": "bulk", "Quick question": "mail", Lease: null, "Re: Lease": null, "Papers to sign": null, Passport: null, Offer: "mail" });
  }));

test("commits: a script's don't count, an AI's count a little, theirs count", () =>
  withStore((store) => {
    const commits = (repo, d, rows, ai = []) => put(store, "git", { ext_id: `${repo}${d}`, kind: "commits", title: `${repo} ${d}`, ts: ago(d), body: rows.map(([hash, s]) => `9:00 AM ${hash} ${s} (1 file)`).join("\n"), meta: { repo, day: dayKey(ago(d)), ai } });
    for (let d = 1; d <= 6; d++) commits("diary", d, [[`aaaaaa${d}`, `Daily note 12-${d}`]]);
    commits("site", 1, [["bbbbbb1", "Fix the header"]]);
    commits("site", 2, [["bbbbbb2", "Rewrite the footer"]], ["bbbbbb2"]);
    const rel = relevance(store, { now: NOW });
    const of = (title) => store.prep("SELECT * FROM items WHERE title = ?").get(title);
    assert.deepEqual([rel.why(of("diary 1")), rel.weight(of("diary 1"))], ["auto", 0]);
    assert.deepEqual([rel.commits(of("site 1"))[0].by, rel.commits(of("site 2"))[0].by], ["hand", "agent"]);
    assert.ok(rel.weight(of("site 1")) > rel.weight(of("site 2")) && rel.weight(of("site 2")) > 0);
  }));

test("the app can say what was left out, and an AI's timeline counts it", () =>
  withStore(async (store) => {
    for (const source of ["calls", "spark"]) store.updateSource(source, { enabled: 1 });
    const at = Date.now() - 1000;
    put(store, "calls", { title: "Call", people: "Scam Likely", ts: at });
    put(store, "spark", { title: "Sale", people: "Shop", ts: at, meta: { from: "news@shop.example" } });
    put(store, "spark", { title: "Sale 2", people: "Shop", ts: at, meta: { from: "news@shop.example" } });
    assert.deepEqual(leftOut(store).map((r) => [r.id, r.n, r.of]), [["bulk", 2, ["Shop"]], ["spam", 1, ["Scam Likely"]]]);
    store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', 1)").run();
    const ai = store.prep("SELECT * FROM ais WHERE id = 't'").get();
    const say = async (args) => (await createPolicy(store).timeline(ai, args)).content[0].text;
    const today = dayKey(at);
    assert.match(await say({ day: today }), /Newsletters and automated email: 2/);
    assert.doesNotMatch(await say({ day: today }), /### Sale/);
    assert.match(await say({ day: today, all: true }), /### Sale 2/);
  }));
