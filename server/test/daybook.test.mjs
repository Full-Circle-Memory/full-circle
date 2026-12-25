// The day view: one copy of what two Macs both saw, real times from
// inside each item, and a list that leaves out the noise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { clock, dayView, oneCopy } from "../src/daybook.mjs";

const HOUR = 36e5;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 22, 20).getTime(); // a Tuesday evening
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-db-"));
  try {
    fn(openStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const chat = (id, day, body, ts, extra = {}) => ({ ext_id: `${id}:${day}`, kind: "conversation", title: id, body, ts, people: id, meta: { day }, ...extra });

test("oneCopy keeps this Mac's copy of a call, event and chat day, and the longer call", () => {
  const row = (device, source, o) => ({ device, source, people: "", title: "", ext_id: "", meta: "{}", ...o });
  const kept = oneCopy(
    [
      row("b", "calls", { people: "Priya", ts: 60e3, meta: { durationSec: 300 } }),
      row("a", "calls", { people: "Priya", ts: 0, meta: { durationSec: 0 } }),
      row("b", "calendar", { title: "Lake trip", ts: 8 * HOUR, meta: { allDay: true } }),
      row("a", "calendar", { title: "Lake trip", ts: 0, meta: { allDay: true } }),
      row("a", "imessage", { ext_id: "p:2026-12-21", ts: 1 }),
      row("b", "imessage", { ext_id: "p:2026-12-22", ts: 2 }),
      row("a", "imessage", { ext_id: "p:2026-12-19", ts: 3 }),
    ],
    "a",
  );
  assert.deepEqual(kept.map((r) => [r.device, r.source, r.ts]).sort(), [["a", "calendar", 0], ["a", "imessage", 1], ["a", "imessage", 3], ["b", "calls", 60e3]]);
});

test("clock moves lines written in another time zone to this Mac's time", () => {
  const r = { device: "b", source: "imessage", ts: at(21, 9, 5), body: "9:00 PM Me: hi\n9:05 PM Priya: hey", meta: { day: "2026-12-21" } };
  assert.deepEqual(clock([r])(r).map((l) => l.ts), [at(21, 9, 0), at(21, 9, 5)]);
  const site = (body, ts, visits, pages) => ({ device: "b", source: "arc", kind: "browsing", ts, body, meta: { day: "2026-12-22", visits, pages } });
  const once = site("11:49 AM  Lake trip", at(21, 23, 49), 1, 1);
  const twice = site("11:45 AM  Canoes ×2", at(21, 23, 51), 2, 1);
  assert.deepEqual(clock([once, twice])(twice).map((l) => l.ts), [at(21, 23, 45)], "browsing knows its own time zone");
});

test("a day lists long things with an end, moments without, and one row per chat an hour", () =>
  withStore((store) => {
    store.upsertItems("calendar", [
      { ext_id: "1", kind: "event", title: "Design review", body: "", ts: at(21, 14), people: "Priya, Sam", meta: { end: at(21, 15) } },
      { ext_id: "2", kind: "event", title: "Lake trip", body: "", ts: at(20, 0), people: "", meta: { allDay: true, end: at(23, 0) - 1000 } },
      { ext_id: "3", kind: "event", title: "👣5,466", body: "", ts: at(21, 0), people: "", meta: { allDay: true, end: at(22, 0) - 1000 } },
      { ext_id: "4", kind: "birthday", title: "Sam Ortiz", body: "", ts: at(21, 0), people: "" },
    ]);
    store.upsertItems("calls", [
      { ext_id: "c1", kind: "call", title: "Call", body: "", ts: at(21, 9), people: "Priya", meta: { durationSec: 1500 } },
      { ext_id: "c2", kind: "call", title: "Call", body: "", ts: at(21, 12), people: "Sam", meta: { missed: true } },
      { ext_id: "c3", kind: "call", title: "Call", body: "", ts: at(21, 13), people: "Potential Spam", meta: { missed: true } },
    ]);
    store.upsertItems("contacts", [{ ext_id: "s", kind: "contact", title: "Sam", body: "", ts: at(1, 9), people: "Sam" }]);
    store.upsertItems("imessage", [chat("Priya", "2026-12-21", "10:01 AM Me: hi\n10:02 AM Priya: hey\n10:50 AM Me: ok\n6:00 PM Me: here", at(21, 18))]);
    store.upsertItems("whatsapp", [chat("Block party", "2026-12-21", "11:00 AM Lee: who has a ladder", at(21, 11), { meta: { day: "2026-12-21", group: true, members: 90 } })]);
    store.upsertItems("files", [
      { ext_id: "f1", kind: "document", title: "Budget.xlsx", body: "", ts: at(21, 16) },
      { ext_id: "f2", kind: "document", title: "5f29fd7428680b12.txt", body: "", ts: at(21, 16) },
    ]);
    const d = dayView(store, "2026-12-21", { now: NOW });
    assert.equal(d.today, "2026-12-22");
    assert.deepEqual(d.allDay.sort(), ["Lake trip", "Sam Ortiz's birthday"]);
    assert.deepEqual(d.items.map((i) => [i.title, i.start, i.end, i.note]), [
      ["Call with Priya", 540, 565, ""],
      ["Priya", 601, null, "3 messages"],
      ["Missed call from Sam", 720, null, ""],
      ["Design review", 840, 900, "Priya, Sam"],
      ["Budget.xlsx", 960, null, "1 file"],
      ["Priya", 1080, null, "1 message"],
    ]);
    assert.deepEqual(dayView(store, "2026-12-10", { now: NOW }).items, []);
  }));
