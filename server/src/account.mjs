// Optional Full Circle account. The app works fully signed out; an account only adds
// pairing Macs without typing a code and an encrypted settings backup.
// The account service never receives context data (no items, messages, notes, read log).
//
// Secrets live only in the Keychain:
//   account:session     bearer token from the device sign-in flow
//   account:backup-key  AES-256-GCM key; backups are encrypted here before upload
//   account:pair-key    X25519 key; pairing codes are sealed Mac to Mac, the server sees ciphertext
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import * as keychain from "./keychain.mjs";

/** The hosted account service (Convex HTTP actions, production deployment). */
export const ACCOUNT_URL = (process.env.OC_ACCOUNT_URL || "https://glad-poodle-582.convex.site").replace(/\/$/, "");

const SESSION = "account:session";
const BACKUP_KEY = "account:backup-key";
const PAIR_KEY = "account:pair-key";
const AAD = Buffer.from("one-context settings v1");

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(String(s || ""), "base64url");
const err = (status, message) => Object.assign(new Error(message), { status });

/* ------------------------------------------------------------ crypto */

export function newKey() {
  return b64u(crypto.randomBytes(32));
}

/** AES-256-GCM. Output: base64url(iv 12 | tag 16 | ciphertext). */
export function encrypt(obj, keyB64, aad = AAD) {
  const key = unb64u(keyB64);
  if (key.length !== 32) throw err(400, "Bad key");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return b64u(Buffer.concat([iv, c.getAuthTag(), ct]));
}

export function decrypt(blob, keyB64, aad = AAD) {
  const key = unb64u(keyB64);
  const raw = unb64u(blob);
  if (key.length !== 32 || raw.length < 29) throw err(400, "Bad key or backup");
  const d = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(aad);
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
}

/** X25519 keypair as a JWK ({ d, x }). x is the 32-byte public key, base64url. */
export function newPairKey() {
  const { privateKey } = crypto.generateKeyPairSync("x25519");
  const jwk = privateKey.export({ format: "jwk" });
  return { d: jwk.d, x: jwk.x };
}

function pairSecret(myKey, theirPublic, context) {
  const privateKey = crypto.createPrivateKey({ key: { kty: "OKP", crv: "X25519", d: myKey.d, x: myKey.x }, format: "jwk" });
  const publicKey = crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x: theirPublic }, format: "jwk" });
  const shared = crypto.diffieHellman({ privateKey, publicKey });
  return b64u(crypto.hkdfSync("sha256", shared, Buffer.from(String(context)), Buffer.from("one-context pair v1"), 32));
}
/** Seal `obj` from my key to their public key, bound to one pairing request id. */
export const seal = (obj, myKey, theirPublic, requestId) => encrypt(obj, pairSecret(myKey, theirPublic, requestId), Buffer.from(`pair:${requestId}`));
export const unseal = (blob, myKey, theirPublic, requestId) => decrypt(blob, pairSecret(myKey, theirPublic, requestId), Buffer.from(`pair:${requestId}`));

/* ------------------------------------------------------ settings only */

/** Settings only: no tokens, no items, no paths, no source config. */
export function snapshotSettings(store) {
  const s = (k, d) => store.getSetting(k, d);
  const sources = {};
  for (const r of store.prep("SELECT id, enabled FROM sources ORDER BY id").all()) sources[r.id] = r.enabled === 1;
  const ais = store
    .prep("SELECT id, name, client FROM ais WHERE remote = 0 ORDER BY created_at")
    .all()
    .map((a) => ({ name: a.name, client: a.client }));
  return {
    v: 1,
    at: Date.now(),
    settings: { syncIntervalMin: s("sync_interval_min", 15) },
    sources,
    ais,
  };
}

/** Apply a snapshot. Source switches are the permission. AIs are only matched to report which still
    need connecting on this Mac; new AIs are never created (each needs its own private link). */
export function applySettings(store, snap, { emit = () => {} } = {}) {
  if (!snap || snap.v !== 1) throw err(400, "This backup is from a newer version");
  const clamp = (n, a, b, d) => (Number.isFinite(Number(n)) ? Math.min(b, Math.max(a, Number(n))) : d);
  const st = snap.settings || {};
  store.setSetting("sync_interval_min", clamp(st.syncIntervalMin, 5, 24 * 60, 15));
  let sources = 0;
  const known = new Set(store.prep("SELECT id FROM sources").all().map((r) => r.id));
  for (const [id, on] of Object.entries(snap.sources || {}))
    if (known.has(id) && typeof on === "boolean") (store.updateSource(id, { enabled: on ? 1 : 0 }), sources++);
  const mine = store.prep("SELECT id, name, client FROM ais").all();
  let ais = 0;
  const missing = [];
  for (const a of snap.ais || []) {
    const hit = mine.find((m) => m.name === a.name && m.client === a.client);
    if (!hit) {
      missing.push(String(a.name).slice(0, 60));
      continue;
    }
    ais++;
  }
  emit("settings");
  emit("sources");
  return { sources, ais, missing };
}

/* ------------------------------------------------------------ account */

