// Internal queries and mutations. Nothing here is public: only the HTTP actions in http.ts call them.
import { internalMutation, internalQuery, MutationCtx, QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";

const DAY = 86_400_000;
export const SESSION_TTL = 90 * DAY;
const TOUCH_EVERY = 60 * 60_000; // refresh lastSeen at most hourly

/* ------------------------------------------------------------ rate limit */
export const hit = internalMutation({
  args: { key: v.string(), limit: v.number(), windowMs: v.number() },
  handler: async (ctx, { key, limit, windowMs }) => {
    const now = Date.now();
    const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (!row || now - row.windowStart > windowMs) {
      if (row) await ctx.db.patch(row._id, { windowStart: now, count: 1 });
      else await ctx.db.insert("rateLimits", { key, windowStart: now, count: 1 });
      return true;
    }
    if (row.count >= limit) return false;
    await ctx.db.patch(row._id, { count: row.count + 1 });
    return true;
  },
});

/* -------------------------------------------------------------- sessions */
async function sessionFor(ctx: QueryCtx, tokenHash: string) {
  const s = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash)).unique();
  if (!s || s.expiresAt < Date.now()) return null;
  const user = await ctx.db.get(s.userId);
  return user ? { session: s, user } : null;
}

/** Resolve a session token hash to its user, refreshing lastSeen and sliding the expiry. */
export const touchSession = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const hitRow = await sessionFor(ctx, tokenHash);
    if (!hitRow) return null;
    const now = Date.now();
    if (now - hitRow.session.lastSeen > TOUCH_EVERY) await ctx.db.patch(hitRow.session._id, { lastSeen: now, expiresAt: now + SESSION_TTL });
    return { sessionId: hitRow.session._id, userId: hitRow.user._id, email: hitRow.user.email, emailVerified: hitRow.user.emailVerified, kind: hitRow.session.kind };
  },
});

export const createSession = internalMutation({
  args: { tokenHash: v.string(), userId: v.id("users"), kind: v.union(v.literal("mac"), v.literal("web")), deviceName: v.string() },
  handler: async (ctx, a) => {
    const now = Date.now();
    await ctx.db.insert("sessions", { ...a, createdAt: now, lastSeen: now, expiresAt: now + SESSION_TTL });
  },
});

export const revokeSession = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const s = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash)).unique();
    if (s) await ctx.db.delete(s._id);
  },
});

/* ----------------------------------------------------------------- users */
export const userByEmail = internalQuery({
  args: { email: v.string() },
  handler: (ctx, { email }) => ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(),
});

async function ensureUser(ctx: MutationCtx, email: string, verified: boolean) {
  const found = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
  if (found) {
    if (verified && !found.emailVerified) await ctx.db.patch(found._id, { emailVerified: true });
    return found._id;
  }
  return ctx.db.insert("users", { email, emailVerified: verified, createdAt: Date.now() });
}

/** Everything the Mac app shows. No context data exists here to return. */
export const me = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const backup = await ctx.db.query("backups").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    const macs = await ctx.db.query("macs").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    const passkeys = await ctx.db.query("passkeys").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    const sessions = await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    return {
      email: user.email,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt,
      backup: backup ? { updatedAt: backup.updatedAt, size: backup.ciphertext.length } : null,
      macs: macs.map((m) => ({ deviceId: m.deviceId, name: m.name, model: m.model ?? null, lastSeen: m.lastSeen })),
      passkeys: passkeys.length,
      macSessions: sessions.filter((s) => s.kind === "mac").map((s) => ({ deviceName: s.deviceName, lastSeen: s.lastSeen })),
    };
  },
});

/** Delete the user and every row tied to them. */
export const deleteUser = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return;
    for (const t of ["passkeys", "sessions", "macs", "backups", "pairRequests", "deviceCodes"] as const) {
      const rows = await ctx.db.query(t).withIndex("by_user", (q: any) => q.eq("userId", userId)).collect();
      for (const r of rows) await ctx.db.delete(r._id);
    }
    for (const r of await ctx.db.query("magicLinks").withIndex("by_email", (q) => q.eq("email", user.email)).collect()) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("challenges").collect()) if (r.userId === userId || r.email === user.email) await ctx.db.delete(r._id);
    await ctx.db.delete(userId);
  },
});

/* -------------------------------------------------------------- passkeys */
export const saveChallenge = internalMutation({
  args: { challenge: v.string(), kind: v.union(v.literal("register"), v.literal("login")), email: v.optional(v.string()), userId: v.optional(v.id("users")) },
  handler: (ctx, a) => ctx.db.insert("challenges", { ...a, expiresAt: Date.now() + 5 * 60_000 }),
});

/** Single use: returns the challenge and deletes it. */
export const takeChallenge = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const nid = ctx.db.normalizeId("challenges", id);
    if (!nid) return null;
    const c = await ctx.db.get(nid);
    if (!c) return null;
    await ctx.db.delete(nid);
    return c.expiresAt < Date.now() ? null : c;
  },
});

export const passkeysForUser = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => ctx.db.query("passkeys").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
});

