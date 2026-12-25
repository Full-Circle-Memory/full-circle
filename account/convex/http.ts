// HTTP surface of Full Circle accounts, served at the deployment's .convex.site URL.
//   Web pages (cookie session):  GET /  GET /device  GET /magic   + POST /auth/*
//   Mac daemon (Bearer token):   POST /device/start  POST /device/poll  /api/*
//   Landing page:                POST /waitlist (CORS, any origin)
import { httpRouter } from "convex/server";
import { httpAction, ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import {
  SITE, RP_ID, SESSION_COOKIE, cleanEmail, cleanUserCode, clientIp, cookie, echoMagicLink, json, mailEnabled,
  randomToken, sendMagicEmail, sessionCookie, sha256, userCode,
} from "./lib";
import { APP_JS, accountPanel, devicePanel, donePanel, magicPanel, page, signInPanel } from "./pages";

const http = httpRouter();
const SESSION_DAYS = 90;
const MIN = 60_000;

const htmlHeaders = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const html = (s: string, status = 200, extra: Record<string, string> = {}) => new Response(s, { status, headers: { ...htmlHeaders, ...extra } });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

async function limit(ctx: ActionCtx, key: string, max: number, windowMs: number) {
  if (!(await ctx.runMutation(internal.db.hit, { key, limit: max, windowMs }))) fail(429, "Too many tries. Wait a few minutes and try again.");
}

async function body(req: Request): Promise<any> {
  const text = await req.text();
  if (text.length > 256 * 1024) fail(413, "Too large");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return fail(400, "Bad JSON");
  }
}

/** Wrap a handler: turn thrown HttpErrors into JSON errors. */
const route = (fn: (ctx: ActionCtx, req: Request) => Promise<Response>) =>
  httpAction(async (ctx, req) => {
    try {
      return await fn(ctx, req);
    } catch (e: any) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong" }, 500);
    }
  });

/* ------------------------------------------------------ web session (cookie) */
async function webUser(ctx: ActionCtx, req: Request) {
  const tok = cookie(req, SESSION_COOKIE);
  if (!tok) return null;
  const s = await ctx.runMutation(internal.db.touchSession, { tokenHash: await sha256(tok) });
  return s && s.kind === "web" ? s : null;
}

/** POSTs from the web pages must come from this origin (the cookie is SameSite=Strict too). */
function sameOrigin(req: Request) {
  if (req.headers.get("origin") !== SITE) fail(403, "Bad origin");
}

async function startWebSession(ctx: ActionCtx, userId: Id<"users">) {
  const token = randomToken();
  await ctx.runMutation(internal.db.createSession, { tokenHash: await sha256(token), userId, kind: "web", deviceName: "Web" });
  return sessionCookie(token, SESSION_DAYS * 86400);
}

/* ------------------------------------------------------------------ pages */
http.route({ path: "/app.js", method: "GET", handler: httpAction(async () => new Response(APP_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } })) });

http.route({
  path: "/",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const u = await webUser(ctx, req);
    if (!u) return html(page("Sign in", signInPanel(mailEnabled(), "Optional. Your data never leaves your Macs.")));
    const me = await ctx.runQuery(internal.db.me, { userId: u.userId });
    return html(page("Account", accountPanel(me)));
  }),
});

http.route({
  path: "/device",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const code = cleanUserCode(new URL(req.url).searchParams.get("code"));
    const d = code ? await ctx.runQuery(internal.db.deviceByUserCode, { userCode: code }) : null;
    if (!code || !d) return html(page("Sign in on your Mac", donePanel("This code has expired", "Start again from Full Circle on your Mac.")), 404);
    const u = await webUser(ctx, req);
    if (!u) return html(page("Sign in", signInPanel(mailEnabled(), `Sign in or create an account to connect ${d.deviceName}.`)));
    return html(page("Approve", devicePanel(code, d.deviceName), { code }));
  }),
});

http.route({
  path: "/magic",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    // A GET never spends the link (mail scanners open links); the button POSTs it.
    const token = new URL(req.url).searchParams.get("t") || "";
    const email = new URL(req.url).searchParams.get("e") || "";
    if (!token) return html(page("Sign in", donePanel("This link is not valid", "Ask for a new one.")), 400);
    return html(page("Sign in", magicPanel(email), { token }));
  }),
});

