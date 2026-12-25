// Topics lately: near-duplicate names fold together, recent weeks weigh more, and one app
// repeating itself doesn't lead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rankTopics } from "../src/topics.mjs";

const now = Date.UTC(2026, 11, 22);
let id = 0;
/** counts: mentions per week, oldest first. */
const rows = (name, counts, { type = "topic", sources = ["notes", "imessage"] } = {}) =>
  counts.flatMap((n, w) => Array.from({ length: n }, (_, i) => ({ name, type, item: ++id, source: sources[i % sources.length], ts: now - (7 - w) * 7 * 864e5 - 3600e3 })));

test("recent weeks weigh more than old ones, and n is every mention", () => {
  const list = rankTopics([...rows("Garden", [6, 6, 0, 0, 0, 0, 0, 0]), ...rows("Move", [0, 0, 0, 0, 0, 0, 4, 6]), ...rows("Once", [0, 0, 0, 0, 0, 0, 0, 2])], { now });
  assert.deepEqual(list.map((t) => [t.name, t.n]), [["Move", 10], ["Garden", 12]]);
  assert.ok(list[0].score > list[1].score * 2);
});

test("names inside each other are one topic; people and places never lead", () => {
  const list = rankTopics([...rows("Passport", [0, 0, 0, 0, 1, 1, 2, 2]), ...rows("passport renewal", [0, 0, 0, 0, 0, 0, 1, 1]), ...rows("Priya Shah", [3, 3, 3, 3, 3, 3, 3, 3], { type: "person" }), ...rows("AI", [3, 3, 3, 3, 3, 3, 3, 3])], { now });
  assert.deepEqual(list.map((t) => t.name), ["Passport"]);
  assert.equal(list[0].n, 8);
});

test("one app repeating itself ranks below a topic seen across apps", () => {
  const list = rankTopics([...rows("nightly-repo", [7, 7, 7, 7, 7, 7, 7, 7], { type: "project", sources: ["git"] }), ...rows("Lake trip", [0, 1, 1, 2, 2, 2, 4, 5])], { now });
  assert.deepEqual(list.map((t) => t.name), ["Lake trip", "nightly-repo"]);
});

test("a lowercase topic gets a capital, a repo name stays as it is", () => {
  const list = rankTopics([...rows("pottery", [0, 0, 0, 1, 1, 1, 1, 1]), ...rows("my-repo", [1, 1, 1, 1, 1, 1, 1, 1], { type: "project" }), ...rows("iOS", [1, 1, 1, 1, 1, 1, 1, 1])], { now });
  assert.deepEqual(list.map((t) => t.name).sort(), ["Pottery", "iOS", "my-repo"]);
});

test("nothing in, nothing out", () => assert.deepEqual(rankTopics([], { now }), []));