export const passkeyById = internalQuery({
  args: { credentialId: v.string() },
  handler: (ctx, { credentialId }) => ctx.db.query("passkeys").withIndex("by_credential", (q) => q.eq("credentialId", credentialId)).unique(),
});

/** Sign up (new email) or add a passkey to a signed-in user. Refuses to attach to someone else's email. */
export const addPasskey = internalMutation({
  args: {
    email: v.optional(v.string()),
    userId: v.optional(v.id("users")),
    credentialId: v.string(),
    publicKey: v.string(),
    counter: v.number(),
    transports: v.optional(v.array(v.string())),
  },
  handler: async (ctx, a) => {
    let userId = a.userId ?? null;
    if (!userId) {
      if (!a.email) throw new Error("Email required");
      const existing = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", a.email!)).unique();
      if (existing) throw new Error("That email already has an account. Sign in instead.");
      userId = await ensureUser(ctx, a.email, false);
    }
    await ctx.db.insert("passkeys", { userId, credentialId: a.credentialId, publicKey: a.publicKey, counter: a.counter, transports: a.transports, createdAt: Date.now() });
    return userId;
  },
});

export const bumpCounter = internalMutation({
  args: { id: v.id("passkeys"), counter: v.number() },
  handler: (ctx, { id, counter }) => ctx.db.patch(id, { counter }),
});

/* ----------------------------------------------------------- magic links */
export const saveMagicLink = internalMutation({
  args: { tokenHash: v.string(), email: v.string(), next: v.string() },
  handler: (ctx, a) => ctx.db.insert("magicLinks", { ...a, expiresAt: Date.now() + 15 * 60_000, used: false }),
});

export const useMagicLink = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const m = await ctx.db.query("magicLinks").withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash)).unique();
    if (!m || m.used || m.expiresAt < Date.now()) return null;
    await ctx.db.patch(m._id, { used: true });
    const userId = await ensureUser(ctx, m.email, true);
    return { userId, next: m.next };
  },
});

/* ---------------------------------------------------------- device codes */
export const startDevice = internalMutation({
  args: { deviceCodeHash: v.string(), userCode: v.string(), deviceName: v.string() },
  handler: async (ctx, a) => {
    const now = Date.now();
    await ctx.db.insert("deviceCodes", { ...a, status: "pending", createdAt: now, expiresAt: now + 10 * 60_000 });
  },
});

export const deviceByUserCode = internalQuery({
  args: { userCode: v.string() },
  handler: async (ctx, { userCode }) => {
    const d = await ctx.db.query("deviceCodes").withIndex("by_user_code", (q) => q.eq("userCode", userCode)).first();
    if (!d || d.expiresAt < Date.now() || d.status !== "pending") return null;
    return { deviceName: d.deviceName, expiresAt: d.expiresAt };
  },
});

export const approveDevice = internalMutation({
  args: { userCode: v.string(), userId: v.id("users"), approve: v.boolean() },
  handler: async (ctx, { userCode, userId, approve }) => {
    const d = await ctx.db.query("deviceCodes").withIndex("by_user_code", (q) => q.eq("userCode", userCode)).first();
    if (!d || d.expiresAt < Date.now() || d.status !== "pending") return false;
    await ctx.db.patch(d._id, { status: approve ? "approved" : "denied", userId });
    return true;
  },
});

/** The Mac polls. Once approved, the session is minted here and the code is spent. */
export const pollDevice = internalMutation({
  args: { deviceCodeHash: v.string(), sessionTokenHash: v.string() },
  handler: async (ctx, { deviceCodeHash, sessionTokenHash }) => {
    const d = await ctx.db.query("deviceCodes").withIndex("by_hash", (q) => q.eq("deviceCodeHash", deviceCodeHash)).unique();
    if (!d) return { status: "expired" as const };
    if (d.status === "denied") return { status: "denied" as const };
    if (d.status === "used" || d.expiresAt < Date.now()) return { status: "expired" as const };
    if (d.status === "pending" || !d.userId) return { status: "pending" as const };
    const user = await ctx.db.get(d.userId);
    if (!user) return { status: "expired" as const };
    await ctx.db.patch(d._id, { status: "used" });
    const now = Date.now();
    await ctx.db.insert("sessions", { tokenHash: sessionTokenHash, userId: user._id, kind: "mac", deviceName: d.deviceName, createdAt: now, lastSeen: now, expiresAt: now + SESSION_TTL });
    return { status: "approved" as const, email: user.email };
  },
});

/* --------------------------------------------------------------- backups */
export const putBackup = internalMutation({
  args: { userId: v.id("users"), ciphertext: v.string() },
  handler: async (ctx, { userId, ciphertext }) => {
    const row = await ctx.db.query("backups").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    const updatedAt = Date.now();
    if (row) await ctx.db.patch(row._id, { ciphertext, updatedAt });
    else await ctx.db.insert("backups", { userId, ciphertext, updatedAt });
    return updatedAt;
  },
});

export const getBackup = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const row = await ctx.db.query("backups").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    return row ? { ciphertext: row.ciphertext, updatedAt: row.updatedAt } : null;
  },
});

