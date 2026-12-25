// Sign-in for AIs on the web (Claude, ChatGPT): OAuth 2.1 with PKCE, client registration, short
// access tokens and rotating refresh tokens. This file is the rules and the storage. public.mjs is
// the HTTP. Nothing here is reachable until the owner turns the connector on (setting "public_url").
// SQLite only ever holds SHA-256 hashes of codes and tokens. docs/CONNECTORS.md has the vendor notes.
import crypto from "node:crypto";
import { emit } from "./events.mjs";
import { createLimiter, hashToken, safeEqual, sha256 } from "./security.mjs";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
export const TTL = { ownerCode: 10 * MIN, ticket: 10 * MIN, code: 2 * MIN, access: 60 * MIN, refresh: 30 * DAY, unusedClient: 7 * DAY, retry: MIN };
export const SCOPES = ["memory:read", "offline_access"];
const MAX_CLIENTS = 500;
const GUESSES = 50; // wrong owner codes before it burns. One in two million, and strangers can't burn it cheaply
const RETRIES = 3; // times a client may ask again with the refresh token it just used

const secret = (prefix) => `oc_${prefix}_${crypto.randomBytes(32).toString("base64url")}`;

/** An OAuth error: { error, error_description } on the wire. */
export const oauthError = (code, message, status = 400) => Object.assign(new Error(message), { oauth: code, status });

/* ------------------------------------------------------- who may ask at all */

/**
 * The apps a sign-in can end in. The return address is what decides who gets the key, so the page
 * names the app from it and never from the name a client gives itself.
 */
const APPS = [
  { id: "claude", client: "claude", name: "Claude", test: (u) => u.href === "https://claude.ai/api/mcp/auth_callback" || u.href === "https://claude.com/api/mcp/auth_callback" },
  { id: "chatgpt", client: "chatgpt", name: "ChatGPT", test: (u) => u.href === "https://chatgpt.com/connector_platform_oauth_redirect" || /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(u.href) },
  { id: "computer", client: "other", name: "An app on this computer", test: (u) => isLoopback(u) },
];

const isLoopback = (u) => u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && !u.username && !u.password && !u.hash;

function parseUrl(s) {
  try {
    return typeof s === "string" && s.length <= 500 ? new URL(s) : null;
  } catch {
    return null;
  }
}

export function appFor(redirectUri) {
  const u = parseUrl(redirectUri);
  return (u && APPS.find((a) => a.test(u))) || null;
}

