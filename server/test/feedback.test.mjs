// "Give us feedback": asked only after real use, at most twice, and a note waits until the website has it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createFeedback } from "../src/feedback.mjs";

const DAY = 864e5;
function setup(answers = []) {
  const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "oc-feedback-")));
  const calls = [];
  let t = Date.UTC(2027, 0, 20, 18);
  const send = async (url, opts) => {
    calls.push({ url, opts });
    const ok = answers.shift() ?? true;
    if (ok === "offline") throw new Error("offline");
    return { ok };
  };
  const fb = createFeedback({ store, url: "https://site.test/feedback", send, now: () => t });
  return { store, calls, fb, tick: (d) => (t += d * DAY), now: () => t };
}
const addAi = (store, id, client, first) => store.prep("INSERT INTO ais(id, name, client, token, created_at, first_call_at) VALUES(?, 'n', ?, ?, 1, ?)").run(id, client, id, first);
const read = (store, id, ts) => store.prep("INSERT INTO activity(ts, ai_id, tool) VALUES(?, ?, 'search')").run(ts, id);

test("asks only after a week connected and reads on 3 days, and the built-in chat doesn't count", () => {
  const { store, fb, now } = setup();
  addAi(store, "chat", "chat", now() - 30 * DAY);
  for (const d of [1, 2, 3, 4]) read(store, "chat", now() - d * DAY);
  assert.equal(fb.status().ask, false);
  addAi(store, "cc", "claudecode", now() - 6 * DAY);
  for (const d of [1, 2, 3]) read(store, "cc", now() - d * DAY);
  assert.equal(fb.status().ask, false, "only 6 days connected");
  store.prep("UPDATE ais SET first_call_at = ? WHERE id = 'cc'").run(now() - 8 * DAY);
  assert.equal(fb.status().ask, true);
  store.prep("DELETE FROM activity WHERE ai_id = 'cc' AND ts < ?").run(now() - 2.5 * DAY);
  assert.equal(fb.status().ask, false, "only 2 days of reads");
});

test("Not now waits two weeks, and it asks at most twice", () => {
  const { store, fb, now, tick } = setup();
  addAi(store, "cc", "claudecode", now() - 10 * DAY);
  for (const d of [1, 2, 3]) read(store, "cc", now() - d * DAY);
  assert.equal(fb.status().ask, true);
  fb.later();
  assert.equal(fb.status().ask, false);
  tick(13);
  assert.equal(fb.status().ask, false);
  tick(1);
  assert.equal(fb.status().ask, true);
  fb.later();
  tick(30);
  assert.equal(fb.status().ask, false);
});

test("Send ends the asks and sends only the version, the words and the email", async () => {
  const { store, calls, fb, now } = setup();
  addAi(store, "cc", "claudecode", now() - 10 * DAY);
  for (const d of [1, 2, 3]) read(store, "cc", now() - d * DAY);
  assert.equal(fb.submit("   "), false);
  assert.equal(fb.submit("  Works great.  ", " sam@example.com "), true);
  assert.equal(fb.status().ask, false);
  assert.equal(await fb.flush(), 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://site.test/feedback");
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(Object.keys(body).sort(), ["email", "text", "v"]);
  assert.equal(body.text, "Works great.");
  assert.equal(body.email, "sam@example.com");
  assert.match(body.v, /^\d+\.\d+\.\d+$/);
  assert.equal(await fb.flush(), 0);
});

test("a note that fails to send is kept and sent on the next try", async () => {
  const { store, calls, fb } = setup([false, "offline", true]);
  fb.submit("one");
  assert.equal(await fb.flush(), 0);
  assert.equal(await fb.flush(), 0);
  assert.deepEqual(store.getSetting("feedback_pending", []), [{ text: "one", email: "" }]);
  assert.equal(await fb.flush(), 1);
  assert.deepEqual(store.getSetting("feedback_pending", []), []);
  assert.equal(calls.length, 3);
});

test("the route: Not now snoozes, an empty note is refused, Send hides the ask", async () => {
  process.env.OC_NO_SYNC = "1";
  process.env.OC_FEEDBACK_URL = "http://127.0.0.1:9/feedback"; // nothing listens, so nothing leaves this test
  const routes = (await import("../src/routes/feedback.mjs")).default;
  const { store } = setup();
  const h = {};
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  routes({ store, emit: () => {}, httpError, on: (m, p, fn) => (h[`${m} ${p}`] = fn) });
  const post = (body) => h["POST /api/feedback"]({}, {}, body);
  addAi(store, "cc", "claudecode", Date.now() - 10 * DAY);
  for (const d of [1, 2, 3]) read(store, "cc", Date.now() - d * DAY);
  assert.equal(h["GET /api/feedback"]().ask, true);
  await assert.rejects(post({ text: " " }), { status: 400 });
  assert.deepEqual(await post({ later: true }), { ask: false });
  assert.equal(store.getSetting("feedback_asks", 0), 1);
  assert.deepEqual(await post({ text: "hi", email: "" }), { ask: false });
  assert.equal(store.getSetting("feedback_done", false), true);
});
