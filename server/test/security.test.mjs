// Security: Host/Origin guard, UI token, token hashing + migration, rate limits, wipe that
// leaves nothing in the file, file modes, log redaction, static path traversal, no AI provider calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Never touch the real login Keychain from tests.
process.env.OC_KEYCHAIN_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), "oc-kc-"));

const { openStore } = await import("../src/store.mjs");
const { createPolicy } = await import("../src/policy.mjs");
const { createMcp } = await import("../src/mcp.mjs");
const { createPeers } = await import("../src/peers.mjs");
const { getSecret, setSecret } = await import("../src/keychain.mjs");
const { migrateSecrets, mcpKey, peerKey, LEGACY_AI_KEY } = await import("../src/secrets.mjs");
const sec = await import("../src/security.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const mode = (p) => fs.statSync(p).mode & 0o777;

/* ------------------------------------------------------- Host / Origin guard */

test("Host must be our loopback host and port", () => {
  const req = (host, extra = {}) => ({ method: "GET", url: "/api/state", headers: { host, ...extra } });
  assert.equal(sec.checkRequest(req("127.0.0.1:47615"), { port: 47615 }), null);
  assert.equal(sec.checkRequest(req("localhost:47615"), { port: 47615 }), null);
  for (const h of ["evil.com", "evil.com:47615", "127.0.0.1", "127.0.0.1:80", "localhost:5173", "", "127.0.0.1.nip.io:47615"])
    assert.equal(sec.checkRequest(req(h), { port: 47615 })?.status, 403, h);
  assert.equal(sec.checkRequest(req("localhost:5173"), { port: 47615, dev: true }), null);
});

test("cross-origin and cross-site requests to /api are refused", () => {
  const r = (method, url, headers) => sec.checkRequest({ method, url, headers: { host: "127.0.0.1:47615", ...headers } }, { port: 47615 });
  assert.equal(r("POST", "/api/wipe", { origin: "http://127.0.0.1:47615" }), null);
  assert.equal(r("POST", "/api/wipe", {}), null); // native app and curl send no Origin
  assert.equal(r("POST", "/api/wipe", { origin: "https://evil.com" })?.status, 403);
  assert.equal(r("POST", "/api/wipe", { origin: "null" })?.status, 403);
  assert.equal(r("GET", "/api/state", { origin: "http://127.0.0.1:8080" })?.status, 403);
  assert.equal(r("GET", "/api/state", { "sec-fetch-site": "cross-site" })?.status, 403); // no-cors GET, <img>
  assert.equal(r("GET", "/api/events", { "sec-fetch-site": "same-site" })?.status, 403);
  assert.equal(r("GET", "/api/state", { "sec-fetch-site": "same-origin" }), null);
  assert.equal(r("GET", "/api/state", { origin: "http://localhost:5173" })?.status, 403);
  assert.equal(sec.checkRequest({ method: "GET", url: "/api/state", headers: { host: "localhost:5173", origin: "http://localhost:5173" } }, { port: 47615, dev: true }), null);
});

test("browsers can't reach /mcp at all", () => {
  const r = (headers) => sec.checkRequest({ method: "POST", url: "/mcp/oc_x", headers: { host: "127.0.0.1:47615", ...headers } }, { port: 47615 });
  assert.equal(r({}), null); // Claude Code / the stdio bridge send no Origin
  assert.equal(r({ origin: "http://127.0.0.1:47615" })?.status, 403);
  assert.equal(r({ origin: "https://evil.com" })?.status, 403);
  assert.equal(r({ "sec-fetch-site": "cross-site" })?.status, 403);
});

test("static files can't escape the web folder", () => {
  const web = "/srv/app/dist";
  assert.equal(sec.staticFile(web, "/assets/a.js"), "/srv/app/dist/assets/a.js");
  for (const p of ["/../package.json", "/%2e%2e/%2e%2e/etc/passwd", "/..%2f..%2fetc/passwd", "/%00", "/%E0%A4%A"]) {
    const f = sec.staticFile(web, p);
    assert.ok(f === null || f.startsWith(web + path.sep), `${p} -> ${f}`);
  }
  assert.ok(!sec.staticFile("/srv/app/dist", "/../dist-evil/x")?.startsWith("/srv/app/dist-evil"));
});

/* ----------------------------------------------------- tokens and migration */

test("token hashing and constant-time match", () => {
  const t = "oc_abc123";
  const h = sec.hashToken(t);
  assert.match(h, /^sha256:[0-9a-f]{64}$/);
  assert.ok(sec.tokenMatches(t, h));
  assert.ok(sec.tokenMatches(t, t)); // legacy plaintext rows still compare in constant time
  assert.ok(!sec.tokenMatches("oc_abc12", h));
  assert.ok(!sec.tokenMatches("", h));
  assert.ok(!sec.tokenMatches(t, null));
  assert.ok(!sec.safeEqual("a", "ab")); // different lengths never throw
  assert.ok(sec.safeEqual("same", "same"));
  const rows = [{ id: 1, token: sec.hashToken("x") }, { id: 2, token: h }];
  assert.equal(sec.findByToken(rows, t).id, 2);
  assert.equal(sec.findByToken(rows, "nope"), null);
});

test("migration hashes existing AI tokens in place and the old URL keeps working", async () => {
  const dir = tmp("oc-sec-");
  const store = openStore(dir);
  const now = Date.now();
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('claude-1', 'Claude', 'claude', 'oc_LEGACYTOKEN123', ?)").run(now);
  store.prep("INSERT INTO devices(id, name, self, url, token, paired_at) VALUES('dev_abcdef', 'Peer', 0, 'http://100.64.0.2:47616', 'PEERTOKENLEGACY', ?)").run(now);

  const out = migrateSecrets(store, { dataDir: dir });
  assert.deepEqual(out, { ais: 1, peers: 1, legacy: false });
  const ai = store.prep("SELECT * FROM ais WHERE id = 'claude-1'").get();
  assert.equal(ai.token, sec.hashToken("oc_LEGACYTOKEN123"));
  assert.equal(getSecret(mcpKey("claude-1")), "oc_LEGACYTOKEN123");
  assert.equal(store.prep("SELECT token FROM devices WHERE id = 'dev_abcdef'").get().token, sec.hashToken("PEERTOKENLEGACY"));
  assert.equal(getSecret(peerKey("dev_abcdef")), "PEERTOKENLEGACY");
  // Running it again changes nothing.
  assert.deepEqual(migrateSecrets(store, { dataDir: dir }), { ais: 0, peers: 0, legacy: false });
  // No plaintext token left anywhere in the database file.
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
  const bytes = fs.readFileSync(path.join(dir, "context.db")).toString("latin1");
  assert.ok(!bytes.includes("oc_LEGACYTOKEN123") && !bytes.includes("PEERTOKENLEGACY"));

  // The paired Claude's old URL still authenticates.
  const mcp = createMcp(store, createPolicy(store, { ask: async () => ({ text: "" }) }));
  const res = () => ({ status: 0, body: "", headers: {}, writeHead(s) { this.status = s; return this; }, end(b) { this.body = b || ""; } });
  const ok = res();
  await mcp.handle({ method: "POST", headers: {} }, ok, "oc_LEGACYTOKEN123", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
  assert.equal(ok.status, 200);
  const hashAsToken = res();
  await mcp.handle({ method: "POST", headers: {} }, hashAsToken, ai.token, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
  assert.equal(hashAsToken.status, 401); // the stored hash is not itself a credential
});

test("two Macs keep syncing when only one has migrated its peer token", async () => {
  const mk = (name) => {
    const dir = tmp("oc-sec-peer-");
    process.env.OC_DEVICE_NAME = name;
    const store = openStore(dir);
    store.source("notes");
    const peers = createPeers(store, { dir, port: 0, host: "127.0.0.1", allowAnyRemote: true, settleMs: 0, pairPullDelay: 1e9, pullEvery: 1e9, reconcileMs: 1e9, tailscale: { ip: async () => "127.0.0.1", status: async () => null } });
    return { dir, store, peers };
  };
  const A = mk("Old A"), B = mk("New B");
  await A.peers.ensureListener();
  await B.peers.ensureListener();
  try {
    // Pair the way the old version did: the same plaintext token on both sides.
    const shared = "legacy-shared-token-value-0123456789";
    const put = (s, other, url) =>
      s.prep("INSERT INTO devices(id, name, self, url, token, paired_at) VALUES(?, 'Peer', 0, ?, ?, ?)").run(other.store.deviceId, url, shared, Date.now());
    put(A.store, B, B.peers.url());
    put(B.store, A, A.peers.url());
    for (const x of [A, B]) x.store.updateSource("notes", { enabled: 1 });
    A.store.upsertItems("notes", [{ ext_id: "a1", kind: "note", title: "From A", body: "a", ts: Date.now() }]);
    B.store.upsertItems("notes", [{ ext_id: "b1", kind: "note", title: "From B", body: "b", ts: Date.now() }]);
    migrateSecrets(B.store, {}); // only B upgraded
    assert.ok(sec.isHashed(B.store.prep("SELECT token FROM devices WHERE id = ?").get(A.store.deviceId).token));
    assert.equal(await B.peers.pull(A.store.deviceId), 1); // B (hashed, Keychain) -> A (plaintext)
    assert.equal(await A.peers.pull(B.store.deviceId), 1); // A (plaintext) -> B checks the hash
  } finally {
    await A.peers.stop();
    await B.peers.stop();
  }
});

/* ------------------------------------------------------------- rate limits */

test("limiter counts per key and window", () => {
  const l = sec.createLimiter({ max: 3, windowMs: 1000 });
  assert.ok(l.hit("a", 0) && l.hit("a", 1) && l.hit("a", 2));
  assert.ok(!l.hit("a", 3));
  assert.ok(l.over("a", 4));
  assert.ok(l.hit("b", 5)); // other keys are unaffected
  assert.ok(l.hit("a", 1001)); // a new window
});

test("pairing locks out after wrong codes and too many attempts", async () => {
  const dir = tmp("oc-sec-pair-");
  const store = openStore(dir);
  const peers = createPeers(store, { dir, port: 0, host: "127.0.0.1", allowAnyRemote: true, pairLimit: 6, authFailLimit: 3, pullEvery: 1e9, tailscale: { ip: async () => "127.0.0.1", status: async () => null } });
  await peers.ensureListener();
  try {
    const post = (body) => fetch(peers.url() + "/sync/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const { code } = peers.newCode();
    const bad = code === "000000" ? "111111" : "000000";
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await post({ code: bad, device: {} })).status);
    assert.deepEqual(statuses, [403, 403, 403, 403, 403]);
    // The code burned after 5 wrong tries: even the right one fails now.
    assert.match((await (await post({ code, device: {} })).json()).error, /No pairing code/);
    // Seventh attempt from this IP in the window: rate limited before the code is even checked.
    peers.newCode();
    assert.equal((await post({ code: bad, device: {} })).status, 429);
    // Wrong sync tokens per IP.
    const tries = [];
    for (let i = 0; i < 4; i++) tries.push((await fetch(peers.url() + "/sync/items", { headers: { authorization: `Bearer wrong${i}` } })).status);
    assert.deepEqual(tries, [401, 401, 401, 429]);
  } finally {
    await peers.stop();
  }
});

test("MCP: wrong tokens get 429 per IP, a valid token is throttled per minute", async () => {
  const store = openStore(tmp("oc-sec-mcp-"));
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('a1', 'A', 'claude', ?, ?)").run(sec.hashToken("oc_good"), Date.now());
  const mcp = createMcp(store, createPolicy(store, { ask: async () => ({ text: "" }) }), { limits: { perToken: 3, failures: 2 } });
  const call = async (tok) => {
    const res = { status: 0, writeHead(s) { this.status = s; return this; }, end() {} };
    await mcp.handle({ method: "POST", headers: {}, socket: { remoteAddress: "127.0.0.1" } }, res, tok, '{"jsonrpc":"2.0","id":1,"method":"ping"}');
    return res.status;
  };
  assert.deepEqual([await call("x1"), await call("x2"), await call("x3")], [401, 401, 429]);
  assert.deepEqual([await call("oc_good"), await call("oc_good"), await call("oc_good"), await call("oc_good")], [200, 200, 200, 429]);
});

/* ------------------------------------------------------------------- wipe */

test("wipe leaves no item text in the database file", () => {
  const dir = tmp("oc-sec-wipe-");
  const store = openStore(dir);
  const MARK = "ZEBRAQUOKKA";
  const items = Array.from({ length: 400 }, (_, i) => ({ ext_id: `m${i}`, kind: "msg", title: `${MARK} title ${i}`, body: `${MARK} body ${i} `.repeat(40), ts: Date.now() - i, people: [`${MARK}person`] }));
  store.upsertItems("imessage", items);
  store.logActivity({ ai_id: "a", tool: "search", query: `${MARK} query`, result: "1 item" });
  store.cacheSet(`transcript:${MARK}`, `${MARK} cached transcript`);
  store.prep("INSERT INTO sync_log(ts, source, error) VALUES(?, 'imessage', ?)").run(Date.now(), `${MARK} error`);
  store.updateSource("imessage", { cursor: JSON.stringify({ at: MARK }) });
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  const file = path.join(dir, "context.db");
  const has = () => [file, file + "-wal"].some((f) => fs.existsSync(f) && fs.readFileSync(f).toString("latin1").toLowerCase().includes(MARK.toLowerCase()));
  assert.ok(has(), "marker present before the wipe");

  store.wipe();
  assert.equal(store.prep("SELECT COUNT(*) n FROM items").get().n, 0);
  assert.equal(store.search(MARK).length, 0);
  assert.equal(store.prep("SELECT COUNT(*) n FROM activity").get().n, 0);
  assert.equal(store.prep("SELECT COUNT(*) n FROM cache").get().n, 0);
  assert.equal(store.source("imessage").cursor, null);
  assert.equal(fs.statSync(file + "-wal").size, 0, "WAL truncated");
  store.db.close();
  assert.ok(!has(), "no marker left in the db or WAL bytes");
});

test("wipe all also removes AIs, peers, source settings", () => {
  const store = openStore(tmp("oc-sec-wipeall-"));
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('a1', 'A', 'claude', 'h', 1)").run();
  store.prep("INSERT INTO access(ai_id, source, level) VALUES('a1', 'notes', 'full')").run();
  store.prep("INSERT INTO devices(id, name, self, token) VALUES('dev_peer01', 'P', 0, 'h')").run();
  store.updateSource("files", { config: { folders: ["/Users/x/Secret"] } });
  store.wipe({ all: true });
  assert.equal(store.prep("SELECT COUNT(*) n FROM ais").get().n, 0);
  assert.equal(store.prep("SELECT COUNT(*) n FROM access").get().n, 0);
  assert.equal(store.prep("SELECT COUNT(*) n FROM devices WHERE self = 0").get().n, 0);
  assert.equal(store.prep("SELECT COUNT(*) n FROM devices WHERE self = 1").get().n, 1);
  assert.deepEqual(store.source("files").config, {});
  assert.equal(store.source("files").enabled, 0);
});

/* ----------------------------------------------------- file modes and logs */

test("hardenFiles makes the data folder 0700 and files in it 0600", () => {
  const dir = tmp("oc-sec-modes-");
  fs.chmodSync(dir, 0o755);
  for (const f of ["context.db", "context.db-wal", "context.db-shm", "ui.token"]) fs.writeFileSync(path.join(dir, f), "x", { mode: 0o644 });
  sec.hardenFiles(dir);
  assert.equal(mode(dir), 0o700);
  for (const f of fs.readdirSync(dir)) assert.equal(mode(path.join(dir, f)), 0o600, f);
});

test("redact strips tokens, keys, MCP URLs and emails", () => {
  const line = sec.redact(
    "GET http://127.0.0.1:47615/mcp/oc_AbCdEf0123456789xyz failed for sam@example.com, key sk-proj-abcdefghij0123456789, Authorization: Bearer abc.def-123",
  );
  assert.doesNotMatch(line, /oc_AbCdEf|sam@example\.com|sk-proj-abcdef|abc\.def-123/);
  assert.match(line, /\/mcp\/\[token\]/);
  assert.match(line, /\[email\]/);
});

/* ------------------------------------------------- nothing goes to an AI provider */

test("a switched-off source never reaches any AI: no bodies, titles or counts", async () => {
  const store = openStore(tmp("oc-sec-off-"));
  store.upsertItems("notes", [{ ext_id: "EXTID-777", kind: "note", title: "TITLESECRET dentist", body: "BODYSECRET teeth", ts: Date.now(), people: ["PERSONSECRET"] }]);
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('s', 'S', 'claudecode', 'h', 1)").run();
  store.updateSource("notes", { enabled: 0 });
  const policy = createPolicy(store);
  const ai = store.prep("SELECT * FROM ais WHERE id = 's'").get();
  for (const out of [
    (await policy.search(ai, { query: "dentist" })).content[0].text,
    (await policy.recent(ai, { source: "notes" })).content[0].text,
    (await policy.get(ai, { id: store.prep("SELECT id FROM items").get().id })).content[0].text,
    policy.listSources(ai).content[0].text,
  ])
    for (const leak of ["BODYSECRET", "TITLESECRET", "PERSONSECRET", "EXTID-777"]) assert.ok(!out.includes(leak), leak);
});

test("the daemon makes no network call to any AI provider", () => {
  const src = path.join(here, "../src");
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".mjs"));
  for (const f of files) {
    const code = fs.readFileSync(path.join(src, f), "utf8");
    assert.doesNotMatch(code, /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis|OPENAI_KEY|ANTHROPIC_API_KEY/, f);
  }
  assert.ok(!fs.existsSync(path.join(src, "astra.mjs")));
});

