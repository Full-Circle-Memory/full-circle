// Two Macs in one process: pair with a code, pull each other's items, never echo, unpair.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createPeers, isTailnet } from "../src/peers.mjs";

// Never touch the real login Keychain from tests.
process.env.OC_KEYCHAIN_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), "oc-kc-"));
process.env.OC_DEVICE_MODEL = "Mac mini";
function mac(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-peers-"));
  process.env.OC_DEVICE_NAME = name;
  const store = openStore(dir);
  store.source("notes");
  store.source("files");
  const peers = createPeers(store, { dir, port: 0, host: "127.0.0.1", allowAnyRemote: true, settleMs: 0, pairPullDelay: 50, pullEvery: 1e9, reconcileMs: 0, tailscale: { ip: async () => "127.0.0.1", status: async () => null } });
  return { dir, store, peers };
}
const A = mac("Mac A");
const B = mac("Mac B");
const now = Date.now();
const many = Array.from({ length: 1234 }, (_, i) => ({ ext_id: `n${i}`, kind: "note", title: `Note ${i}`, body: "x".repeat(200), ts: now - i * 1000, people: ["Ann"], meta: { i } }));
for (const x of [A, B]) x.store.updateSource("notes", { enabled: 1 });
A.store.upsertItems("notes", many);
A.store.upsertItems("files", [{ ext_id: "f1", kind: "file", title: "Secret file", body: "b", ts: now }]);
B.store.upsertItems("notes", [{ ext_id: "b1", kind: "note", title: "From B", body: "hello", ts: now }]);
A.store.updateSource("files", { enabled: 0 });
await A.peers.ensureListener();
await B.peers.ensureListener();
after(async () => {
  await A.peers.stop();
  await B.peers.stop();
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("tailnet address check", () => {
  assert.ok(isTailnet("100.64.0.9"));
  assert.ok(isTailnet("::ffff:100.127.1.1"));
  assert.ok(isTailnet("fd7a:115c:a1e0::1"));
  assert.ok(!isTailnet("100.128.0.1"));
  assert.ok(!isTailnet("192.168.1.5"));
  assert.ok(!isTailnet("127.0.0.1"));
});

test("hello is open, items need a token", async () => {
  const h = await (await fetch(A.peers.url() + "/sync/hello")).json();
  assert.equal(h.app, "one-context");
  assert.equal(h.device.id, A.store.deviceId);
  assert.equal((await fetch(A.peers.url() + "/sync/items")).status, 401);
  assert.equal((await fetch(A.peers.url() + "/sync/items", { headers: { authorization: "Bearer nope" } })).status, 401);
});

test("wrong codes burn the code after 5 tries", async () => {
  const { code } = A.peers.newCode();
  const bad = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) await assert.rejects(B.peers.pairWith({ url: A.peers.url(), code: bad }), /wrong|Too many/);
  await assert.rejects(B.peers.pairWith({ url: A.peers.url(), code }), /No pairing code/);
});

test("pair and pull both ways", async () => {
  const { code } = A.peers.newCode();
  const { device } = await B.peers.pairWith({ url: A.peers.url(), code });
  assert.equal(device.id, A.store.deviceId);
  // Code is single use.
  await assert.rejects(B.peers.pairWith({ url: A.peers.url(), code }), /No pairing code/);
  await B.peers.pull(A.store.deviceId);
  await wait(200);
  await A.peers.pull(B.store.deviceId);

  const onB = B.store.prep("SELECT source, COUNT(*) n FROM items WHERE device = ? GROUP BY source").all(A.store.deviceId);
  assert.deepEqual(onB.map((r) => [r.source, r.n]), [["notes", 1234]]); // disabled "files" source never leaves A
  const one = B.store.prep("SELECT * FROM items WHERE device = ? AND ext_id = 'n7'").get(A.store.deviceId);
  assert.equal(one.title, "Note 7");
  assert.equal(JSON.parse(one.meta).i, 7);
  assert.equal(one.people, "Ann");
  const onA = A.store.prep("SELECT title FROM items WHERE device = ?").all(B.store.deviceId);
  assert.deepEqual(onA.map((r) => r.title), ["From B"]);

  // No echo: B serves only its own rows, so A pulling again gets nothing new.
  assert.equal(await A.peers.pull(B.store.deviceId), 0);
  assert.equal(A.store.prep("SELECT COUNT(*) n FROM items WHERE device = ?").get(A.store.deviceId).n, 1235);

  const st = await B.peers.status();
  assert.equal(st.peers.length, 1);
  assert.equal(st.peers[0].counts.notes, 1234);
  assert.equal(st.selfCounts.notes, 1);
  assert.equal(st.peers[0].pulled, 1234);
  assert.ok(st.peers[0].online);
});

test("updates and renames flow on the next pull", async () => {
  A.store.upsertItems("notes", [{ ...many[3], title: "Edited" }]);
  A.peers.rename("Studio");
  assert.equal(await B.peers.pull(A.store.deviceId), 1);
  assert.equal(B.store.prep("SELECT title FROM items WHERE device = ? AND ext_id = 'n3'").get(A.store.deviceId).title, "Edited");
  assert.equal(B.store.deviceName(A.store.deviceId), "Studio");
});

test("a source turned off on the peer is dropped here", async () => {
  B.store.upsertItems("files", [{ ext_id: "bf", kind: "file", title: "B file", body: "", ts: now }]);
  await A.peers.pull(B.store.deviceId);
  assert.equal(A.store.prep("SELECT COUNT(*) n FROM items WHERE device = ? AND source = 'files'").get(B.store.deviceId).n, 1);
  B.store.updateSource("files", { enabled: 0 });
  await A.peers.pull(B.store.deviceId);
  assert.equal(A.store.prep("SELECT COUNT(*) n FROM items WHERE device = ? AND source = 'files'").get(B.store.deviceId).n, 0);
});

test("items deleted on the peer are dropped here", async () => {
  const key = (st) => st.prep("SELECT COUNT(*) n FROM items WHERE device = ? AND ext_id = 'n5'").get(A.store.deviceId).n;
  assert.equal(key(B.store), 1);
  B.store.prep("UPDATE items SET updated_at = 1 WHERE device = ?").run(A.store.deviceId); // settled long ago
  A.store.prep("DELETE FROM items WHERE ext_id = 'n5'").run();
  await B.peers.pull(A.store.deviceId);
  assert.equal(key(B.store), 0);
  assert.ok(B.store.prep("SELECT COUNT(*) n FROM items WHERE device = ?").get(A.store.deviceId).n > 0, "the rest stay");
});

test("unpair with purge removes the peer on both sides", async () => {
  await B.peers.unpair(A.store.deviceId, { purge: true });
  assert.equal(B.store.prep("SELECT COUNT(*) n FROM items WHERE device = ?").get(A.store.deviceId).n, 0);
  await wait(200);
  assert.equal((await A.peers.status()).peers.length, 0);
  await assert.rejects(A.peers.pull(B.store.deviceId), /Not paired/);
});
