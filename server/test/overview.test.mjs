// The saved widget layout: what it keeps, and how an old one is brought up to date.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { cleanLayout, connected, savedLayout } from "../src/routes/overview.mjs";

test("the layout keeps ids and order, and drops repeats and junk", () => {
  assert.deepEqual(cleanLayout([{ id: "day", on: 1, x: 2 }, { id: "stream", on: false }, { id: "day", on: false }, { id: "<b>", on: true }, null]), [{ id: "day", on: true }, { id: "stream", on: false }]);
  assert.equal(cleanLayout("day"), null);
});

const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-ov-"));
  try {
    fn(openStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const save = (store, widgets, version) => (store.setSetting("overview_layout", widgets), store.setSetting("overview_layout_v", version));
const line = (list) => list.map((w) => `${w.id}${w.on ? "" : " off"}`).join(", ");
const from = (s) => s.split(", ").map((x) => ({ id: x.split(" ")[0], on: !x.endsWith(" off") }));

test("the page as it was becomes the nine that are left, each in its old place, once", () =>
  withStore((store) => {
    assert.equal(savedLayout(store), null, "nothing saved stays on the defaults");
    save(store, from("ask, stream, heatmap off, day, places, topics, people, loops off, hours, looked, read, this-day, waiting, mail-reply off, projects, travel off, finance off, body off"), 3);
    const moved = "ask, week, day, places, topics, people, loops, finance off, body off";
    assert.equal(line(savedLayout(store)), moved, "Waiting on you was on, so Open loops is, in its place");
    assert.equal(line(store.getSetting("overview_layout")), moved, "and it is kept");
    store.setSetting("overview_layout", from("week off, day"));
    assert.equal(line(savedLayout(store)), "week off, day", "what they pick after that stays");
  }));

test("a layout from the first version goes all the way in one step", () =>
  withStore((store) => {
    save(store, from("day off, heatmap, places off, net-worth off, spending, sleep off, steps off, streaks"), 1);
    assert.equal(line(savedLayout(store)), "day off, week, places, finance, body off");
  }));

test("Finance and Health come on when their source is connected", () =>
  withStore((store) => {
    store.updateSource("lunchmoney", { enabled: 1 });
    save(store, from("day, finance off, body off"), 3);
    assert.equal(line(savedLayout(store)), "day, finance, body off");
    assert.deepEqual(connected(store), { finance: true, body: false });
  }));
