// The privacy line: a source that is on is readable by every connected AI, a source that is off
// is invisible, and every read (blocked ones too) lands in the activity log.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createPolicy } from "../src/policy.mjs";
import { createMcp } from "../src/mcp.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-test-"));
const store = openStore(dir);
const policy = createPolicy(store);
const now = Date.now();
for (const [source, title] of [["calendar", "Dentist appointment"], ["imessage", "Dentist chat"], ["notes", "Dentist notes"]])
  store.upsertItems(source, [{ ext_id: "1", kind: "x", title, body: `SECRET-BODY about the dentist in ${source}`, ts: now - 3600e3 }]);
store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', ?)").run(now);
store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('u', 'Other', 'cursor', 'tok2', ?)").run(now);
store.updateSource("notes", { enabled: 1 }); // sensitive sources start off; the user opts in
store.updateSource("imessage", { enabled: 0 });
const ai = store.prep("SELECT * FROM ais WHERE id = 't'").get();
const other = store.prep("SELECT * FROM ais WHERE id = 'u'").get();

test("sources that are on come back in full, off ones are invisible", async () => {
  const text = (await policy.search(ai, { query: "dentist" })).content[0].text;
  assert.match(text, /Dentist appointment/);
  assert.match(text, /SECRET-BODY about the dentist in calendar/);
  assert.match(text, /SECRET-BODY about the dentist in notes/);
  assert.doesNotMatch(text, /imessage|Dentist chat/);
});

test("every connected AI reads the same sources", async () => {
  const a = (await policy.search(ai, { query: "dentist" })).content[0].text;
  const b = (await policy.search(other, { query: "dentist" })).content[0].text;
  assert.equal(a, b);
  assert.deepEqual(policy.visible().map((s) => s.id).sort(), ["calendar", "notes"]);
});

test("sensitive sources start off; undetected empty sources are not listed to an AI", async () => {
  const s = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "oc-test-fresh-")));
  for (const id of ["imessage", "mail", "notes", "photos", "whatsapp"]) assert.equal(s.source(id).enabled, 0, id);
  for (const id of ["calendar", "reminders", "files"]) assert.equal(s.source(id).enabled, 1, id);
  const p = createPolicy(s);
  assert.deepEqual(p.visible(), []); // nothing detected or indexed yet
  s.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('f', 'F', 'claudecode', 'tok', 1)").run();
  const out = (await p.listSources(s.prep("SELECT * FROM ais WHERE id = 'f'").get())).content[0].text;
  assert.match(out, /No source is on and readable yet/);
  s.updateSource("calendar", { state: "available" });
  assert.deepEqual(p.visible().map((x) => x.id), ["calendar"]);
});

test("blocked reads are logged under the AI that asked", () => {
  const rows = store.activity({ ai: "t" });
  const blocked = rows.find((r) => r.source === "imessage");
  assert.equal(blocked.blocked, 1);
  assert.ok(rows.find((r) => r.source === "calendar" && r.level === "full"));
  assert.ok(store.activity({ ai: "u" }).length > 0);
});

test("recent on a switched-off source is refused", async () => {
  const text = (await policy.recent(ai, { source: "imessage" })).content[0].text;
  assert.match(text, /switched off/);
});

test("switching a source off hides it from every AI at once", async () => {
  store.updateSource("calendar", { enabled: 0 });
  for (const who of [ai, other]) assert.doesNotMatch((await policy.search(who, { query: "dentist" })).content[0].text, /Dentist appointment/);
  store.updateSource("calendar", { enabled: 1 });
});

test("MCP rejects unknown tokens and answers known ones", async () => {
  const mcp = createMcp(store, policy);
  const res = (status) => ({ status, body: "", writeHead(s) { this.status = s; }, end(b) { this.body = b || ""; } });
  const bad = res();
  await mcp.handle({ method: "POST", headers: {} }, bad, "nope", "{}");
  assert.equal(bad.status, 401);
  const ok = res();
  await mcp.handle({ method: "POST", headers: {} }, ok, "tok", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  assert.equal(JSON.parse(ok.body).result.tools.length, 14);
});
