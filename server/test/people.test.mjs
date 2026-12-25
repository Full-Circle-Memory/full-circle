// People lately: only the ones they talk with, both ways, often enough.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { cleanPerson, peopleLately } from "../src/people.mjs";
import { dayKey } from "../src/util.mjs";

const DAY = 864e5;
const NOW = new Date(2026, 11, 22, 12).getTime();
const withStore = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-pp-"));
  try {
    fn(openStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
/** One chat day per n days, the last line at 10:05 AM. */
const chat = (store, name, days, lines, { source = "imessage", first = 0, meta = {}, people = name } = {}) =>
  store.upsertItems(
    source,
    Array.from({ length: days }, (_, i) => {
      const ts = new Date(2026, 11, 21 - first - i, 10, 5).getTime();
      const day = dayKey(ts);
      return { ext_id: `${name}:${day}`, kind: "conversation", title: name, body: lines.map((l, k) => `10:0${k + 6 - lines.length} AM ${l}`).join("\n"), ts, people, meta: { day, ...meta } };
    }),
  );
const both = (name) => ["Me: hi", `${name}: hey`];

test("cleanPerson keeps names, drops numbers, emails, ids and spam labels", () => {
  assert.equal(cleanPerson(" Priya Shah "), "Priya Shah");
  assert.equal(cleanPerson("Aimee 🌞"), "Aimee 🌞");
  for (const bad of ["+15551234567", "a@b.com", "22395", "+GIeX79gG", "Unknown Organizer", "Potential Spam", "Scam Likely", "x7Ab92kQ", ""]) assert.equal(cleanPerson(bad), null, bad);
});

const names = (r) => r.close.map((p) => p.name);

test("the ones they talk with, both ways, by how many days a week", () =>
  withStore((store) => {
    chat(store, "Priya Shah", 40, both("Priya Shah"));
    chat(store, "Sam Ortiz", 3, both("Sam Ortiz"));
    const r = peopleLately(store, { now: NOW });
    assert.equal(names(r)[0], "Priya Shah");
    const { weeks, usual } = r.close[0];
    assert.equal(weeks.length, 12);
    assert.ok(weeks.at(-1) >= 6 && weeks.at(-2) === 7 && weeks[0] === 0, `${weeks}`);
    assert.ok(usual >= 0 && usual <= 7);
    assert.ok(!names(peopleLately(store, { now: NOW, self: "Priya Shah" })).includes("Priya Shah"), "you are not one of your people");
  }));

test("one-sided chats and big groups don't count, a small group does", () =>
  withStore((store) => {
    chat(store, "Maya Chen", 20, ["Maya Chen: are you there"]);
    chat(store, "Jordan Lee", 20, ["Me: are you there"]);
    chat(store, "Block party", 20, both("Nina Park"), { source: "whatsapp", meta: { group: true, members: 90 }, people: "Nina Park" });
    chat(store, "Dinner", 20, ["Me: in", "Leo Grant: in"], { source: "whatsapp", meta: { group: true, members: 4 }, people: "Leo Grant, Ana Ruiz" });
    assert.deepEqual(names(peopleLately(store, { now: NOW })), ["Leo Grant"], "Ana is in the group but never wrote");
  }));

test("someone they stopped talking with is quiet, not close", () =>
  withStore((store) => {
    chat(store, "Old Friend", 50, both("Old Friend"), { first: 25 });
    chat(store, "Priya Shah", 30, both("Priya Shah"));
    const r = peopleLately(store, { now: NOW });
    assert.deepEqual(names(r), ["Priya Shah"]);
    assert.deepEqual(r.quiet.map((p) => p.name), ["Old Friend"]);
  }));
