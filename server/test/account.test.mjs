// Optional account, local side: backup crypto, Keychain use, signed-out behavior, device sign-in,
// and code-free pairing between two Macs. The hosted service is replaced by an in-memory fake.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.OC_KEYCHAIN_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), "oc-kc-"));
process.env.OC_DEVICE_MODEL = "Mac mini";
const { openStore } = await import("../src/store.mjs");
const { createPeers } = await import("../src/peers.mjs");
const keychain = await import("../src/keychain.mjs");
const { createAccount, encrypt, decrypt, newKey, snapshotSettings, applySettings, seal, unseal, newPairKey } = await import("../src/account.mjs");

const BASE = "https://accounts.test";

/** In-memory stand-in for the Convex account service. Same routes, same shapes. */
function fakeService() {
  const db = { users: new Map(), sessions: new Map(), codes: new Map(), macs: new Map(), backups: new Map(), pairs: new Map() };
  const calls = [];
  const h = (s) => crypto.createHash("sha256").update(s).digest("hex");
  const rnd = () => crypto.randomBytes(16).toString("base64url");
  const res = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const svc = {
    db,
    calls,
    approve(userCode, email) {
      for (const c of db.codes.values()) if (c.userCode === userCode) Object.assign(c, { status: "approved", email });
      if (!db.users.has(email)) db.users.set(email, { email });
    },
    async fetch(url, init = {}) {
      const p = url.replace(BASE, "");
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push(`${init.method || "GET"} ${p}`);
      if (p === "/device/start") {
        const deviceCode = rnd(), userCode = "BCDF-GHJK";
        db.codes.set(h(deviceCode), { userCode, status: "pending", deviceName: body.deviceName });
        return res(200, { deviceCode, userCode, verifyUrl: `${BASE}/device?code=${userCode}`, interval: 3, expiresIn: 600 });
      }
      if (p === "/device/poll") {
        const c = db.codes.get(h(body.deviceCode || ""));
        if (!c) return res(200, { status: "expired" });
        if (c.status !== "approved") return res(200, { status: c.status });
        c.status = "used";
        const token = rnd();
        db.sessions.set(h(token), c.email);
        return res(200, { status: "approved", token, email: c.email });
      }
      const email = db.sessions.get(h((init.headers?.authorization || "").replace("Bearer ", "")));
      if (!email || !db.users.has(email)) return res(401, { error: "Signed out" });
      const macs = () => [...db.macs.values()].filter((m) => m.email === email);
      if (p === "/api/me")
        return res(200, {
          email,
          emailVerified: false,
          backup: db.backups.has(email) ? { updatedAt: db.backups.get(email).updatedAt } : null,
          macs: macs().map(({ deviceId, name, model, lastSeen }) => ({ deviceId, name, model, lastSeen })),
        });
      if (p === "/api/macs") return db.macs.set(`${email}:${body.deviceId}`, { ...body, email, lastSeen: Date.now() }), res(200, { ok: true });
      if (p === "/api/backup" && init.method === "PUT") return db.backups.set(email, { ciphertext: body.ciphertext, updatedAt: Date.now() }), res(200, { updatedAt: Date.now() });
      if (p === "/api/backup") return db.backups.has(email) ? res(200, db.backups.get(email)) : res(404, { error: "No backup yet" });
      if (p === "/api/signout") {
        for (const [k, v] of db.sessions) if (v === email && k === h(init.headers.authorization.replace("Bearer ", ""))) db.sessions.delete(k);
        return res(200, { ok: true });
      }
      if (p === "/api/delete") {
        db.users.delete(email);
        db.backups.delete(email);
        for (const [k, m] of db.macs) if (m.email === email) db.macs.delete(k);
        return res(200, { ok: true });
      }
      if (p === "/api/pair/request") {
        const id = rnd();
        db.pairs.set(id, { email, from: body.fromDeviceId, to: body.toDeviceId, status: "pending" });
        return res(200, { id });
      }
      if (p === "/api/pair/inbox") {
        const out = [];
        for (const [id, r] of db.pairs) if (r.email === email && r.to === body.deviceId && r.status === "pending") out.push({ id, fromDeviceId: r.from, publicKey: db.macs.get(`${email}:${r.from}`).publicKey });
        return res(200, { requests: out });
      }
      if (p === "/api/pair/respond") return (svc.lastSealed = body.sealed), Object.assign(db.pairs.get(body.id), { status: "sealed", sealed: body.sealed }), res(200, { ok: true });
      if (p === "/api/pair/result") {
        const r = db.pairs.get(body.id);
        if (!r) return res(200, { status: "gone" });
        if (r.status !== "sealed") return res(200, { status: "pending" });
        db.pairs.delete(body.id);
        return res(200, { status: "sealed", sealed: r.sealed, publicKey: db.macs.get(`${email}:${r.to}`).publicKey });
      }
      return res(404, { error: "not found" });
    },
  };
  return svc;
}

function memKeys() {
  const m = new Map();
  return { getSecret: (k) => m.get(k) ?? null, setSecret: (k, v) => m.set(k, v), deleteSecret: (k) => m.delete(k), m };
}