/* --------------------------------------------------------------- passkeys */
http.route({
  path: "/auth/passkey/register/options",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `pk:${clientIp(req)}`, 30, 10 * MIN);
    const b = await body(req);
    const u = await webUser(ctx, req);
    let email: string;
    let exclude: { id: string }[] = [];
    if (u) {
      email = u.email;
      exclude = (await ctx.runQuery(internal.db.passkeysForUser, { userId: u.userId })).map((p) => ({ id: p.credentialId }));
    } else {
      email = cleanEmail(b.email) ?? fail(400, "That email doesn't look right.");
      if (await ctx.runQuery(internal.db.userByEmail, { email })) fail(409, "That email already has an account. Sign in instead.");
    }
    const options = await generateRegistrationOptions({
      rpName: "Full Circle",
      rpID: RP_ID,
      userName: email,
      attestationType: "none",
      excludeCredentials: exclude,
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    const challengeId = await ctx.runMutation(internal.db.saveChallenge, { challenge: options.challenge, kind: "register", email: u ? undefined : email, userId: u?.userId });
    return json({ challengeId, options });
  }),
});

http.route({
  path: "/auth/passkey/register/verify",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `pk:${clientIp(req)}`, 30, 10 * MIN);
    const b = await body(req);
    const c = await ctx.runMutation(internal.db.takeChallenge, { id: String(b.challengeId || "") });
    if (!c || c.kind !== "register") fail(400, "That took too long. Try again.");
    const u = await webUser(ctx, req);
    if (c!.userId && c!.userId !== u?.userId) fail(403, "Sign in again.");
    let v;
    try {
      v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: c!.challenge, expectedOrigin: SITE, expectedRPID: RP_ID, requireUserVerification: false });
    } catch {
      fail(400, "That passkey didn't check out. Try again.");
    }
    if (!v!.verified || !v!.registrationInfo) fail(400, "That passkey didn't check out. Try again.");
    const cred = v!.registrationInfo!.credential;
    let userId: Id<"users">;
    try {
      userId = await ctx.runMutation(internal.db.addPasskey, {
        email: c!.email,
        userId: c!.userId,
        credentialId: cred.id,
        publicKey: isoBase64URL.fromBuffer(cred.publicKey),
        counter: cred.counter,
        transports: cred.transports as string[] | undefined,
      });
    } catch (e: any) {
      return fail(409, e.message);
    }
    const headers: Record<string, string> = u ? {} : { "set-cookie": await startWebSession(ctx, userId) };
    return json({ ok: true }, 200, headers);
  }),
});

http.route({
  path: "/auth/passkey/login/options",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `pk:${clientIp(req)}`, 30, 10 * MIN);
    const options = await generateAuthenticationOptions({ rpID: RP_ID, userVerification: "preferred" });
    const challengeId = await ctx.runMutation(internal.db.saveChallenge, { challenge: options.challenge, kind: "login" });
    return json({ challengeId, options });
  }),
});

http.route({
  path: "/auth/passkey/login/verify",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `pk:${clientIp(req)}`, 30, 10 * MIN);
    const b = await body(req);
    const c = await ctx.runMutation(internal.db.takeChallenge, { id: String(b.challengeId || "") });
    if (!c || c.kind !== "login") fail(400, "That took too long. Try again.");
    const pk = await ctx.runQuery(internal.db.passkeyById, { credentialId: String(b.response?.id || "") });
    if (!pk) fail(404, "No account uses this passkey. Create one first.");
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: b.response,
        expectedChallenge: c!.challenge,
        expectedOrigin: SITE,
        expectedRPID: RP_ID,
        requireUserVerification: false,
        credential: { id: pk!.credentialId, publicKey: isoBase64URL.toBuffer(pk!.publicKey), counter: pk!.counter, transports: pk!.transports as any },
      });
    } catch {
      fail(400, "That passkey didn't check out. Try again.");
    }
    if (!v!.verified) fail(400, "That passkey didn't check out. Try again.");
    await ctx.runMutation(internal.db.bumpCounter, { id: pk!._id, counter: v!.authenticationInfo.newCounter });
    return json({ ok: true }, 200, { "set-cookie": await startWebSession(ctx, pk!.userId) });
  }),
});