/**
 * deps: { store, peers?, emit?, base?, fetch?, open?, keys? (keychain impl), pollMs?, log? }
 */
export function createAccount(deps) {
  const { store, peers } = deps;
  const emit = deps.emit || (() => {});
  const base = (deps.base || ACCOUNT_URL).replace(/\/$/, "");
  const doFetch = deps.fetch || globalThis.fetch;
  const keys = deps.keys || keychain;
  const log = deps.log || (() => {});
  const open = deps.open || ((url) => (process.env.OC_ACCOUNT_NO_OPEN ? null : execFile("/usr/bin/open", [url], () => {})));
  const pollMs = deps.pollMs ?? Number(process.env.OC_ACCOUNT_POLL_MS || 60_000);

  let pending = null; // device flow in progress: { deviceCode, userCode, verifyUrl, expiresAt }
  let cache = null; // last /api/me
  let registered = false;
  let timer = null;
  const pairing = {}; // deviceId -> { status, error?, at }

  const token = () => keys.getSecret(SESSION);
  const self = () => store.device;
  const changed = () => emit("account");

  async function remote(path, { method = "GET", body, auth = true, timeout = 10_000 } = {}) {
    const headers = { accept: "application/json" };
    if (body) headers["content-type"] = "application/json";
    if (auth) {
      const t = token();
      if (!t) throw err(401, "Signed out");
      headers.authorization = `Bearer ${t}`;
    }
    let r;
    try {
      r = await doFetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw err(502, "Can't reach the account service. Check your connection.");
    }
    const out = await r.json().catch(() => ({}));
    if (r.status === 401 && auth) {
      // The session was revoked or expired elsewhere: sign out here too.
      forget();
      throw err(401, "Signed out. Sign in again.");
    }
    if (!r.ok) throw err(r.status, out.error || `Account service error (${r.status})`);
    return out;
  }

  function forget() {
    keys.deleteSecret(SESSION);
    cache = null;
    registered = false;
    store.setSetting("account_email", null);
    changed();
  }

  function pairKey() {
    const have = keys.getSecret(PAIR_KEY);
    if (have) {
      try {
        const k = JSON.parse(have);
        if (k.d && k.x) return k;
      } catch {}
    }
    const k = newPairKey();
    keys.setSecret(PAIR_KEY, JSON.stringify(k));
    return k;
  }

  async function register() {
    const d = self();
    await remote("/api/macs", { method: "POST", body: { deviceId: d.id, name: d.name, model: d.model || undefined, publicKey: pairKey().x } });
    registered = true;
  }

  /* -------------------------------------------------------- status */
  async function status() {
    if (!token()) return { signedIn: false, pending: pending && pending.expiresAt > Date.now() ? { userCode: pending.userCode, verifyUrl: pending.verifyUrl } : null };
    try {
      if (!registered) await register().catch((e) => log("register", e.message));
      cache = await remote("/api/me");
      if (cache?.email) store.setSetting("account_email", cache.email);
    } catch (e) {
      if (e.status === 401) return { signedIn: false, pending: null };
      if (!cache) return { signedIn: true, offline: true, email: store.getSetting("account_email", null), macs: [], backup: null, pairing };
    }
    const paired = new Set(peers ? ((await peers.status({ discover: false }).catch(() => null))?.peers || []).map((p) => p.id) : []);
    const me = self().id;
    return {
      signedIn: true,
      email: cache.email,
      emailVerified: !!cache.emailVerified,
      backup: cache.backup ? { updatedAt: cache.backup.updatedAt } : null,
      hasBackupKey: !!keys.getSecret(BACKUP_KEY),
      macs: (cache.macs || []).map((m) => ({ ...m, self: m.deviceId === me, paired: paired.has(m.deviceId), pairing: pairing[m.deviceId] || null })),
    };
  }

  /* -------------------------------------------------------- sign in */
  async function signIn() {
    if (token()) throw err(409, "Already signed in");
    const out = await remote("/device/start", { method: "POST", auth: false, body: { deviceName: self().name } });
    pending = { deviceCode: out.deviceCode, userCode: out.userCode, verifyUrl: out.verifyUrl, expiresAt: Date.now() + (out.expiresIn || 600) * 1000 };
    open(out.verifyUrl);
    return { userCode: out.userCode, verifyUrl: out.verifyUrl, expiresIn: out.expiresIn || 600 };
  }

  async function poll() {
    if (token()) return { status: "approved" };
    if (!pending) return { status: "none" };
    if (pending.expiresAt < Date.now()) return (pending = null), { status: "expired" };
    const out = await remote("/device/poll", { method: "POST", auth: false, body: { deviceCode: pending.deviceCode } });
    if (out.status === "approved" && out.token) {
      keys.setSecret(SESSION, out.token);
      store.setSetting("account_email", out.email || null);
      pending = null;
      await register().catch((e) => log("register", e.message));
      changed();
      tick();
      return { status: "approved", email: out.email };
    }
    if (out.status !== "pending") pending = null;
    return { status: out.status };
  }

  function reopen() {
    if (!pending || pending.expiresAt < Date.now()) throw err(409, "Start again");
    open(pending.verifyUrl);
    return { ok: true };
  }

  function cancel() {
    pending = null;
    return { ok: true };
  }

  async function signOut() {
    if (token()) await remote("/api/signout", { method: "POST", body: { deviceId: self().id } }).catch((e) => log("signout", e.message));
    forget();
    return { ok: true };
  }

  async function deleteAccount(confirm) {
    if (confirm !== "delete") throw err(400, 'Send {"confirm":"delete"}');
    await remote("/api/delete", { method: "POST", body: { confirm: "delete" } });
    forget();
    keys.deleteSecret(BACKUP_KEY);
    keys.deleteSecret(PAIR_KEY);
    return { ok: true };
  }

  /* --------------------------------------------------------- backup */
  async function backup() {
    let key = keys.getSecret(BACKUP_KEY);
    const fresh = !key;
    if (fresh) keys.setSecret(BACKUP_KEY, (key = newKey()));
    const out = await remote("/api/backup", { method: "PUT", body: { ciphertext: encrypt(snapshotSettings(store), key) } });
    cache = null;
    changed();
    // The key is shown once, the first time, so a new Mac can restore.
    return { updatedAt: out.updatedAt, recoveryKey: fresh ? key : undefined };
  }

  async function restore({ recoveryKey } = {}) {
    const typed = recoveryKey ? String(recoveryKey).trim() : null;
    const key = typed || keys.getSecret(BACKUP_KEY);
    if (!key) throw err(409, "This Mac doesn't have the backup key. Paste the recovery key from the Mac that made the backup.");
    const { ciphertext, updatedAt } = await remote("/api/backup");
    let snap;
    try {
      snap = decrypt(ciphertext, key);
    } catch {
      throw err(409, typed ? "That recovery key doesn't open this backup." : "This backup was made on another Mac. Paste its recovery key.");
    }
    if (typed) keys.setSecret(BACKUP_KEY, typed);
    const out = applySettings(store, snap, { emit });
    return { ...out, updatedAt };
  }

  /* -------------------------------------------------------- pairing */
  /** Ask another Mac on this account for a one-time pairing code, sealed to this Mac's key. */
  async function pair(deviceId) {
    if (!peers) throw err(501, "Mac sync isn't running");
    if (!/^dev_[0-9a-f]{6,32}$/.test(String(deviceId || ""))) throw err(400, "Bad Mac");
    if (deviceId === self().id) throw err(400, "That's this Mac");
    if (!peers.url()) throw err(409, "Turn on Tailscale on this Mac first");
    if (!registered) await register();
    const { id } = await remote("/api/pair/request", { method: "POST", body: { fromDeviceId: self().id, toDeviceId: deviceId } });
    pairing[deviceId] = { status: "waiting", at: Date.now() };
    changed();
    waitForPair(deviceId, id, { every: deps.pairPollMs ?? 2000 });
    return { status: "waiting" };
  }

  async function waitForPair(deviceId, id, { every, until = Date.now() + 5 * 60_000 }) {
    const done = (status, error) => ((pairing[deviceId] = { status, error, at: Date.now() }), changed());
    while (Date.now() < until && token()) {
      await new Promise((r) => setTimeout(r, every));
      let res;
      try {
        res = await remote("/api/pair/result", { method: "POST", body: { deviceId: self().id, id } });
      } catch (e) {
        return done("error", e.message);
      }
      if (res.status === "pending") continue;
      if (res.status !== "sealed") return done("error", "The other Mac didn't answer. Open Full Circle on it and try again.");
      try {
        const msg = unseal(res.sealed, pairKey(), res.publicKey, id);
        if (msg.error) return done("error", msg.error);
        if (msg.deviceId !== deviceId) return done("error", "A different Mac answered");
        pairing[deviceId] = { status: "pairing", at: Date.now() };
        changed();
        await peers.pairWith({ url: msg.url, code: msg.code });
        return done("done");
      } catch (e) {
        return done("error", e.message);
      }
    }
    done("error", "The other Mac didn't answer. Open Full Circle on it and try again.");
  }

  /** Answer pairing requests from my other Macs: make a code, seal it to the asking Mac. */
  async function answerInbox() {
    if (!token() || !peers) return 0;
    if (!registered) await register();
    const { requests = [] } = await remote("/api/pair/inbox", { method: "POST", body: { deviceId: self().id } });
    for (const r of requests) {
      const url = peers.url();
      const msg = url ? { deviceId: self().id, url, code: peers.newCode().code } : { error: `Tailscale is off on ${self().name}` };
      await remote("/api/pair/respond", { method: "POST", body: { deviceId: self().id, id: r.id, sealed: seal(msg, pairKey(), r.publicKey, r.id) } }).catch((e) => log("pair respond", e.message));
    }
    return requests.length;
  }

  function tick() {
    answerInbox().catch((e) => log("inbox", e.message));
  }

  function start() {
    if (timer || !pollMs) return;
    timer = setInterval(tick, pollMs);
    timer.unref?.();
    if (token()) setTimeout(tick, 3000).unref?.();
  }
  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { status, signIn, poll, reopen, cancel, signOut, deleteAccount, backup, restore, pair, answerInbox, start, stop, base };
}