function mac(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-acct-"));
  process.env.OC_DEVICE_NAME = name;
  const store = openStore(dir);
  for (const s of ["notes", "messages", "files"]) store.source(s);
  return { dir, store, ...extra };
}

const stops = [];
after(async () => {
  for (const s of stops) await s();
});

test("backup crypto: round trip, wrong key and tampering fail", () => {
  const key = newKey();
  const blob = encrypt({ a: 1, s: "hi" }, key);
  assert.deepEqual(decrypt(blob, key), { a: 1, s: "hi" });
  assert.throws(() => decrypt(blob, newKey()));
  const raw = Buffer.from(blob, "base64url");
  raw[raw.length - 1] ^= 1;
  assert.throws(() => decrypt(raw.toString("base64url"), key));
  assert.ok(!blob.includes("hi"));
});

test("pair sealing: only the two Macs can open it, bound to the request id", () => {
  const a = newPairKey(), b = newPairKey(), eve = newPairKey();
  const s = seal({ code: "123456" }, b, a.x, "req1");
  assert.deepEqual(unseal(s, a, b.x, "req1"), { code: "123456" });
  assert.throws(() => unseal(s, eve, b.x, "req1"));
  assert.throws(() => unseal(s, a, b.x, "req2"));
});

test("settings snapshot holds settings only, never tokens, paths or items", () => {
  const A = mac("Snap A");
  A.store.setSetting("sync_interval_min", 60);
  A.store.updateSource("files", { enabled: 0, config: { folders: ["/Users/someone/Secret"] } });
  A.store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('ai_1', 'Claude', 'claude', 'tok_SECRET', 1)").run();
  A.store.upsertItems("notes", [{ ext_id: "n1", kind: "note", title: "Private title", body: "private body", ts: Date.now() }]);
  const snap = snapshotSettings(A.store);
  const text = JSON.stringify(snap);
  for (const bad of ["tok_SECRET", "/Users/", "Private title", "private body", "ai_1", A.dir]) assert.ok(!text.includes(bad), bad);
  assert.equal(snap.settings.syncIntervalMin, 60);
  assert.equal(snap.sources.files, false);
  assert.deepEqual(snap.ais, [{ name: "Claude", client: "claude" }]);

  const B = mac("Snap B");
  B.store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('ai_9', 'Claude', 'claude', 'other', 1)").run();
  const r = applySettings(B.store, snap);
  assert.equal(B.store.getSetting("sync_interval_min"), 60);
  assert.equal(B.store.source("files").enabled, 0);
  assert.equal(r.ais, 1);
  assert.deepEqual(r.missing, []);
});

test("signed out: status makes no network call and nothing is stored", async () => {
  const svc = fakeService();
  const A = mac("Out");
  const acct = createAccount({ store: A.store, base: BASE, fetch: svc.fetch, keys: memKeys(), pollMs: 0 });
  assert.deepEqual(await acct.status(), { signedIn: false, pending: null });
  assert.equal(svc.calls.length, 0);
  assert.equal(await acct.answerInbox(), 0);
  await assert.rejects(acct.backup(), (e) => e.status === 401);
  assert.equal(svc.calls.length, 0);
});

test("device sign-in, backup and restore, sign out, delete (real Keychain helper in test mode)", async () => {
  const svc = fakeService();
  const A = mac("Mac A");
  const opened = [];
  const events = [];
  const acct = createAccount({ store: A.store, base: BASE, fetch: svc.fetch, open: (u) => opened.push(u), emit: (e) => events.push(e), pollMs: 0 });

  const s = await acct.signIn();
  assert.equal(s.userCode, "BCDF-GHJK");
  assert.deepEqual(opened, [`${BASE}/device?code=BCDF-GHJK`]);
  assert.equal((await acct.poll()).status, "pending");
  svc.approve("BCDF-GHJK", "sam@example.com");
  assert.equal((await acct.poll()).status, "approved");

  // The session token is only in the Keychain, never in the data folder.
  const tok = keychain.getSecret("account:session");
  assert.ok(tok && tok.length > 10);
  assert.ok(fs.existsSync(path.join(process.env.OC_KEYCHAIN_DIR, "account_session")));
  const dataFiles = fs.readdirSync(A.dir).map((f) => fs.readFileSync(path.join(A.dir, f)).toString("latin1")).join("");
  assert.ok(!dataFiles.includes(tok));

  let st = await acct.status();
  assert.equal(st.signedIn, true);
  assert.equal(st.email, "sam@example.com");
  assert.equal(st.license, undefined);
  assert.deepEqual(st.macs.map((m) => [m.name, m.self]), [["Mac A", true]]);
  assert.ok(events.includes("account"));

  // Backup: ciphertext only on the server; first backup returns the recovery key once.
  A.store.setSetting("sync_interval_min", 240);
  const b1 = await acct.backup();
  assert.ok(b1.recoveryKey);
  const ct = svc.db.backups.get("sam@example.com").ciphertext;
  assert.ok(!Buffer.from(ct, "base64url").toString("latin1").includes("sync"));
  assert.equal((await acct.backup()).recoveryKey, undefined);
  A.store.setSetting("sync_interval_min", 5);
  await acct.restore();
  assert.equal(A.store.getSetting("sync_interval_min"), 240);

  // A second Mac on the same account needs the recovery key.
  const B = mac("Mac B");
  const keysB = memKeys();
  const acctB = createAccount({ store: B.store, base: BASE, fetch: svc.fetch, keys: keysB, open: () => {}, pollMs: 0 });
  await acctB.signIn();
  svc.approve("BCDF-GHJK", "sam@example.com");
  await acctB.poll();
  await assert.rejects(acctB.restore(), (e) => e.status === 409 && /recovery key/.test(e.message));
  await assert.rejects(acctB.restore({ recoveryKey: newKey() }), (e) => e.status === 409);
  await acctB.restore({ recoveryKey: b1.recoveryKey });
  assert.equal(B.store.getSetting("sync_interval_min"), 240);
  assert.equal(keysB.m.get("account:backup-key"), b1.recoveryKey);

  // Sign out on B removes its session secret; A stays signed in.
  await acctB.signOut();
  assert.equal(keysB.m.get("account:session"), undefined);
  assert.equal((await acctB.status()).signedIn, false);

  // Delete on A: server rows gone, Keychain secrets gone, still works signed out.
  await assert.rejects(acct.deleteAccount("nope"), (e) => e.status === 400);
  await acct.deleteAccount("delete");
  assert.equal(svc.db.users.size, 0);
  assert.equal(svc.db.backups.size, 0);
  assert.equal(keychain.getSecret("account:session"), null);
  assert.equal(keychain.getSecret("account:backup-key"), null);
  assert.ok(!fs.existsSync(path.join(process.env.OC_KEYCHAIN_DIR, "account_session")));
  assert.equal((await acct.status()).signedIn, false);
});

