// The web connector: sign-in (register, PKCE, tokens, refresh, revoke), the owner's code, what the
// public port serves and doesn't, and that a web AI reads only the sources picked for it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/store.mjs";
import { createPolicy } from "../src/policy.mjs";
import { createGraph } from "../src/graph.mjs";
import { createMcp } from "../src/mcp.mjs";
import { clientIp, createPublic } from "../src/public.mjs";
import { redact } from "../src/security.mjs";

const HOST = "mac.example.ts.net";
const SITE = `https://${HOST}/one-context`;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
const PORT = 48600 + Math.floor(Math.random() * 300);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-oauth-"));
const store = openStore(dir);
let clock = Date.now();
const real = Date.now();
const policy = createPolicy(store);
const graph = createGraph(store, { dataDir: dir });
const mcp = createMcp(store, policy, { graph });
const big = { register: 1e4, pages: 1e4, approve: 1e4, token: 1e4, mcp: 1e4 };
const pub = createPublic({ store, policy, mcp, port: PORT, limits: big, now: () => clock });
store.setSetting("public_url", SITE);
pub.apply();
after(() => pub.stop());

for (const id of ["calendar", "notes", "imessage", "health", "location"]) store.updateSource(id, { enabled: 1, state: "available" });
for (const [source, title] of [["calendar", "Dentist visit"], ["notes", "Dentist notes"], ["imessage", "Dentist chat"]])
  store.upsertItems(source, [{ ext_id: "1", kind: "x", title, body: `BODY-${source} about the dentist`, people: "Rohan Test", ts: real - 3600e3 }]);
store.upsertItems("notes", [{ ext_id: "long", kind: "note", title: "Long one", body: "word ".repeat(9000), ts: real - 7200e3 }]);
const idOf = (source) => store.prep("SELECT id FROM items WHERE source = ? AND ext_id = '1'").get(source).id;

/** One request to the public port, as the tunnel would send it. */
function ask(method, p, { headers = {}, body } = {}, port = PORT) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers: { host: HOST, ...headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const form = (p, o, headers = {}) => ask("POST", p, { headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(o).toString() });
const postJson = (p, o, headers = {}) => ask("POST", p, { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(o) });
const pkce = () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
};
const register = async (uri = CLAUDE, name = "Claude") => (await postJson("/one-context/register", { client_name: name, redirect_uris: [uri] })).json();
const authQuery = (client, challenge, uri = CLAUDE, more = {}) => ({ response_type: "code", client_id: client.client_id, redirect_uri: uri, state: "st&<1>", code_challenge: challenge, code_challenge_method: "S256", resource: `${SITE}/mcp`, scope: "memory:read", ...more });
const ticketIn = (html) => /name="ticket" value="([^"]+)"/.exec(html)?.[1];