/** Exact match, except that an app on the owner's own computer may use any port. */
export function sameRedirect(registered, asked) {
  if (registered === asked) return true;
  const a = parseUrl(registered);
  const b = parseUrl(asked);
  return !!a && !!b && isLoopback(a) && isLoopback(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

/* --------------------------------------------------------------- the server */

export function createOAuth(store, { now = Date.now } = {}) {
  const publicUrl = () => store.getSetting("public_url", null);
  const resource = () => `${publicUrl()}/mcp`;

  /* --- the owner's code: proof that whoever approves is sitting at this Mac */
  let owner = null; // { hash, expiresAt }
  const wrong = { left: 0 };
  function newOwnerCode() {
    const digits = String(crypto.randomInt(0, 1e8)).padStart(8, "0");
    owner = { hash: sha256(digits), expiresAt: now() + TTL.ownerCode };
    wrong.left = GUESSES;
    return { code: `${digits.slice(0, 4)} ${digits.slice(4)}`, expiresAt: owner.expiresAt };
  }
  /** Works once. Too many wrong tries burn it, and then only this Mac can make another. */
  function useOwnerCode(given) {
    if (!owner || owner.expiresAt <= now()) return (owner = null), false;
    if (safeEqual(sha256(String(given || "").replace(/\D/g, "")), owner.hash)) return (owner = null), true;
    if (--wrong.left <= 0) owner = null;
    return false;
  }

  /* --- after the code is right, the page to pick sources holds a single-use ticket */
  const tickets = new Map();
  function newTicket(request) {
    for (const [k, t] of tickets) if (t.expiresAt <= now()) tickets.delete(k);
    if (tickets.size >= 20) tickets.delete(tickets.keys().next().value);
    const t = secret("tk");
    tickets.set(sha256(t), { request, expiresAt: now() + TTL.ticket });
    return t;
  }
  function useTicket(t) {
    const k = sha256(String(t || ""));
    const hit = tickets.get(k);
    tickets.delete(k);
    return hit && hit.expiresAt > now() ? hit.request : null;
  }

  /* --- registration */
  function register(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw oauthError("invalid_client_metadata", "Send a JSON object");
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw oauthError("invalid_redirect_uri", "redirect_uris is required");
    if (!uris.every((u) => appFor(u))) throw oauthError("invalid_redirect_uri", "Full Circle only connects to Claude, ChatGPT and apps on the owner's own computer");
    prune();
    // Full: the oldest one nobody signed in with makes room, so strangers can't lock the owner out.
    const over = store.prep("SELECT COUNT(*) n FROM oauth_clients").get().n - MAX_CLIENTS + 1;
    if (over > 0) store.prep("DELETE FROM oauth_clients WHERE id IN (SELECT id FROM oauth_clients WHERE id NOT IN (SELECT client_id FROM oauth_tokens) ORDER BY created_at, rowid LIMIT ?)").run(over);
    const id = `occ_${crypto.randomBytes(16).toString("base64url")}`;
    const name = String(body.client_name || "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 80);
    store.prep("INSERT INTO oauth_clients(id, name, redirect_uris, created_at) VALUES(?, ?, ?, ?)").run(id, name, JSON.stringify(uris), now());
    return {
      client_id: id,
      client_id_issued_at: Math.floor(now() / 1000),
      ...(name ? { client_name: name } : {}),
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPES.join(" "),
    };
  }

  const okResource = (r) => r === undefined || r === null || r === "" || String(r).replace(/\/$/, "") === resource();

  /**
   * Check an authorize request. Throws with .page when it can't be trusted enough to send anyone
   * back (unknown client or return address), or with .oauth when the app should hear about it.
   */
  function checkRequest(q) {
    const get = (k) => (typeof q[k] === "string" ? q[k] : undefined);
    const client = store.prep("SELECT * FROM oauth_clients WHERE id = ?").get(get("client_id") || "");
    const redirectUri = get("redirect_uri");
    const app = redirectUri && appFor(redirectUri);
    if (!client || !app || !JSON.parse(client.redirect_uris).some((u) => sameRedirect(u, redirectUri))) throw Object.assign(new Error("unknown client or return address"), { page: true });
    const state = get("state")?.slice(0, 2000);
    const req = { clientId: client.id, clientName: client.name, redirectUri, state, app: app.id, client: app.client, name: app.name, challenge: get("code_challenge") };
    const fail = (code, message) => {
      throw Object.assign(oauthError(code, message), { request: req });
    };
    if (get("response_type") !== "code") fail("unsupported_response_type", "response_type must be code");
    if (get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(req.challenge || "")) fail("invalid_request", "PKCE with S256 is required");
    if (!okResource(get("resource"))) fail("invalid_target", "Unknown resource");
    return req;
  }

  /** Where the browser goes next. `iss` on every answer, errors included (RFC 9207). */
  function redirectTo(req, params) {
    const u = new URL(req.redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(req.state !== undefined ? { state: req.state } : {}), iss: publicUrl() })) u.searchParams.set(k, v);
    return u.href;
  }

  /** The owner said yes: a code for the app, good once and for two minutes. */
  function approve(req, sources) {
    const code = secret("ac");
    store
      .prep("INSERT INTO oauth_codes(hash, grant_id, client_id, redirect_uri, challenge, sources, expires_at) VALUES(?, ?, ?, ?, ?, ?, ?)")
      .run(hashToken(code), crypto.randomUUID(), req.clientId, req.redirectUri, req.challenge, JSON.stringify(sources), now() + TTL.code);
    return code;
  }

  /* --- tokens */
  const tokenRow = (t, kind) => store.prep("SELECT * FROM oauth_tokens WHERE hash = ? AND kind = ?").get(hashToken(t || ""), kind);

  function issue({ grantId, clientId, aiId, resource: to, parent = null }) {
    const access = secret("at");
    const refresh = secret("rt");
    const add = store.prep("INSERT INTO oauth_tokens(hash, kind, grant_id, client_id, ai_id, resource, expires_at, parent) VALUES(?, ?, ?, ?, ?, ?, ?, ?)");
    add.run(hashToken(access), "access", grantId, clientId, aiId, to, now() + TTL.access, parent);
    add.run(hashToken(refresh), "refresh", grantId, clientId, aiId, to, now() + TTL.refresh, parent);
    return { access_token: access, token_type: "Bearer", expires_in: TTL.access / 1000, refresh_token: refresh, scope: SCOPES.join(" ") };
  }

  function token(form) {
    if (!okResource(form.resource)) throw oauthError("invalid_target", "Unknown resource");
    if (form.grant_type === "authorization_code") return store.tx(() => exchange(form)) || deny();
    if (form.grant_type === "refresh_token") return store.tx(() => refresh(form)) || deny();
    throw oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  }
  // One answer for every bad code or token. It is thrown after the transaction, so what the attempt
  // revoked stays revoked.
  const deny = () => {
    throw oauthError("invalid_grant", "That sign-in is no longer valid. Connect again");
  };

  function exchange({ code, client_id, redirect_uri, code_verifier }) {
    const row = store.prep("SELECT * FROM oauth_codes WHERE hash = ?").get(hashToken(code || ""));
    if (!row) return null;
    if (row.used_at) return revokeGrant(row.grant_id), null; // someone else had the code too
    store.prep("UPDATE oauth_codes SET used_at = ? WHERE hash = ?").run(now(), row.hash);
    const verifier = String(code_verifier || "");
    const proof = crypto.createHash("sha256").update(verifier).digest("base64url");
    if (row.expires_at <= now() || client_id !== row.client_id || (redirect_uri !== undefined && redirect_uri !== row.redirect_uri)) return null;
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !safeEqual(proof, row.challenge)) return null;
    const aiId = connect(appFor(row.redirect_uri), row.client_id, JSON.parse(row.sources));
    return issue({ grantId: row.grant_id, clientId: row.client_id, aiId, resource: resource() });
  }

  function refresh({ refresh_token, client_id }) {
    const row = tokenRow(refresh_token, "refresh");
    if (!row || row.expires_at <= now()) return null;
    if (client_id !== undefined && client_id !== row.client_id) return null;
    // A client that lost our answer may ask again for a minute. Later than that, two parties hold it.
    if (row.replaced_at !== null && now() - row.replaced_at > TTL.retry) return revokeGrant(row.grant_id), null;
    if (row.resource !== resource()) return null;
    const answers = store.prep("SELECT replaced_at FROM oauth_tokens WHERE parent = ? AND kind = 'refresh'").all(row.hash);
    if (answers.length > RETRIES || answers.some((a) => a.replaced_at !== null)) return null; // it already has our answer
    // Of the answers to one token only the first used goes on. Using another one later ends the sign-in.
    if (row.parent) store.prep("UPDATE oauth_tokens SET replaced_at = 0 WHERE parent = ? AND kind = 'refresh' AND hash != ?").run(row.parent, row.hash);
    if (row.replaced_at === null) store.prep("UPDATE oauth_tokens SET replaced_at = ? WHERE hash = ?").run(now(), row.hash);
    prune();
    return issue({ grantId: row.grant_id, clientId: row.client_id, aiId: row.ai_id, resource: row.resource, parent: row.hash });
  }

  /** The AI behind an access token, or null. */
  function aiFor(token) {
    const row = token ? tokenRow(token, "access") : null;
    if (!row || row.expires_at <= now() || row.resource !== resource()) return null;
    return store.prep("SELECT * FROM ais WHERE id = ? AND remote = 1").get(row.ai_id) || null;
  }

  /** RFC 7009. Either token ends the whole sign-in. Says nothing about whether the token was real. */
  function revoke(token) {
    const row = tokenRow(token, "access") || tokenRow(token, "refresh");
    if (row) revokeGrant(row.grant_id);
  }
  function revokeGrant(grantId) {
    store.prep("DELETE FROM oauth_tokens WHERE grant_id = ?").run(grantId);
    dropIdle();
  }

  /** Disconnect or off: whatever was halfway through signing in has to start again. */
  function dropPending() {
    owner = null;
    tickets.clear();
    store.prep("DELETE FROM oauth_codes WHERE used_at IS NULL").run();
  }

  /* --- the AI's row in the app: Claude and ChatGPT keep one each, connecting again replaces it */
  let lastSignIn = null; // shown next to the code, so a sign-in that wasn't you stands out
  function connect(app, clientId, sources) {
    let ai = app.id === "computer" ? null : store.prep("SELECT * FROM ais WHERE remote = 1 AND client = ?").get(app.client);
    if (!ai) {
      const called = store.prep("SELECT name FROM oauth_clients WHERE id = ?").get(clientId)?.name.slice(0, 40);
      const name = app.id === "computer" ? `App on a computer${called ? ` (${called})` : ""}` : `${app.name} on the web`;
      const id = `${app.client}-web-${crypto.randomBytes(3).toString("hex")}`;
      // The token column is for private links. A web AI has none, so it holds the hash of nothing anyone knows.
      store.prep("INSERT INTO ais(id, name, client, token, created_at, remote) VALUES(?, ?, ?, ?, ?, 1)").run(id, name, app.client, hashToken(secret("none")), now());
      ai = { id, name };
    }
    store.prep("DELETE FROM oauth_tokens WHERE ai_id = ?").run(ai.id);
    store.prep("DELETE FROM access WHERE ai_id = ?").run(ai.id);
    for (const s of sources) store.prep("INSERT INTO access(ai_id, source, level) VALUES(?, ?, 'full')").run(ai.id, s);
    lastSignIn = { ai: ai.id, name: ai.name, sources: sources.length, at: now() };
    store.logActivity({ ai_id: ai.id, tool: "sign_in", query: "Signed in", result: `Can read ${sources.length} ${sources.length === 1 ? "source" : "sources"}`, count: 0 });
    emit("activity", { ai: ai.id });
    emit("ais");
    return ai.id;
  }

  /** A web AI with no live sign-in left can't read anything, so it leaves the list. */
  function dropIdle() {
    const idle = store.prep("SELECT id FROM ais WHERE remote = 1 AND id NOT IN (SELECT ai_id FROM oauth_tokens WHERE kind = 'refresh' AND expires_at > ?)").all(now());
    for (const { id } of idle) forget(id);
    if (idle.length) emit("ais");
  }
  function forget(aiId) {
    for (const t of ["oauth_tokens", "access"]) store.prep(`DELETE FROM ${t} WHERE ai_id = ?`).run(aiId);
    store.prep("DELETE FROM ais WHERE id = ?").run(aiId);
  }

  function prune() {
    const t = now();
    store.prep("DELETE FROM oauth_tokens WHERE expires_at <= ?").run(t);
    // Used codes stay a day, so a replay still ends the sign-in it belongs to.
    store.prep("DELETE FROM oauth_codes WHERE expires_at <= ?").run(t - DAY);
    store.prep("DELETE FROM oauth_clients WHERE created_at <= ? AND id NOT IN (SELECT client_id FROM oauth_tokens)").run(t - TTL.unusedClient);
    dropIdle();
  }

  return { publicUrl, resource, newOwnerCode, useOwnerCode, newTicket, useTicket, register, checkRequest, redirectTo, approve, token, aiFor, revoke, dropPending, prune, lastSignIn: () => (lastSignIn && store.prep("SELECT 1 FROM ais WHERE id = ?").get(lastSignIn.ai) ? lastSignIn : null) };
}

/** Per-address limits for the public listener. */
export const publicLimits = (o = {}) => ({
  register: createLimiter({ max: o.register ?? 30, windowMs: 10 * MIN }),
  pages: createLimiter({ max: o.pages ?? 120, windowMs: 10 * MIN }),
  approve: createLimiter({ max: o.approve ?? 20, windowMs: 10 * MIN }),
  token: createLimiter({ max: o.token ?? 60, windowMs: 10 * MIN }), // failures only
  mcp: createLimiter({ max: o.mcp ?? 60, windowMs: 10 * MIN }), // failures only
});