/* ------------------------------------------------------------------ macs */
export const registerMac = internalMutation({
  args: { userId: v.id("users"), deviceId: v.string(), name: v.string(), model: v.optional(v.string()), publicKey: v.string() },
  handler: async (ctx, a) => {
    const row = await ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", a.userId).eq("deviceId", a.deviceId)).unique();
    const lastSeen = Date.now();
    if (row) await ctx.db.patch(row._id, { name: a.name, model: a.model, publicKey: a.publicKey, lastSeen });
    else {
      const count = (await ctx.db.query("macs").withIndex("by_user", (q) => q.eq("userId", a.userId)).collect()).length;
      if (count >= 20) throw new Error("Too many Macs on this account");
      await ctx.db.insert("macs", { ...a, lastSeen });
    }
  },
});

export const removeMac = internalMutation({
  args: { userId: v.id("users"), deviceId: v.string() },
  handler: async (ctx, { userId, deviceId }) => {
    const row = await ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceId", deviceId)).unique();
    if (row) await ctx.db.delete(row._id);
  },
});

/* --------------------------------------------------------------- pairing */
const PAIR_TTL = 5 * 60_000;

export const requestPair = internalMutation({
  args: { userId: v.id("users"), fromDeviceId: v.string(), toDeviceId: v.string() },
  handler: async (ctx, a) => {
    const mac = (d: string) => ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", a.userId).eq("deviceId", d)).unique();
    if (!(await mac(a.fromDeviceId))) throw new Error("This Mac isn't on your account yet");
    if (!(await mac(a.toDeviceId))) throw new Error("That Mac isn't on your account");
    const now = Date.now();
    for (const r of await ctx.db.query("pairRequests").withIndex("by_user", (q) => q.eq("userId", a.userId)).collect())
      if (r.expiresAt < now || (r.fromDeviceId === a.fromDeviceId && r.toDeviceId === a.toDeviceId)) await ctx.db.delete(r._id);
    return ctx.db.insert("pairRequests", { ...a, status: "pending", createdAt: now, expiresAt: now + PAIR_TTL });
  },
});

/** Pending requests addressed to this Mac, with the requester's public key to seal the reply to. Also a heartbeat. */
export const pairInbox = internalMutation({
  args: { userId: v.id("users"), deviceId: v.string() },
  handler: async (ctx, { userId, deviceId }) => {
    const now = Date.now();
    const self = await ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceId", deviceId)).unique();
    if (self && now - self.lastSeen > TOUCH_EVERY / 4) await ctx.db.patch(self._id, { lastSeen: now });
    const out = [];
    for (const r of await ctx.db.query("pairRequests").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
      if (r.toDeviceId !== deviceId || r.status !== "pending" || r.expiresAt < now) continue;
      const from = await ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceId", r.fromDeviceId)).unique();
      if (from) out.push({ id: r._id, fromDeviceId: r.fromDeviceId, fromName: from.name, publicKey: from.publicKey });
    }
    return out;
  },
});

export const respondPair = internalMutation({
  args: { userId: v.id("users"), deviceId: v.string(), id: v.string(), sealed: v.string() },
  handler: async (ctx, { userId, deviceId, id, sealed }) => {
    const nid = ctx.db.normalizeId("pairRequests", id);
    const r = nid && (await ctx.db.get(nid));
    if (!r || r.userId !== userId || r.toDeviceId !== deviceId || r.status !== "pending") throw new Error("No such request");
    await ctx.db.patch(r._id, { status: "sealed", sealed });
  },
});

export const pairResult = internalMutation({
  args: { userId: v.id("users"), deviceId: v.string(), id: v.string() },
  handler: async (ctx, { userId, deviceId, id }) => {
    const nid = ctx.db.normalizeId("pairRequests", id);
    const r = nid && (await ctx.db.get(nid));
    if (!r || r.userId !== userId || r.fromDeviceId !== deviceId) return { status: "gone" as const };
    if (r.expiresAt < Date.now()) return { status: "expired" as const };
    if (r.status !== "sealed" || !r.sealed) return { status: "pending" as const };
    const to = await ctx.db.query("macs").withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceId", r.toDeviceId)).unique();
    await ctx.db.delete(r._id); // one read, then gone
    return { status: "sealed" as const, sealed: r.sealed, publicKey: to?.publicKey ?? null };
  },
});

/* -------------------------------------------------------------- waitlist */
export const joinWaitlist = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const row = await ctx.db.query("waitlist").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (row) return { added: false };
    await ctx.db.insert("waitlist", { email, createdAt: Date.now() });
    return { added: true };
  },
});

/* --------------------------------------------------------------- cleanup */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const t of ["challenges", "magicLinks", "deviceCodes", "pairRequests"] as const)
      for (const r of await ctx.db.query(t).take(500)) if (r.expiresAt < now - DAY) (await ctx.db.delete(r._id), n++);
    for (const r of await ctx.db.query("sessions").take(1000)) if (r.expiresAt < now) (await ctx.db.delete(r._id), n++);
    for (const r of await ctx.db.query("rateLimits").take(1000)) if (r.windowStart < now - DAY) (await ctx.db.delete(r._id), n++);
    return n;
  },
});

export type UserId = Id<"users">;