/** The whole sign-in up to the code. */
async function approve({ uri = CLAUDE, sources = ["calendar", "notes"], client, name } = {}) {
  client ||= await register(uri, name);
  const { verifier, challenge } = pkce();
  const { code: owner } = pub.oauth.newOwnerCode();
  const picked = await form("/one-context/authorize", { ...authQuery(client, challenge, uri), code: owner });
  const body = new URLSearchParams([["ticket", ticketIn(picked.text)], ...sources.map((s) => ["sources", s])]).toString();
  const back = await ask("POST", "/one-context/consent", { headers: { "content-type": "application/x-www-form-urlencoded", origin: `https://${HOST}` }, body });
  assert.equal(back.status, 303);
  const to = new URL(back.headers.location);
  return { client, verifier, to, code: to.searchParams.get("code"), uri };
}
const trade = (a, more = {}) => form("/one-context/token", { grant_type: "authorization_code", code: a.code, client_id: a.client.client_id, redirect_uri: a.uri, code_verifier: a.verifier, resource: `${SITE}/mcp`, ...more });
const signIn = async (o) => {
  const a = await approve(o);
  return { ...a, ...(await trade(a)).json() };
};
const refresh = (t, client, more = {}) => form("/one-context/token", { grant_type: "refresh_token", refresh_token: t, client_id: client.client_id, ...more });
const rpc = (token, method, params = {}) => postJson("/one-context/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: `Bearer ${token}` });
const tool = async (token, name, args = {}) => (await rpc(token, "tools/call", { name, arguments: args })).json().result;

/* ------------------------------------------------------------- discovery */

test("no token: 401 that points at the metadata, and the metadata adds up", async () => {
  for (const m of ["POST", "GET"]) {
    const r = await ask(m, "/one-context/mcp");
    assert.equal(r.status, 401);
    assert.match(r.headers["www-authenticate"], /^Bearer resource_metadata="https:\/\/mac\.example\.ts\.net\/\.well-known\/oauth-protected-resource\/one-context\/mcp"/);
  }
  const prm = (await ask("GET", "/.well-known/oauth-protected-resource/one-context/mcp")).json();
  assert.equal(prm.resource, `${SITE}/mcp`);
  assert.deepEqual(prm.authorization_servers, [SITE]);
  for (const p of ["/.well-known/oauth-authorization-server/one-context", "/.well-known/openid-configuration/one-context", "/one-context/.well-known/oauth-authorization-server"]) {
    const r = await ask("GET", p);
    const as = r.json();
    assert.equal(as.issuer, SITE);
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
    assert.ok(as.registration_endpoint && as.token_endpoint && as.authorization_endpoint);
    assert.equal(as.authorization_response_iss_parameter_supported, true);
    assert.equal(r.headers["access-control-allow-origin"], "*");
  }
});

test("the public port serves nothing else", async () => {
  for (const p of ["/", "/api/state", "/api/health", "/mcp/oc_x", "/one-context", "/one-context/", "/one-context/api/state", "/one-context/mcp/oc_x", "/one-context/../api/state", "/one-context/%2e%2e/api/state", "/.well-known/oauth-protected-resource", "/one-context/consent", "/index.html"])
    assert.equal((await ask("GET", p)).status, 404, p);
  // Another Host, the app's own included, gets nothing.
  for (const host of ["evil.com", `127.0.0.1:${PORT}`, `${HOST}.evil.com`]) assert.equal((await ask("GET", "/one-context/.well-known/oauth-authorization-server", { headers: { host } })).status, 404, host);
  assert.equal((await postJson("/one-context/mcp", {}, { origin: "https://evil.com" })).status, 403);
  assert.equal((await ask("POST", "/one-context/register", { headers: { "content-type": "application/json" }, body: "x".repeat(300_000) })).status, 413);
});

/* -------------------------------------------------------------- the flow */

test("register, authorize with PKCE, token, read, refresh, revoke", async () => {
  const s = await signIn();
  assert.equal(s.to.origin + s.to.pathname, CLAUDE);
  assert.equal(s.to.searchParams.get("state"), "st&<1>");
  assert.equal(s.to.searchParams.get("iss"), SITE);
  assert.equal(s.token_type, "Bearer");
  assert.equal(s.expires_in, 3600);
  const init = (await rpc(s.access_token, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "x" } })).json();
  assert.equal(init.result.serverInfo.name, "full-circle");
  const next = (await refresh(s.refresh_token, s.client)).json();
  assert.equal((await rpc(next.access_token, "ping")).status, 200);
  assert.equal((await form("/one-context/revoke", { token: next.refresh_token })).status, 200);
  for (const t of [s.access_token, next.access_token]) assert.equal((await rpc(t, "ping")).status, 401);
  assert.equal((await refresh(next.refresh_token, s.client)).json().error, "invalid_grant");
  assert.equal(store.prep("SELECT COUNT(*) n FROM ais WHERE remote = 1").get().n, 0);
});

test("a wrong verifier is refused and burns the code", async () => {
  const a = await approve();
  const bad = await trade(a, { code_verifier: pkce().verifier });
  assert.equal(bad.status, 400);
  assert.equal(bad.json().error, "invalid_grant");
  assert.equal((await trade(a)).json().error, "invalid_grant");
});

