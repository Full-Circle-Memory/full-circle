// Where they were and what the clock said there. The trip in here: home in San Francisco, Riyadh
// on Dec 14, Tbilisi on Dec 17, back home on Dec 20. Times are UTC so it reads the same on any Mac.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { claudeArgs, codexArgs } from "../src/chat.mjs";
import { dayView } from "../src/daybook.mjs";
import { places } from "../src/routes/overview.mjs";
import { createPolicy } from "../src/policy.mjs";
import { mapOf, stays, trackOf, tripsOn } from "../src/track.mjs";
import { stepDay, systemZone } from "../src/zone.mjs";

const HOUR = 36e5;
const LA = "America/Los_Angeles";
const RUH = "Asia/Riyadh";
const TBS = "Asia/Tbilisi";
const utc = (s) => Date.parse(`2026-${s}Z`);
const NOW = utc("12-22T20:00");
const [TO_RUH, TO_TBS, TO_SF] = [utc("12-14T15:45"), utc("12-17T02:00"), utc("12-20T20:00")];
const zone = (z, from, to, was = null) => ({ ext_id: `zone:${from}`, kind: "zone", title: z, body: "", ts: from, people: "", meta: { zone: z, from, to, was } });
const TRIP = [zone(LA, utc("11-01T00:00"), utc("12-14T03:00")), zone(RUH, TO_RUH, TO_TBS - HOUR, LA), zone(TBS, TO_TBS, utc("12-20T03:00"), RUH), zone(LA, TO_SF, NOW, TBS)];
const withStore = (fn, { on = 1, rows = TRIP, model = "MacBook Pro" } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-tr-"));
  try {
    const store = openStore(dir);
    store.prep("UPDATE devices SET icon = ?, model = ? WHERE self = 1").run(model === "Mac mini" ? "macmini" : "macbook", model);
    store.updateSource("location", { enabled: on });
    store.updateSource("photos", { enabled: 1 });
    store.upsertItems("location", rows);
    return fn(store);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const note = (ts) => ({ ext_id: `n${ts}`, kind: "note", title: `Note ${new Date(ts).toISOString().slice(5, 16)}`, body: "", ts, people: "" });
const hourly = (from, to) => Array.from({ length: (to - from) / HOUR }, (_, i) => note(from + i * HOUR + 60e3));
const photo = (day, ts, lat, lon, at) => ({ ext_id: day, kind: "photos-day", title: "Photos", body: `${at} photo at ${lat},${lon}`, ts, people: "", meta: { day } });

test("a day flying east is short, a day flying west is long, and the days in between are whole", () =>
  withStore((store) => {
    const t = trackOf(store, NOW);
    const hours = (d) => t.parts(d).len / 60;
    assert.deepEqual(["12-13", "12-14", "12-15", "12-16", "12-17", "12-18", "12-20", "12-21"].map((d) => hours(`2026-${d}`)), [24, 13, 24, 24, 23, 24, 36, 24]);
    const [sf, ruh] = t.parts("2026-12-14").parts;
    assert.deepEqual([sf.min, sf.clock, sf.label], [0, 0, "Los Angeles time"]);
    assert.deepEqual([ruh.min, ruh.clock, ruh.label], [465, 18 * 60 + 45, "Riyadh time"], "7:45 AM there turns into 6:45 PM here");
    assert.deepEqual(t.parts("2026-12-15").parts.map((p) => p.label), ["Riyadh time"]);
    assert.deepEqual(t.parts("2026-12-21").parts.map((p) => p.label), [null], "the clock they are on now needs no name");
  }));

test("across a trip every item is on exactly one day, and days follow each other", () =>
  withStore((store) => {
    const from = utc("12-13T08:00");
    const notes = hourly(from, NOW);
    store.upsertItems("notes", notes);
    const days = Array.from({ length: 10 }, (_, i) => stepDay("2026-12-13", i));
    const seen = days.flatMap((d) => dayView(store, d, { now: NOW }).items.map((i) => i.title));
    assert.equal(seen.length, notes.length);
    assert.equal(new Set(seen).size, notes.length);
    const t = trackOf(store, NOW);
    for (const d of days.slice(0, -1)) assert.equal(t.parts(d).to, t.parts(stepDay(d, 1)).from, d);
    for (const n of notes) {
      const { from: a, to: b } = t.parts(t.day(n.ts));
      assert.ok(a <= n.ts && n.ts < b, n.title);
    }
  }));

test("things land on the day and hour where they were", () =>
  withStore((store) => {
    store.upsertItems("notes", [note(utc("12-15T21:30")), note(utc("12-18T05:10"))]); // 12:30 AM on the 16th in Riyadh, 9:10 AM in Tbilisi
    assert.equal(dayView(store, "2026-12-15", { now: NOW }).items.length, 0);
    assert.deepEqual(dayView(store, "2026-12-16", { now: NOW }).items.map((i) => i.start), [30]);
  }));

test("an all-day event stays on its date, and one set on another clock says so", () =>
  withStore((store) => {
    store.upsertItems("calendar", [
      { ext_id: "a", kind: "event", title: "Priya's launch", body: "", ts: utc("12-15T08:00"), people: "", meta: { allDay: true, day: "2026-12-15", lastDay: "2026-12-15", end: utc("12-16T08:00") } },
      { ext_id: "b", kind: "event", title: "Call with the team", body: "", ts: utc("12-15T17:00"), people: "Sam", meta: { tz: LA, end: utc("12-15T18:00") } },
    ]);
    const d = dayView(store, "2026-12-15", { now: NOW });
    assert.deepEqual(d.allDay, ["Priya's launch"]);
    assert.equal(d.items[0].start, 20 * 60, "8 PM in Riyadh");
    assert.match(d.items[0].note, /9:00 AM Los Angeles time/);
    assert.deepEqual(["2026-12-14", "2026-12-16"].map((x) => dayView(store, x, { now: NOW }).allDay), [[], []]);
  }));

test("the Places widget has where they are now and the trips before, not home", () =>
  withStore((store) => {
    const p = places(store, { now: NOW });
    assert.equal(p.now.zone, LA);
    assert.deepEqual(p.year.trips.map((t) => [t.label, t.day, t.days]), [["Saudi Arabia", "2026-12-14", 3], ["Georgia", "2026-12-17", 4]]);
    store.updateSource("location", { enabled: 0 });
    assert.deepEqual(places(store, { now: NOW }), { on: false, now: null, year: null, points: [], moves: [] });
  }));

test("photos say which city, and one somebody sent from far away is left out", () =>
  withStore(
    (store) => {
      store.upsertItems("photos", [
        photo("2026-12-10", utc("12-10T20:00"), 37.77, -122.42, "12:00 PM"),
        photo("2026-12-11", utc("12-11T20:00"), 37.77, -122.42, "12:00 PM"),
        photo("2026-12-12", utc("12-12T03:00"), -33.87, 151.21, "7:00 PM"),
        photo("2026-12-13", utc("12-13T20:00"), 37.77, -122.42, "12:00 PM"),
        photo("2026-12-15", utc("12-15T10:00"), 24.71, 46.68, "2:00 AM"),
      ]);
      const list = stays(trackOf(store, NOW), NOW).filter((s) => !s.home);
      assert.deepEqual(list.map((s) => s.city), [null, "Riyadh"]);
      assert.deepEqual(tripsOn(trackOf(store, NOW), NOW).map((t) => t.day), ["2026-12-14", "2026-12-17"]);
    },
  ));

test("the map has a dot per city with its days, and one line per hop", () =>
  withStore((store) => {
    store.upsertItems("photos", [photo("2026-12-10", utc("12-10T20:00"), 37.76, -122.41, "12:00 PM"), photo("2026-12-14", utc("12-14T20:00"), 24.71, 46.68, "12:00 PM"), photo("2026-12-16", utc("12-16T06:00"), 24.71, 46.68, "10:00 PM"), photo("2026-12-22", utc("12-22T19:00"), 37.77, -122.42, "11:00 AM")]);
    // For an AI that may only read Location, only this Mac's clock counts: countries, no cities.
    assert.deepEqual(mapOf(trackOf(store, NOW, new Set(["location"])), NOW).points.map((p) => p.place).sort(), ["Georgia", "Saudi Arabia"]);
    const { points, moves } = mapOf(trackOf(store, NOW), NOW);
    assert.deepEqual(points.map((p) => [p.place, p.home, p.visits.length]), [["San Francisco", true, 2], ["Georgia", false, 1], ["Riyadh", false, 1]]);
    assert.deepEqual(points[2].visits, [{ from: "2026-12-14", to: "2026-12-16" }]);
    assert.deepEqual([points[2].days, points[2].lat.toFixed(1), points[2].lon.toFixed(1)], [3, "24.7", "46.7"], "the middle of the city, not where the photo was");
    assert.equal(moves.length, 3);
    // A clock at home doesn't say which city, so it isn't on the map.
    store.prep("DELETE FROM items WHERE source = 'photos'").run();
    assert.deepEqual(mapOf(trackOf(store, NOW + 1), NOW).points.map((p) => p.place).sort(), ["Georgia", "Saudi Arabia"]);
  }));

test("a Mac that never leaves the desk doesn't argue with the laptop", () =>
  withStore((store) => {
    store.prep("INSERT INTO devices(id, name, icon, model, self) VALUES('dev_desk', 'Mac mini', 'macmini', 'Mac mini', 0)").run();
    store.upsertItems("location", [zone(LA, utc("11-02T00:00"), NOW)], "dev_desk");
    const now = utc("12-19T12:00");
    const t = trackOf(store, now);
    assert.equal(t.current.zone, TBS);
    assert.equal(t.home, LA);
  }, { rows: TRIP.slice(0, 3) }));

test("chat is told the zone they are in", () => {
  assert.match(claudeArgs({ zone: TBS }).join(" "), /Asia\/Tbilisi/);
  assert.match(codexArgs({ port: 1, zone: TBS }).join(" "), /Asia\/Tbilisi/);
});

test("where_was_i answers for a date and lands in the read log, and says nothing when off", () => {
  const ask = (store, args) => {
    store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', 1)").run();
    const out = createPolicy(store).whereWasI(store.prep("SELECT * FROM ais WHERE id = 't'").get(), args).content[0].text;
    return [out, store.activity({ ai: "t" })[0]];
  };
  withStore((store) => {
    const [out, log] = ask(store, { date: "2026-12-15", time: "3 PM" });
    assert.match(out, /Riyadh/);
    assert.match(out, /Asia\/Riyadh/);
    assert.match(out, /2026-12-15T12:00:00/);
    assert.deepEqual([log.tool, log.source, log.blocked], ["where_was_i", "location", 0]);
  });
  withStore(
    (store) => {
      const [out, log] = ask(store, { date: "2026-12-15" });
      assert.equal(out, "Location is switched off.");
      assert.equal(log.blocked, 1);
      assert.equal(trackOf(store, NOW).current.zone, systemZone(), "off, everything is on this Mac's clock");
      assert.deepEqual(tripsOn(trackOf(store, NOW), NOW), []);
    },
    { on: 0 },
  );
});