test("a revoked session signs the Mac out", async () => {
  const svc = fakeService();
  const A = mac("Revoked");
  const keys = memKeys();
  const acct = createAccount({ store: A.store, base: BASE, fetch: svc.fetch, keys, open: () => {}, pollMs: 0 });
  await acct.signIn();
  svc.approve("BCDF-GHJK", "r@example.com");
  await acct.poll();
  svc.db.sessions.clear();
  assert.equal((await acct.status()).signedIn, false);
  assert.equal(keys.m.has("account:session"), false);
});

test("unreachable service: signed-in status falls back, nothing throws", async () => {
  const A = mac("Offline");
  const keys = memKeys();
  keys.setSecret("account:session", "tok");
  A.store.setSetting("account_email", "o@example.com");
  const acct = createAccount({ store: A.store, base: BASE, fetch: async () => { throw new Error("offline"); }, keys, pollMs: 0 });
  const st = await acct.status();
  assert.equal(st.signedIn, true);
  assert.equal(st.offline, true);
  assert.equal(st.email, "o@example.com");
});

test("two Macs on one account pair without a code; the server only relays ciphertext", async () => {
  const svc = fakeService();
  const peersOpts = { port: 0, host: "127.0.0.1", allowAnyRemote: true, settleMs: 0, pairPullDelay: 50, pullEvery: 1e9, tailscale: { ip: async () => "127.0.0.1", status: async () => null } };
  const mk = (name) => {
    const m = mac(name);
    m.peers = createPeers(m.store, { dir: m.dir, ...peersOpts });
    m.keys = memKeys();
    m.acct = createAccount({ store: m.store, peers: m.peers, base: BASE, fetch: svc.fetch, keys: m.keys, open: () => {}, pollMs: 0, pairPollMs: 20 });
    stops.push(() => m.peers.stop());
    return m;
  };
  const A = mk("Pair A"), B = mk("Pair B");
  await A.peers.ensureListener();
  await B.peers.ensureListener();
  for (const m of [A, B]) {
    await m.acct.signIn();
    svc.approve("BCDF-GHJK", "p@example.com");
    await m.acct.poll();
  }
  assert.equal((await A.acct.status()).macs.length, 2);
  await assert.rejects(A.acct.pair(A.store.device.id), (e) => e.status === 400);

  await A.acct.pair(B.store.device.id);
  assert.equal(await B.acct.answerInbox(), 1);
  // The relay saw only ciphertext: no sync URL, no device id inside.
  const relayed = Buffer.from(svc.lastSealed, "base64url").toString("latin1");
  assert.ok(!relayed.includes("127.0.0.1") && !relayed.includes(B.store.device.id));
  for (let i = 0; i < 100 && !(await A.acct.status()).macs.find((m) => m.deviceId === B.store.device.id)?.paired; i++) await new Promise((r) => setTimeout(r, 30));
  const st = await A.acct.status();
  const b = st.macs.find((m) => m.deviceId === B.store.device.id);
  assert.equal(b.paired, true, JSON.stringify(b));
  assert.equal(b.pairing.status, "done");
  // Both sides hold the shared peer token now.
  assert.ok((await B.peers.status({ discover: false })).peers.some((p) => p.id === A.store.device.id));
});