test("a code works once, for its own client and address, and for two minutes", async () => {
  const a = await approve();
  const got = (await trade(a)).json();
  assert.equal((await trade(a)).json().error, "invalid_grant");
  assert.equal((await rpc(got.access_token, "ping")).status, 401); // replay ends the sign-in
  const other = await register();
  assert.equal((await trade(await approve(), { client_id: other.client_id })).json().error, "invalid_grant");
  assert.equal((await trade(await approve(), { redirect_uri: "https://claude.com/api/mcp/auth_callback" })).json().error, "invalid_grant");
  assert.equal((await trade(await approve(), { resource: "https://other.example/mcp" })).json().error, "invalid_target");
  const late = await approve();
  clock += 121_000;
  assert.equal((await trade(late)).json().error, "invalid_grant");
});

test("expired access and refresh tokens are refused", async () => {
  const s = await signIn();
  clock += 3601_000;
  const r = await rpc(s.access_token, "ping");
  assert.equal(r.status, 401);
  assert.match(r.headers["www-authenticate"], /error="invalid_token"/);
  const n = (await refresh(s.refresh_token, s.client)).json();
  assert.equal((await rpc(n.access_token, "ping")).status, 200);
  clock += 31 * 864e5;
  assert.equal((await refresh(n.refresh_token, s.client)).json().error, "invalid_grant");
});

test("a used refresh token gets a minute's grace, then ends the whole sign-in", async () => {
  const s = await signIn();
  const a = (await refresh(s.refresh_token, s.client)).json();
  clock += 30_000;
  assert.ok((await refresh(s.refresh_token, s.client)).json().access_token);
  clock += 40_000;
  assert.equal((await refresh(s.refresh_token, s.client)).json().error, "invalid_grant");
  assert.equal((await rpc(a.access_token, "ping")).status, 401);
  assert.equal((await refresh(a.refresh_token, s.client)).json().error, "invalid_grant");
});

test("tokens and codes are stored as hashes, and logs hide them", async () => {
  const s = await signIn();
  const dump = JSON.stringify([store.prep("SELECT * FROM oauth_tokens").all(), store.prep("SELECT * FROM oauth_codes").all(), store.prep("SELECT * FROM ais").all()]);
  for (const t of [s.access_token, s.refresh_token, s.code]) {
    assert.ok(!dump.includes(t));
    assert.ok(!redact(`x ${t} y`).includes(t));
  }
});

/* ------------------------------------------------- who can ask and approve */

test("only Claude, ChatGPT and this computer's own apps can register", async () => {
  for (const uri of ["https://evil.com/cb", "https://claude.ai/api/mcp/auth_callback?x=1", "https://claude.ai.evil.com/api/mcp/auth_callback", "http://192.168.1.5/cb", "javascript:alert(1)", "https://chatgpt.com/connector/oauth/a/b", "http://user@localhost/cb"]) {
    const r = await postJson("/one-context/register", { redirect_uris: [CLAUDE, uri] });
    assert.equal(r.status, 400, uri);
    assert.equal(r.json().error, "invalid_redirect_uri");
  }
  for (const uri of [CLAUDE, CHATGPT, "https://chatgpt.com/connector/oauth/abc_123", "http://localhost:3118/callback", "http://127.0.0.1/callback"]) assert.ok((await register(uri)).client_id, uri);
});

test("the page never redirects to an unknown client or address", async () => {
  const c = await register();
  const { challenge } = pkce();
  for (const q of [authQuery({ client_id: "nope" }, challenge), authQuery(c, challenge, CHATGPT), authQuery(c, challenge, "https://evil.com/cb")]) {
    const r = await ask("GET", `/one-context/authorize?${new URLSearchParams(q)}`);
    assert.equal(r.status, 400);
    assert.equal(r.headers.location, undefined);
  }
  // Known app, bad request: the app hears about it, with iss.
  const r = await ask("GET", `/one-context/authorize?${new URLSearchParams(authQuery(c, challenge, CLAUDE, { code_challenge_method: "plain" }))}`);
  assert.equal(r.status, 303);
  const to = new URL(r.headers.location);
  assert.equal(to.searchParams.get("error"), "invalid_request");
  assert.equal(to.searchParams.get("iss"), SITE);
});

