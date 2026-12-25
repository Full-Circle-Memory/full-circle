// Open loops: who is waiting on them and what they said they'd do, each once, most pressing first.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { openLoops, sameThing, setDone } from "../src/loops.mjs";
import { createPolicy } from "../src/policy.mjs";
import { dayKey } from "../src/util.mjs";

const DAY = 864e5;
const NOW = new Date(2026, 11, 22, 20).getTime();
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-lo-"));
  try {
    fn(openStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const chat = (store, who, d, body, last) => store.upsertItems("imessage", [{ ext_id: `${who}:2026-12-${d}`, kind: "conversation", title: who, body, ts: last, people: who, meta: { day: `2026-12-${d}` } }]);
const rem = (id, title, due, completed = false) => ({ ext_id: id, kind: "reminder", title, body: "List: Personal", ts: due || NOW - DAY, people: "", meta: { due, completed } });
const todo = (id, title, ts = NOW - DAY) => ({ ext_id: id, kind: "todo", title, body: "", ts, people: "" });
const list = (store, side, o = {}) => openLoops(store, { now: NOW, self: "Dev Shah", ...o }).filter((l) => l.side === side);

test("reminders and promises are undone and about now, each once", () =>
  withStore((store) => {
    store.upsertItems("reminders", [rem("1", "Pay rent", at(23, 9)), rem("2", "Call the bank", at(20, 9), true), rem("3", "Plan summer", at(22, 9) + 90 * DAY), rem("4", "Old thing", at(22, 9) - 90 * DAY)]);
    store.upsertItems("bee", [todo("b1", "Pay rent."), todo("b2", "Call the bank"), todo("b3", "Send Priya the photos")]);
    assert.deepEqual(list(store, "you").map((l) => [l.title, l.kind, l.due, l.text]).sort(), [["Pay rent", "reminder", "2026-12-23", ""], ["Send Priya the photos", "promise", null, ""]]);
  }));

test("a message waits until they answer, call back, or it only closed the chat", () =>
  withStore((store) => {
    chat(store, "Priya Shah", 21, "10:00 AM Me: hi\n10:05 AM Priya Shah: can you send the photos?", at(21, 10, 5));
    chat(store, "Sam Ortiz", 21, "10:00 AM Me: see you there\n10:05 AM Sam Ortiz: sounds good", at(21, 10, 5));
    chat(store, "Maya Chen", 21, "10:00 AM Maya Chen: you around?\n10:05 AM Me: yes", at(21, 10, 5));
    chat(store, "Leo Grant", 21, "9:00 AM Me: hey\n10:00 AM Leo Grant: are you coming tonight?", at(21, 10));
    store.upsertItems("calls", [{ ext_id: "c", kind: "call", title: "Call", body: "", ts: at(21, 11), people: "Leo Grant", meta: { direction: "outgoing", durationSec: 120 } }]);
    assert.deepEqual(list(store, "them").map((l) => [l.who, l.text]), [["Priya Shah", "can you send the photos?"]]);
  }));

test("emails about one matter are one line, and one written to somebody else isn't theirs", () =>
  withStore((store) => {
    const mail = (id, title, body, h) => ({ ext_id: id, kind: "email", title, body: `From\n${body}`, ts: at(21, h), people: "Omar Diaz", meta: { needsReply: true, text: true, from: "omar@firm.example" } });
    store.upsertItems("spark", [
      { ext_id: "s", kind: "email", title: "Hello", body: "", ts: at(10, 9), people: "Dev Shah, Omar Diaz", meta: { sent: true } },
      mail("1", "Lease renewal, unit 4", "Hi Dev, could you sign the lease?", 9),
      mail("2", "Lease renewal, unit 4, final copy", "Hi Dev, the final copy is attached. Any questions?", 11),
      mail("3", "Front door", "Hi Casey, can you look at the door?", 12),
    ]);
    assert.deepEqual(list(store, "them").map((l) => [l.title, l.more]), [["Lease renewal, unit 4, final copy", 1]]);
  }));

test("ticking one off hides it until something new comes in, and it can come back", () =>
  withStore((store) => {
    chat(store, "Priya Shah", 21, "10:00 AM Me: hi\n10:05 AM Priya Shah: lunch on Friday?", at(21, 10, 5));
    const [loop] = list(store, "them");
    setDone(store, loop.id, true);
    assert.deepEqual(list(store, "them"), []);
    setDone(store, loop.id, false);
    assert.equal(list(store, "them").length, 1);
    setDone(store, loop.id, true);
    chat(store, "Priya Shah", 22, "10:00 AM Priya Shah: or Saturday?", at(22, 10));
    assert.deepEqual(list(store, "them").map((l) => l.text), ["or Saturday?"]);
  }));

test("the same thing said two ways is one thing", () => {
  assert.ok(sameThing("Send Priya the lake photos", "send lake photos to Priya"));
  assert.ok(!sameThing("Send Priya the lake photos", "Book the lake house"));
});

test("an AI sees the loops from sources that are on", () =>
  withStore((store) => {
    const now = Date.now();
    store.upsertItems("reminders", [{ ext_id: "1", kind: "reminder", title: "Pay rent", body: "", ts: now, people: "", meta: { due: now } }]);
    store.upsertItems("bee", [{ ext_id: "2", kind: "todo", title: "Send Priya the photos", body: "", ts: now - DAY, people: "" }]);
    store.updateSource("reminders", { enabled: 1 });
    store.updateSource("bee", { enabled: 0 });
    store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', 1)").run();
    const said = createPolicy(store).openLoops(store.prep("SELECT * FROM ais WHERE id = 't'").get()).content[0].text;
    assert.match(said, /Pay rent, due/);
    assert.doesNotMatch(said, /photos/);
    assert.equal(store.prep("SELECT blocked FROM activity WHERE source = 'bee'").get().blocked, 1);
    assert.ok(dayKey(now));
  }));