test("legacy AI key, ledger and cached answers are removed on start", () => {
  const dir = tmp("oc-sec-legacy-");
  const store = openStore(dir);
  setSecret(LEGACY_AI_KEY, "sk-test-0123456789abcdefghij"); // made up, gitleaks:allow
  fs.writeFileSync(path.join(dir, "astra.key"), "sk-test-0123456789abcdefghij\n", { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "astra-ledger.json"), "{}", { mode: 0o600 });
  store.cacheSet("astra:abc", "an old answer");
  store.cacheSet("transcript:voicememo:1", "kept");
  store.setSetting("astra_enabled", true);
  const out = migrateSecrets(store, { dataDir: dir });
  assert.equal(out.legacy, true);
  assert.equal(getSecret(LEGACY_AI_KEY), null);
  for (const f of ["astra.key", "astra-ledger.json"]) assert.ok(!fs.existsSync(path.join(dir, f)), f);
  assert.equal(store.cacheGet("astra:abc"), null);
  assert.equal(store.cacheGet("transcript:voicememo:1"), "kept");
  assert.equal(store.getSetting("astra_enabled", "gone"), "gone");
  assert.equal(migrateSecrets(store, { dataDir: dir }).legacy, false);
});

/* ------------------------------------------------ the real server, end to end */