/* ------------------------------------------------------------ email links */
http.route({
  path: "/auth/magic/start",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    const b = await body(req);
    const email = cleanEmail(b.email) ?? fail(400, "That email doesn't look right.");
    const echo = echoMagicLink();
    if (!mailEnabled() && !echo) fail(503, "Email sign-in isn't available yet. Use a passkey.");
    await limit(ctx, `ml-ip:${clientIp(req)}`, 5, 60 * MIN);
    await limit(ctx, `ml-email:${email}`, 3, 60 * MIN);
    const next = typeof b.next === "string" && /^\/(?!\/)[\w\-/?=&%.]*$/.test(b.next) ? b.next : "/";
    const token = randomToken();
    await ctx.runMutation(internal.db.saveMagicLink, { tokenHash: await sha256(token), email, next });
    const link = `${SITE}/magic?t=${token}&e=${encodeURIComponent(email)}`;
    if (mailEnabled()) await sendMagicEmail(email, link);
    return json(echo ? { ok: true, link } : { ok: true });
  }),
});

http.route({
  path: "/auth/magic/use",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `mlu:${clientIp(req)}`, 20, 10 * MIN);
    const b = await body(req);
    const r = await ctx.runMutation(internal.db.useMagicLink, { tokenHash: await sha256(String(b.token || "")) });
    if (!r) fail(400, "This link has expired or was already used. Ask for a new one.");
    return json({ ok: true, next: r!.next }, 200, { "set-cookie": await startWebSession(ctx, r!.userId) });
  }),
});

/* ----------------------------------------------------------- web account */
http.route({
  path: "/auth/signout",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    const tok = cookie(req, SESSION_COOKIE);
    if (tok) await ctx.runMutation(internal.db.revokeSession, { tokenHash: await sha256(tok) });
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }),
});

http.route({
  path: "/auth/delete",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    const u = (await webUser(ctx, req)) ?? fail(401, "Sign in first.");
    await ctx.runMutation(internal.db.deleteUser, { userId: u.userId });
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }),
});

http.route({
  path: "/auth/device/approve",
  method: "POST",
  handler: route(async (ctx, req) => {
    sameOrigin(req);
    await limit(ctx, `approve:${clientIp(req)}`, 20, 10 * MIN);
    const u = (await webUser(ctx, req)) ?? fail(401, "Sign in first.");
    const b = await body(req);
    const code = cleanUserCode(b.userCode) ?? fail(400, "Bad code");
    if (!(await ctx.runMutation(internal.db.approveDevice, { userCode: code, userId: u.userId, approve: b.approve !== false }))) fail(404, "This code has expired. Start again from Full Circle.");
    return json({ ok: true });
  }),
});

/* ------------------------------------------------- device flow (Mac daemon) */
http.route({
  path: "/device/start",
  method: "POST",
  handler: route(async (ctx, req) => {
    await limit(ctx, `ds:${clientIp(req)}`, 10, 10 * MIN);
    const b = await body(req);
    const deviceName = String(b.deviceName || "Mac").slice(0, 60);
    const deviceCode = randomToken();
    const code = userCode();
    await ctx.runMutation(internal.db.startDevice, { deviceCodeHash: await sha256(deviceCode), userCode: code, deviceName });
    return json({ deviceCode, userCode: code, verifyUrl: `${SITE}/device?code=${code}`, interval: 3, expiresIn: 600 });
  }),
});

http.route({
  path: "/device/poll",
  method: "POST",
  handler: route(async (ctx, req) => {
    await limit(ctx, `dp:${clientIp(req)}`, 400, 10 * MIN);
    const b = await body(req);
    const token = randomToken();
    const r = await ctx.runMutation(internal.db.pollDevice, { deviceCodeHash: await sha256(String(b.deviceCode || "")), sessionTokenHash: await sha256(token) });
    return json(r.status === "approved" ? { status: "approved", token, email: r.email } : r);
  }),
});

/* ------------------------------------------------------- Mac API (Bearer) */
async function macUser(ctx: ActionCtx, req: Request) {
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tok) fail(401, "Signed out");
  const tokenHash = await sha256(tok);
  await limit(ctx, `api:${tokenHash}`, 600, 10 * MIN);
  const s = await ctx.runMutation(internal.db.touchSession, { tokenHash });
  if (!s || s.kind !== "mac") fail(401, "Signed out");
  return { ...s!, tokenHash };
}
const deviceIdOk = (s: unknown) => (/^dev_[0-9a-f]{6,32}$/.test(String(s || "")) ? String(s) : fail(400, "Bad device id"));

