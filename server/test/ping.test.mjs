// The only thing the app tells us about itself: off by default, once, and nothing but the version.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createPing } from "../src/ping.mjs";

function setup(answers = []) {
  const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "oc-ping-")));
  const calls = [];
  const send = async (url, opts) => {
    calls.push({ url, opts });
    const ok = answers.shift() ?? true;
    if (ok === "offline") throw new Error("offline");
    return { ok };
  };
  return { store, calls, ping: createPing({ store, url: "https://site.test/ping", send }) };
}
const addAi = (store, client = "claudecode") => store.prep("INSERT INTO ais(id, name, client, token, created_at, first_call_at) VALUES(?, 'My secret name', ?, ?, 1, 2)").run(client, client, client);
function addSource(store, enabled = 1) {
  store.upsertItems("calendar", [{ ext_id: "1", kind: "event", title: "Dentist", body: "", ts: Date.now() }]);
  store.updateSource("calendar", { enabled });
}

test("nothing is sent until it is switched on", async () => {
  const { store, calls, ping } = setup();
  addAi(store);
  addSource(store);
  assert.deepEqual(ping.status(), { on: false, sent: false, ask: true });
  await ping.check();
  assert.equal(calls.length, 0);
});

test("it waits for a connected AI and a source, then says only the version, once", async () => {
  const { store, calls, ping } = setup();
  ping.set(true);
  addSource(store);
  addAi(store, "chat"); // the built-in chat is not a connected AI
  await ping.check();
  assert.equal(calls.length, 0);
  addAi(store);
  store.updateSource("calendar", { enabled: 0 });
  await ping.check();
  assert.equal(calls.length, 0);
  store.updateSource("calendar", { enabled: 1 });
  await Promise.all([ping.check(), ping.check()]);
  await ping.check();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/site\.test\/ping\?v=\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(calls[0].opts).sort(), ["method", "signal"]);
  assert.deepEqual(ping.status(), { on: true, sent: true, ask: false });
  ping.set(false);
  ping.set(true);
  await ping.check();
  assert.equal(calls.length, 1);
});

test("a try that fails is tried again", async () => {
  const { store, calls, ping } = setup(["offline", false, true]);
  ping.set(true);
  addAi(store);
  addSource(store);
  assert.equal(await ping.check(), false);
  assert.equal(await ping.check(), false);
  assert.equal(await ping.check(), true);
  assert.equal(calls.length, 3);
});

test("the question shows once, only after a real AI connects, and either answer hides it for good", async () => {
  const { store, calls, ping } = setup();
  assert.equal(ping.status().ask, false); // no AI yet
  addAi(store, "chat");
  assert.equal(ping.status().ask, false); // the built-in chat doesn't count
  addAi(store);
  assert.equal(ping.status().ask, true);
  ping.dismiss(); // "No thanks"
  assert.deepEqual(ping.status(), { on: false, sent: false, ask: false });
  await ping.check();
  assert.equal(calls.length, 0); // saying no sends nothing
  ping.set(false); // the Settings switch going off doesn't bring it back
  assert.equal(ping.status().ask, false);
});

test("saying yes answers the question, and turning it off later doesn't ask again", () => {
  const { store, ping } = setup();
  addAi(store);
  assert.equal(ping.status().ask, true);
  ping.set(true); // "Tell us"
  assert.deepEqual(ping.status(), { on: true, sent: false, ask: false });
  ping.set(false);
  assert.deepEqual(ping.status(), { on: false, sent: false, ask: false });
});

test("the route: No thanks changes nothing but the question, Tell us switches it on", async () => {
  process.env.OC_NO_SYNC = "1";
  const routes = (await import("../src/routes/ping.mjs")).default;
  const { store } = setup();
  const h = {};
  routes({ store, on: (m, p, fn) => (h[`${m} ${p}`] = fn) });
  const get = () => h["GET /api/ping"]();
  const post = (body) => h["POST /api/ping"]({}, {}, body);
  addAi(store); // no source, so nothing can send from here
  assert.equal(get().ask, true);
  assert.deepEqual(await post({ asked: true }), { on: false, sent: false, ask: false });
  assert.equal(store.getSetting("ping_on", false), false);

  const two = setup();
  const h2 = {};
  routes({ store: two.store, on: (m, p, fn) => (h2[`${m} ${p}`] = fn) });
  addAi(two.store);
  assert.deepEqual(await h2["POST /api/ping"]({}, {}, { on: true }), { on: true, sent: false, ask: false });
  assert.deepEqual(await h2["POST /api/ping"]({}, {}, { on: false }), { on: false, sent: false, ask: false });
});
