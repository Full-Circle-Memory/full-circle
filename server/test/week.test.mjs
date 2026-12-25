// Your week: one answer for every quarter of an hour, and hours next to a usual week.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { kindOf, yourWeek } from "../src/week.mjs";

const HOUR = 36e5;
const NOW = new Date(2026, 11, 23, 20).getTime(); // a Wednesday evening
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-wk-"));
  try {
    fn(openStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
let id = 0;
const event = (title, ts, hours, meta = {}) => ({ ext_id: `e${++id}`, kind: "event", title, body: "", ts, people: "", meta: { end: ts + hours * HOUR, ...meta } });
const blocks = (w, i) => w.days[i].blocks.map((b) => [b.kind, b.from / 60, b.to / 60]);

test("what an event is for comes from its words, then its calendar", () => {
  const cases = [["Deep Work - Site", "", "work"], ["Dinner with Sam", "Work", "people"], ["Morning run", "", "move"], ["Nap", "", "sleep"], ["Flight to Denver", "Work", "other"], ["Site", "Work", "work"], ["Errands", "Home", "other"], ["Priya / Sam sync", "", "work"]];
  for (const [title, calendar, kind] of cases) assert.equal(kindOf(title, calendar), kind, title);
});

test("a quarter of an hour has one answer: the call goes over the plan, the short plan over the long one", () =>
  withStore((store) => {
    store.upsertItems("calendar", [event("Deep work", at(21, 9), 4), event("Lunch with Sam", at(21, 11), 1), event("Conference", at(22, 8), 12), event("Site review", at(25, 10), 1)]);
    store.upsertItems("calls", [{ ext_id: "c", kind: "call", title: "Call", body: "", ts: at(21, 9, 30), people: "Priya Shah", meta: { direction: "outgoing", durationSec: 1800 } }]);
    const w = yourWeek(store, { now: NOW });
    assert.equal(w.start, "2026-12-21");
    assert.deepEqual(blocks(w, 0), [["work", 9, 9.5], ["people", 9.5, 10], ["work", 10, 11], ["people", 11, 12], ["work", 12, 13]]);
    assert.deepEqual(blocks(w, 1), [], "a twelve hour block on a calendar isn't how the day went");
    assert.deepEqual(blocks(w, 4), [["work", 10, 11]], "plans show");
    assert.deepEqual(w.hours, [{ kind: "work", min: 150, usual: null }, { kind: "people", min: 90, usual: null }], "but don't count yet");
    assert.deepEqual([w.days[0].spent, w.days[0].steps, w.days[0].place], [null, null, null], "nothing about money, health or places while those are off");
  }));

test("usual is the same stretch of the four weeks before", () =>
  withStore((store) => {
    const back = (n, hours) => [event("Deep work", at(22 - 7 * n, 9), hours), event("Deep work", at(25 - 7 * n, 9), 5)];
    store.upsertItems("calendar", [...back(1, 2), ...back(2, 4), ...back(3, 4), ...back(4, 6), event("Deep work", at(22, 9), 1)]);
    assert.deepEqual(yourWeek(store, { now: NOW }).hours, [{ kind: "work", min: 60, usual: 240 }], "Fridays aren't here yet, so they don't count");
    const before = yourWeek(store, { now: NOW, back: 1 });
    assert.deepEqual([before.start, before.hours[0].min], ["2026-12-14", 420], "a week that's over counts whole");
  }));

test("sleep goes on the days it was in, and money and steps under each day", () =>
  withStore((store) => {
    store.updateSource("health", { enabled: 1 });
    store.updateSource("lunchmoney", { enabled: 1 });
    store.upsertItems("health", [{ ext_id: "day:2026-12-22", kind: "health-day", title: "Health", body: "", ts: at(22, 12), people: "", meta: { day: "2026-12-22", steps: 9100, sleep: { asleepMin: 420, from: "11:00 PM", to: "6:30 AM" } } }]);
    store.upsertItems("lunchmoney", [{ ext_id: "t", kind: "transaction", title: "Shop", body: "", ts: at(22, 12), people: "", meta: { day: "2026-12-22", amount: 42, currency: "USD", payee: "Shop", category: "Groceries" } }]);
    const w = yourWeek(store, { now: NOW });
    assert.deepEqual([blocks(w, 0), blocks(w, 1)], [[["sleep", 23, 24]], [["sleep", 0, 6.5]]]);
    assert.deepEqual([w.days[1].steps, w.days[1].spent, w.currency], [9100, 42, "USD"]);
  }));