http.route({
  path: "/api/me",
  method: "GET",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    return json(await ctx.runQuery(internal.db.me, { userId: u.userId }));
  }),
});

http.route({
  path: "/api/signout",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    if (b.deviceId) await ctx.runMutation(internal.db.removeMac, { userId: u.userId, deviceId: deviceIdOk(b.deviceId) });
    await ctx.runMutation(internal.db.revokeSession, { tokenHash: u.tokenHash });
    return json({ ok: true });
  }),
});

http.route({
  path: "/api/delete",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    if (b.confirm !== "delete") fail(400, 'Send {"confirm":"delete"}');
    await ctx.runMutation(internal.db.deleteUser, { userId: u.userId });
    return json({ ok: true });
  }),
});

http.route({
  path: "/api/backup",
  method: "PUT",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    const ct = String(b.ciphertext || "");
    if (!/^[A-Za-z0-9_-]{40,}$/.test(ct) || ct.length > 128 * 1024) fail(400, "Backup must be encrypted, base64url, under 128 KB");
    return json({ updatedAt: await ctx.runMutation(internal.db.putBackup, { userId: u.userId, ciphertext: ct }) });
  }),
});

http.route({
  path: "/api/backup",
  method: "GET",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    return json((await ctx.runQuery(internal.db.getBackup, { userId: u.userId })) ?? fail(404, "No backup yet"));
  }),
});

http.route({
  path: "/api/macs",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    const publicKey = String(b.publicKey || "");
    if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey)) fail(400, "Bad public key");
    try {
      await ctx.runMutation(internal.db.registerMac, {
        userId: u.userId,
        deviceId: deviceIdOk(b.deviceId),
        name: String(b.name || "Mac").slice(0, 40),
        model: b.model ? String(b.model).slice(0, 60) : undefined,
        publicKey,
      });
    } catch (e: any) {
      fail(409, e.message);
    }
    return json({ ok: true });
  }),
});

http.route({
  path: "/api/pair/request",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    try {
      const id = await ctx.runMutation(internal.db.requestPair, { userId: u.userId, fromDeviceId: deviceIdOk(b.fromDeviceId), toDeviceId: deviceIdOk(b.toDeviceId) });
      return json({ id });
    } catch (e: any) {
      if (e instanceof HttpError) throw e;
      return fail(409, e.message);
    }
  }),
});

http.route({
  path: "/api/pair/inbox",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    return json({ requests: await ctx.runMutation(internal.db.pairInbox, { userId: u.userId, deviceId: deviceIdOk(b.deviceId) }) });
  }),
});

http.route({
  path: "/api/pair/respond",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    const sealed = String(b.sealed || "");
    if (!/^[A-Za-z0-9_-]{20,4096}$/.test(sealed)) fail(400, "Bad payload");
    try {
      await ctx.runMutation(internal.db.respondPair, { userId: u.userId, deviceId: deviceIdOk(b.deviceId), id: String(b.id || ""), sealed });
    } catch (e: any) {
      fail(404, e.message);
    }
    return json({ ok: true });
  }),
});

http.route({
  path: "/api/pair/result",
  method: "POST",
  handler: route(async (ctx, req) => {
    const u = await macUser(ctx, req);
    const b = await body(req);
    return json(await ctx.runMutation(internal.db.pairResult, { userId: u.userId, deviceId: deviceIdOk(b.deviceId), id: String(b.id || "") }));
  }),
});

/* ---------------------------------------------------------------- waitlist */
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };

http.route({ path: "/waitlist", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: cors })) });
http.route({
  path: "/waitlist",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    try {
      await limit(ctx, `wl:${clientIp(req)}`, 10, 60 * MIN);
      const b = await body(req);
      const email = cleanEmail(b.email) ?? fail(400, "That email doesn't look right.");
      await ctx.runMutation(internal.db.joinWaitlist, { email });
      return json({ ok: true }, 200, cors);
    } catch (e: any) {
      return json({ error: e instanceof HttpError ? e.message : "Something went wrong" }, e instanceof HttpError ? e.status : 500, cors);
    }
  }),
});

export default http;
