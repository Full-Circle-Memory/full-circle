// The knowledge graph: the free pass builds people, projects and areas from the data alone,
// the source switch still gates every graph read, and Erase takes the graph with the items.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dayKey } from "../src/util.mjs";
import { openStore } from "../src/store.mjs";
import { createPolicy } from "../src/policy.mjs";
import { createMcp } from "../src/mcp.mjs";
import { createGraph, parseJson, rateDepth } from "../src/graph.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-graph-"));
const store = openStore(dir);
store.setSetting("self_name", "Dev Shah");
const now = Date.now();
store.upsertItems("imessage", [
  { ext_id: "1", kind: "conversation", title: "Rohan Shah", body: "How is the garden going", people: ["Rohan Shah", "Dev Shah"], ts: now - 3600e3 },
  { ext_id: "2", kind: "conversation", title: "Rohan", body: "The new shed looks great", people: ["Rohan"], ts: now - 7200e3 },
  { ext_id: "3", kind: "conversation", title: "Family", body: "dinner sunday", people: ["Rohan Shah", "Mira Shah"], ts: now - 9000e3 },
  { ext_id: "4", kind: "conversation", title: "Family", body: "flights booked", people: ["Rohan Shah", "Mira Shah"], ts: now - 9500e3 },
]);
store.upsertItems("git", [{ ext_id: "g1", kind: "commits", title: "one-context · 3 commits", body: "10:01 AM abc1231 Add cards (1 file)\n10:02 AM abc1232 Line them up (1 file)", ts: now - 1000, meta: { day: dayKey(now - 1000), repo: "one-context", path: "/Users/k/Code/one-context" } }]);
store.updateSource("imessage", { enabled: 1 });
store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('t', 'Test', 'claudecode', 'tok', ?)").run(now);
const ai = store.prep("SELECT * FROM ais WHERE id = 't'").get();
const policy = createPolicy(store);
const graph = createGraph(store, { dataDir: dir });
const mcp = createMcp(store, policy, { graph });

const call = async (name, args) => {
  const out = { body: "", writeHead() {}, end(b) { this.body = b || ""; } };
  await mcp.handle({ method: "POST", headers: {} }, out, "tok", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
  return JSON.parse(out.body).result.content[0].text;
};

test("the free pass finds people and projects, folds a first name, and skips the user", async () => {
  await graph.run();
  const names = store.prep("SELECT name, type, aliases FROM kg_entities WHERE type != 'self'").all();
  assert.ok(names.some((e) => e.name === "Rohan Shah" && e.aliases.includes("Rohan")));
  assert.ok(!names.some((e) => e.name === "Rohan"));
  assert.ok(names.some((e) => e.type === "project" && e.name === "one-context"));
  assert.ok(!names.some((e) => /Dev Shah/.test(e.name)));
  const fam = graph.areas().find((a) => a.id === "family");
  assert.ok(fam.entities.some((e) => e.name === "Rohan Shah"));
  assert.ok(["thin", "solid", "deep"].includes(fam.depth));
});

test("graph reads go through the source switch and land in the log", async () => {
  assert.match(await call("find_entity", { query: "rohan" }), /Rohan Shah/);
  assert.match(await call("life_areas", {}), /Family/);
  store.updateSource("imessage", { enabled: 0 });
  assert.match(await call("find_entity", { query: "rohan" }), /Nothing named/);
  assert.ok(store.activity({ ai: "t" }).some((a) => a.tool === "find_entity"));
  store.updateSource("imessage", { enabled: 1 });
});

test("topics work from the free pass alone and follow the source switch", () => {
  store.upsertItems("git", [2, 3].map((d) => ({ ext_id: `g${d}`, kind: "commits", title: "one-context · 1 commits", body: `10:0${d} AM abc123${d} Fix part ${"abcdef"[d]} (1 file)`, ts: now - d * 864e5, meta: { day: dayKey(now - d * 864e5), repo: "one-context", path: "/Users/k/Code/one-context" } })));
  return graph.run().then(() => {
    const t = graph.topics().find((x) => x.name === "one-context");
    assert.ok(t, JSON.stringify(graph.topics()));
    assert.ok(t.score > 0);
    store.updateSource("git", { enabled: 0 });
    assert.ok(!graph.topics().some((x) => x.name === "one-context"));
    store.updateSource("git", { enabled: 1 });
  });
});

test("depth is a word, and Erase clears the graph", () => {
  assert.equal(rateDepth({ evidence: 0 }), "none");
  assert.equal(rateDepth({ evidence: 5, sources: 1, entities: 1, latest: now }), "thin");
  assert.equal(rateDepth({ evidence: 500, sources: 4, entities: 20, latest: now - 60 * 864e5 }), "stale");
  assert.deepEqual(parseJson('sure ```json {"a":1} ```'), { a: 1 });
  store.wipe();
  assert.equal(store.prep("SELECT COUNT(*) n FROM kg_entities").get().n, 0);
});
