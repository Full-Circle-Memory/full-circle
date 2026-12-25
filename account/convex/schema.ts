// Full Circle accounts. Holds identity, Mac registrations and encrypted
// settings backups. Never context data: no items, messages, notes, or read logs.
// Every bearer secret (session token, magic link, device code) is stored only as a SHA-256 hash.
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({ email: v.string(), emailVerified: v.boolean(), createdAt: v.number() }).index("by_email", ["email"]),
  passkeys: defineTable({
    userId: v.id("users"),
    credentialId: v.string(),
    publicKey: v.string(), // base64url COSE key
    counter: v.number(),
    transports: v.optional(v.array(v.string())),
    createdAt: v.number(),
  })
    .index("by_credential", ["credentialId"])
    .index("by_user", ["userId"]),
  sessions: defineTable({
    tokenHash: v.string(),
    userId: v.id("users"),
    kind: v.union(v.literal("mac"), v.literal("web")),
    deviceName: v.string(),
    createdAt: v.number(),
    lastSeen: v.number(),
    expiresAt: v.number(),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_user", ["userId"]),
  challenges: defineTable({
    challenge: v.string(),
    kind: v.union(v.literal("register"), v.literal("login")),
    email: v.optional(v.string()),
    userId: v.optional(v.id("users")),
    expiresAt: v.number(),
  }),
  magicLinks: defineTable({ tokenHash: v.string(), email: v.string(), next: v.string(), expiresAt: v.number(), used: v.boolean() })
    .index("by_hash", ["tokenHash"])
    .index("by_email", ["email"]),
  deviceCodes: defineTable({
    deviceCodeHash: v.string(),
    userCode: v.string(),
    deviceName: v.string(),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("used"), v.literal("denied")),
    userId: v.optional(v.id("users")),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_hash", ["deviceCodeHash"])
    .index("by_user_code", ["userCode"])
    .index("by_user", ["userId"]),
  macs: defineTable({
    userId: v.id("users"),
    deviceId: v.string(),
    name: v.string(),
    model: v.optional(v.string()),
    publicKey: v.string(), // X25519 raw, base64url. Used only to seal one-time pairing codes.
    lastSeen: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_device", ["userId", "deviceId"]),
  pairRequests: defineTable({
    userId: v.id("users"),
    fromDeviceId: v.string(),
    toDeviceId: v.string(),
    status: v.union(v.literal("pending"), v.literal("sealed"), v.literal("done")),
    sealed: v.optional(v.string()), // ciphertext only; the server cannot open it
    createdAt: v.number(),
    expiresAt: v.number(),
  }).index("by_user", ["userId"]),
  backups: defineTable({ userId: v.id("users"), ciphertext: v.string(), updatedAt: v.number() }).index("by_user", ["userId"]),
  waitlist: defineTable({ email: v.string(), createdAt: v.number() }).index("by_email", ["email"]),
  rateLimits: defineTable({ key: v.string(), windowStart: v.number(), count: v.number() }).index("by_key", ["key"]),
});