const PORT = 47000 + Math.floor(Math.random() * 500);
const DATA = tmp("oc-sec-daemon-");
const LOGS = [];
const daemon = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(here, "../src/main.mjs")], {
  env: { ...process.env, OC_PORT: String(PORT), OC_DATA_DIR: DATA, OC_NO_SYNC: "1", OC_PUBLIC_PORT: String(PORT + 1000), OC_SYNC_PORT: "0", OC_SYNC_HOST: "127.0.0.1", OC_WEB_DIR: tmp("oc-sec-web-") },
  stdio: ["ignore", "pipe", "pipe"],
});
daemon.stdout.on("data", (d) => LOGS.push(String(d)));
daemon.stderr.on("data", (d) => LOGS.push(String(d)));
after(() => daemon.kill());
const B = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 100 && !(await fetch(B + "/api/health").then((r) => r.ok).catch(() => false)); i++) await new Promise((r) => setTimeout(r, 100));
const UI = fs.readFileSync(path.join(DATA, "ui.token"), "utf8").trim();
const H = { authorization: `Bearer ${UI}` };

test("daemon: the REST API needs the UI token, AI tokens don't open it", async () => {
  assert.equal((await fetch(B + "/api/health")).status, 200);
  assert.equal((await fetch(B + "/api/state")).status, 401);
  assert.equal((await fetch(B + "/api/events")).status, 401);
  assert.equal((await fetch(B + "/api/state", { headers: H })).status, 200);
  assert.equal((await fetch(B + "/api/state", { headers: { cookie: `oc_ui=${UI}` } })).status, 200);
  const made = await (await fetch(B + "/api/ais", { method: "POST", headers: { ...H, "content-type": "application/json" }, body: '{"client":"claude"}' })).json();
  const token = made.setup.url.split("/mcp/")[1];
  assert.match(token, /^oc_/);
  assert.equal((await fetch(B + "/api/state", { headers: { authorization: `Bearer ${token}` } })).status, 401);
  // The setup link survives (token in the Keychain), the database only has the hash.
  const again = await (await fetch(B + `/api/ais/${made.ai.id}/setup`, { headers: H })).json();
  assert.equal(again.setup.url, made.setup.url);
  const ping = await fetch(B + `/mcp/${token}`, { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_sources"}}' });
  assert.equal(ping.status, 200);
  // Rotation kills the old URL.
  await fetch(B + `/api/ais/${made.ai.id}`, { method: "POST", headers: H, body: '{"rotate":true}' });
  assert.equal((await fetch(B + `/mcp/${token}`, { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })).status, 401);
  // The token never reaches the logs.
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!LOGS.join("").includes(token));
  assert.ok(!LOGS.join("").includes(UI));
});

test("daemon: Host, Origin and body size are enforced on the wire", async () => {
  const http = await import("node:http");
  const raw = (opts, body) =>
    new Promise((resolve) => {
      const r = http.request({ host: "127.0.0.1", port: PORT, ...opts }, (res) => (res.resume(), resolve(res.statusCode)));
      r.on("error", () => resolve(0));
      r.end(body);
    });
  assert.equal(await raw({ path: "/api/health", headers: { host: "attacker.example:" + PORT } }), 403);
  assert.equal(await raw({ path: "/api/wipe", method: "POST", headers: { ...H, origin: "https://evil.example" } }, '{"confirm":"wipe"}'), 403);
  assert.equal(await raw({ path: "/mcp/x", method: "POST", headers: { origin: B } }, "{}"), 403);
  assert.equal(await raw({ path: "/api/sync", method: "POST", headers: H }, "x".repeat(2 << 20)), 413);
  assert.equal(await raw({ path: "/api/settings", method: "PUT", headers: H }, "{not json"), 400);
});

test("daemon: data folder 0700, database and token files 0600", () => {
  assert.equal(mode(DATA), 0o700);
  for (const f of fs.readdirSync(DATA)) assert.equal(mode(path.join(DATA, f)), 0o600, f);
});

test("daemon: diagnostics hold no paths, device names, tokens or item text", async () => {
  const r = await fetch(B + "/api/diagnostics", { headers: H });
  assert.equal(r.status, 200);
  const body = await r.text();
  const d = JSON.parse(body);
  assert.ok(d.app && Array.isArray(d.sources) && d.sources.length > 5);
  for (const x of d.sources) assert.ok(x.error === null || ["permission", "not_found", "timeout", "busy", "failed"].includes(x.error), x.error);
  const device = JSON.parse(fs.readFileSync(path.join(DATA, "device.json"), "utf8"));
  for (const leak of [DATA, os.homedir(), UI, device.name, device.id].filter(Boolean)) assert.ok(!body.includes(leak), leak);
  assert.equal((await fetch(B + "/api/diagnostics")).status, 401);
});