test("nobody gets past the page without the code from the Mac", async () => {
  const c = await register(CLAUDE, '"><script>alert(1)</script>');
  const q = authQuery(c, pkce().challenge);
  const page = await ask("GET", `/one-context/authorize?${new URLSearchParams(q)}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /\$\{|undefined|<script|Dentist|ticket|name="sources"/);
  assert.match(page.headers["content-security-policy"], /default-src 'none'.*frame-ancestors 'none'/);
  pub.oauth.useOwnerCode("x"); // none asked for yet
  assert.equal((await form("/one-context/authorize", { ...q, code: "0000 0000" })).status, 403);
  // A few wrong tries by a stranger don't cost the owner the code. Fifty do.
  const { code } = pub.oauth.newOwnerCode();
  const wrong = code === "1111 1111" ? "2222 2222" : "1111 1111";
  for (let i = 0; i < 5; i++) assert.equal((await form("/one-context/authorize", { ...q, code: wrong })).status, 403);
  assert.ok(ticketIn((await form("/one-context/authorize", { ...q, code })).text));
  const { code: again } = pub.oauth.newOwnerCode();
  for (let i = 0; i < 50; i++) pub.oauth.useOwnerCode(again === "1111 1111" ? "2222 2222" : "1111 1111");
  assert.equal(pub.oauth.useOwnerCode(again), false);
  assert.equal((await form("/one-context/authorize", { ...q, code: wrong })).status, 403);
  assert.equal((await form("/one-context/authorize", { ...q, code })).status, 403);
  // Ten minutes, one use.
  const old = pub.oauth.newOwnerCode().code;
  clock += 601_000;
  assert.equal((await form("/one-context/authorize", { ...q, code: old })).status, 403);
  const good = pub.oauth.newOwnerCode().code;
  assert.ok(ticketIn((await form("/one-context/authorize", { ...q, code: good })).text));
  assert.equal((await form("/one-context/authorize", { ...q, code: good })).status, 403);
  // A made-up ticket, and a form from another site.
  assert.equal((await form("/one-context/consent", { ticket: "oc_tk_nope", sources: "notes" })).status, 400);
  assert.equal((await form("/one-context/authorize", { ...q, code: good }, { origin: "https://evil.com" })).status, 403);
});

test("cancel tells the app, and private sources start off", async () => {
  const c = await register();
  const q = authQuery(c, pkce().challenge);
  const no = await form("/one-context/authorize", { ...q, cancel: "1", code: "" });
  assert.equal(new URL(no.headers.location).searchParams.get("error"), "access_denied");
  const pick = await form("/one-context/authorize", { ...q, code: pub.oauth.newOwnerCode().code });
  assert.match(pick.text, /value="notes" checked/);
  assert.match(pick.text, /value="health">/);
  const none = await form("/one-context/consent", { ticket: ticketIn(pick.text) });
  assert.equal(none.status, 400);
  assert.match(none.text, /at least one source/);
});

test("too many tries from one address are slowed, a good token never is", async () => {
  const port = PORT + 400;
  const s = await signIn();
  const tight = createPublic({ store, policy, mcp, port, limits: { register: 2, token: 2, mcp: 2, approve: 2, pages: 2 }, now: () => clock });
  tight.apply();
  after(() => tight.stop());
  await new Promise((r) => setTimeout(r, 50));
  const from = (ip) => ({ "x-forwarded-for": `9.9.9.9, ${ip}` });
  const many = async (n, fn) => {
    let last;
    for (let i = 0; i < n; i++) last = await fn();
    return last.status;
  };
  const bad = (ip) => ask("POST", "/one-context/mcp", { headers: { authorization: "Bearer oc_at_nope", ...from(ip) } }, port);
  assert.equal(await many(3, () => bad("1.1.1.1")), 429);
  assert.equal((await bad("2.2.2.2")).status, 401);
  assert.equal(await many(3, () => ask("POST", "/one-context/register", { headers: { "content-type": "application/json", ...from("1.1.1.1") }, body: "{}" }, port)), 429);
  const ok = await ask("POST", "/one-context/mcp", { headers: { authorization: `Bearer ${s.access_token}`, "content-type": "application/json", ...from("1.1.1.1") }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' }, port);
  assert.equal(ok.status, 200);
});

test("answers to one refresh token don't become two sign-ins", async () => {
  const s = await signIn();
  const again = (t) => refresh(t, s.client);
  const kids = [];
  for (let i = 0; i < 4; i++) kids.push((await again(s.refresh_token)).json());
  assert.equal((await again(s.refresh_token)).status, 400); // the first answer and three more
  const next = await again(kids[1].refresh_token);
  assert.equal(next.status, 200);
  assert.equal((await again(s.refresh_token)).status, 400); // it has our answer, so no more of them
  assert.equal((await rpc(next.json().access_token, "ping")).status, 200);
  assert.equal((await again(kids[0].refresh_token)).status, 400); // someone else holds this one
  assert.equal((await rpc(next.json().access_token, "ping")).status, 401);
});

test("the app hears who signed in, until that AI is gone", async () => {
  const s = await signIn();
  const { name, sources } = pub.oauth.lastSignIn();
  assert.deepEqual([name, sources], ["Claude on the web", 2]);
  pub.oauth.revoke(s.refresh_token);
  assert.equal(pub.oauth.lastSignIn(), null);
});

test("disconnect and off cancel sign-ins that are halfway", async () => {
  const half = await approve();
  const waiting = pub.oauth.newOwnerCode().code;
  pub.oauth.dropPending();
  assert.equal((await trade(half)).status, 400);
  assert.equal(pub.oauth.useOwnerCode(waiting), false);
});

test("strangers can't fill the list of clients or hold the port open", async () => {
  const kept = await signIn();
  const first = await register();
  for (let i = 0; i < 520; i++) pub.oauth.register({ redirect_uris: [CLAUDE] });
  assert.ok(store.prep("SELECT COUNT(*) n FROM oauth_clients").get().n <= 500);
  assert.ok(store.prep("SELECT 1 FROM oauth_clients WHERE id = ?").get(kept.client.client_id));
  assert.equal(store.prep("SELECT 1 FROM oauth_clients WHERE id = ?").get(first.client_id), undefined);

  // Bodies that never finish: eight from one address, then a no. Other addresses still get in.
  const held = [];
  const hang = (ip) =>
    new Promise((resolve) => {
      const req = http.request({ host: "127.0.0.1", port: PORT, method: "POST", path: "/one-context/token", headers: { host: HOST, "content-type": "application/json", "content-length": 50, "x-forwarded-for": ip } }, (res) => (res.resume(), resolve(res.statusCode)));
      req.on("error", () => resolve(0));
      req.write("{");
      held.push(req);
    });
  const slow = Array.from({ length: 8 }, () => hang("5.5.5.5"));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await hang("5.5.5.5"), 429);
  assert.equal((await postJson("/one-context/register", { redirect_uris: [CLAUDE] }, { "x-forwarded-for": "6.6.6.6" })).status, 201);
  assert.deepEqual([...new Set(await Promise.all(slow))], [408]);
  assert.equal((await postJson("/one-context/register", { redirect_uris: [CLAUDE] }, { "x-forwarded-for": "5.5.5.5" })).status, 201);
  for (const r of held) r.destroy();
});

test("an address is the last hop, and one IPv6 network is one address", () => {
  const ip = (x) => clientIp({ headers: { "x-forwarded-for": x } });
  assert.equal(ip("9.9.9.9, 1.2.3.4"), "1.2.3.4");
  assert.equal(ip("2001:db8:1:2:aaaa::1"), ip("2001:0db8:1:2:bbbb:1:2:3"));
  assert.notEqual(ip("2001:db8:1:2::1"), ip("2001:db8:1:3::1"));
  assert.equal(ip("2001:db8::1"), "2001:db8:0:0");
});

test("an app on a computer can't pass itself off as Claude", async () => {
  const uri = "http://localhost:3000/callback";
  const c = await register(uri, "Claude");
  const page = await ask("GET", `/one-context/authorize?${new URLSearchParams(authQuery(c, pkce().challenge, uri))}`);
  assert.match(page.text, /an app on this computer/);
  assert.match(page.text, /calls itself “Claude”/);
  await signIn({ uri, name: "Claude" });
  assert.ok(store.prep("SELECT 1 FROM ais WHERE name = 'App on a computer (Claude)'").get());
});

/* --------------------------------------------------- what a web AI can read */

test("hidden sources don't change what a web AI finds", async () => {
  // "zebra lunch": only a text has both words. One calendar item has one of them.
  store.upsertItems("imessage", [{ ext_id: "z", kind: "x", title: "zebra lunch", body: "", ts: real }]);
  store.upsertItems("calendar", [{ ext_id: "z", kind: "x", title: "zebra", body: "", ts: real }]);
  store.upsertItems("notes", [{ ext_id: "q", kind: "note", title: "quokka", body: "quokka", ts: real - 9e8 }]);
  store.upsertItems("imessage", Array.from({ length: 450 }, (_, i) => ({ ext_id: `q${i}`, kind: "x", title: "quokka quokka", body: `quokka ${i}`, ts: real - i })));
  const s = await signIn();
  const titles = async (query, more) => (await tool(s.access_token, "search", { query, ...more })).structuredContent.results.map((r) => r.title);
  assert.equal((await titles("zebra lunch")).length, 1); // the loose match, whether or not a text has both
  assert.equal((await titles("quokka")).length, 1); // 450 newer texts don't push it out
  assert.equal((await titles("quokka", { limit: -5 })).length, 1);
  store.prep("DELETE FROM items WHERE ext_id = 'z' OR ext_id LIKE 'q%'").run();
  const one = await tool(s.access_token, "recent", { source: "notes", n: -1 });
  assert.equal((one.content[0].text.match(/dentist|Long one/gi) || []).length > 0, true);
  // Off or not picked, a web AI is told the same.
  store.updateSource("health", { enabled: 0 });
  assert.match((await tool(s.access_token, "recent", { source: "health" })).content[0].text, /not shared/);
  store.updateSource("health", { enabled: 1 });
});

test("every tool keeps to the picked sources, and says so in the log", async () => {
  // Someone whose note comes from everything, texts included.
  const ent = (n, summary) => Number(store.prep("INSERT INTO kg_entities(type, name, key, summary, facts, areas, aliases, mentions, updated_at) VALUES('person', ?, ?, ?, '{\"role\":\"brother\"}', '[\"family\"]', 'Ro', 3, 1)").run(n, `person:${n.toLowerCase()}`, summary).lastInsertRowid);
  const a = ent("Rohan Test", "SECRET-NOTE from texts");
  const b = ent("Maya Test", "Another note");
  const saw = (e, source) => store.prep("INSERT INTO kg_mentions(entity_id, item_id, source, ts) VALUES(?, ?, ?, ?)").run(e, idOf(source), source, real);
  for (const src of ["calendar", "imessage"]) saw(a, src);
  saw(b, "imessage");
  saw(b, "calendar");
  store.prep("INSERT INTO kg_edges(src, dst, rel, weight) VALUES(?, ?, 'mentor', 5)").run(a, b);
  store.prep("INSERT INTO kg_edges(src, dst, rel, weight) VALUES(?, ?, 'family', 9)").run(graph.selfId(), a);
  store.prep("INSERT INTO kg_areas(id, summary, sources, updated_at) VALUES('family', '{\"text\":\"SECRET-AREA\"}', '[\"calendar\"]', 1)").run();

  const s = await signIn({ sources: ["calendar", "made-up"] });
  const hidden = /BODY-(notes|imessage)|Dentist (notes|chat)|SECRET|brother|mentor|"Ro"|Long one/;
  const calls = [
    ["search", { query: "dentist" }], ["search", { query: "dentist", sources: ["imessage"] }], ["recent", { source: "notes" }], ["get", { id: idOf("imessage") }], ["fetch", { id: String(idOf("notes")) }],
    ["timeline", { day: "today" }], ["timeline", { day: "yesterday" }], ["where_was_i", {}], ["people", { name: "Rohan" }], ["sessions", {}], ["session", { id: idOf("notes") }],
    ["life_areas", {}], ["life_areas", { area: "family" }], ["find_entity", { query: "Rohan" }], ["find_entity", { query: "Ro" }], ["find_entity", { query: "secret" }], ["neighbors", { id: a }], ["neighbors", { id: a, rel: "mentor" }],
    ["finance_summary", {}], ["health_summary", {}], ["search_slack", {}], ["open_loops", {}], ["list_sources", {}],
  ];
  const names = (await rpc(s.access_token, "tools/list")).json().result.tools.map((t) => t.name);
  assert.deepEqual([...new Set(calls.map((c) => c[0]))].sort(), names.sort()); // a new tool has to be checked here
  for (const [name, args] of calls) {
    const out = JSON.stringify(await tool(s.access_token, name, args));
    assert.doesNotMatch(out, hidden, `${name} ${JSON.stringify(args)}`);
  }
  assert.match((await tool(s.access_token, "list_sources")).content[0].text, /calendar/);
  assert.doesNotMatch((await tool(s.access_token, "list_sources")).content[0].text, /notes|imessage/);
  assert.match((await tool(s.access_token, "where_was_i")).content[0].text, /not shared/);
  const id = store.prep("SELECT id FROM ais WHERE remote = 1").get().id;
  const log = store.activity({ ai: id, limit: 500 });
  assert.ok(log.some((r) => r.tool === "search" && r.source === "calendar" && !r.blocked));
  assert.ok(log.some((r) => r.tool === "search" && r.source === "imessage" && r.blocked && /not shared/.test(r.result)));
  // The switch still wins over the pick, at once.
  store.updateSource("calendar", { enabled: 0 });
  assert.equal((await tool(s.access_token, "search", { query: "dentist" })).structuredContent.results.length, 0);
  store.updateSource("calendar", { enabled: 1 });
  // An AI on this Mac still gets the whole picture.
  store.prep("INSERT OR REPLACE INTO ais(id, name, client, token, created_at) VALUES('mac', 'Mac', 'cursor', 'tok-mac', 1)").run();
  const mac = store.prep("SELECT * FROM ais WHERE id = 'mac'").get();
  assert.match(JSON.stringify(await policy.search(mac, { query: "dentist" })), /BODY-imessage/);
});

test("search and fetch come back in the shape ChatGPT reads", async () => {
  const s = await signIn({ uri: CHATGPT, sources: ["calendar", "notes"] });
  const tools = (await rpc(s.access_token, "tools/list")).json().result.tools;
  for (const t of tools) assert.equal(t.annotations.readOnlyHint, true, t.name);
  assert.ok(tools.find((t) => t.name === "search").outputSchema);
  const found = await tool(s.access_token, "search", { query: "dentist" });
  assert.deepEqual(JSON.parse(found.content[0].text), found.structuredContent);
  for (const r of found.structuredContent.results) {
    assert.equal(typeof r.id, "string");
    assert.ok(r.title && r.text);
    assert.match(r.url, /^https:\/\//);
  }
  const one = await tool(s.access_token, "fetch", { id: found.structuredContent.results[0].id });
  assert.deepEqual(Object.keys(one.structuredContent).sort(), ["id", "metadata", "text", "title", "url"]);
  assert.match(one.structuredContent.text, /BODY-/);
  assert.equal(new URL(one.structuredContent.url).pathname, `/one-context/open/${one.structuredContent.id}`);
  assert.equal((await ask("GET", new URL(one.structuredContent.url).pathname)).status, 200);
  const long = store.prep("SELECT id FROM items WHERE ext_id = 'long'").get().id;
  assert.ok((await tool(s.access_token, "fetch", { id: String(long) })).structuredContent.text.length < 31_000);
});

test("a web AI's row opens no private link, and connecting again replaces it", async () => {
  const one = await signIn({ sources: ["calendar", "notes"] });
  const two = await signIn({ sources: ["calendar"] });
  assert.equal((await rpc(one.access_token, "ping")).status, 401);
  assert.equal(store.prep("SELECT COUNT(*) n FROM ais WHERE remote = 1 AND client = 'claude'").get().n, 1);
  const row = store.prep("SELECT * FROM ais WHERE remote = 1 AND client = 'claude'").get();
  assert.deepEqual(store.prep("SELECT source FROM access WHERE ai_id = ?").all(row.id).map((r) => r.source), ["calendar"]);
  // An access token is not a private link.
  const res = { writeHead(s) { this.status = s; return this; }, end() {} };
  await mcp.handle({ method: "POST", headers: {} }, res, two.access_token, "{}");
  assert.equal(res.status, 401);
});

test("off closes the port", async () => {
  store.setSetting("public_url", null);
  pub.apply();
  await assert.rejects(ask("GET", "/one-context/.well-known/oauth-authorization-server"));
});
