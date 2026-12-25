// Small helpers for the HTTP layer. Runs in the default Convex runtime (Web Crypto, fetch).
import { isoBase64URL } from "@simplewebauthn/server/helpers";

export const SITE = (process.env.CONVEX_SITE_URL || "").replace(/\/$/, "");
export const RP_ID = SITE ? new URL(SITE).hostname : "localhost";
export const DEPLOYMENT = (process.env.CONVEX_CLOUD_URL || "").replace(/^https?:\/\//, "").split(".")[0];

/**
 * Dev deployments where DEV_ECHO_MAGIC_LINK=1 may return the sign-in link in the JSON response
 * (end to end tests only). Any other deployment, including production, ignores the variable.
 */
const DEV_DEPLOYMENTS = new Set<string>(["whimsical-caribou-384"]);
export const echoMagicLink = () => process.env.DEV_ECHO_MAGIC_LINK === "1" && DEV_DEPLOYMENTS.has(DEPLOYMENT);
export const mailEnabled = () => !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

export async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return isoBase64URL.fromBuffer(new Uint8Array(d));
}

export function randomToken(bytes = 32) {
  return isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(bytes)));
}

const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"; // no vowels, no look-alikes
export function userCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  const s = Array.from(r, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const cleanUserCode = (s: unknown) => {
  const c = String(s || "").toUpperCase().replace(/[^A-Z]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : null;
};

export function cleanEmail(s: unknown) {
  const e = String(s || "").trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(e) ? e : null;
}

export function clientIp(req: Request) {
  const h = req.headers;
  return (h.get("cf-connecting-ip") || h.get("x-real-ip") || (h.get("x-forwarded-for") || "").split(",")[0] || "unknown").trim();
}

export function cookie(req: Request, name: string) {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export const SESSION_COOKIE = "__Host-oc_session";
export const sessionCookie = (token: string, maxAgeSec: number) =>
  `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}`;

export function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
}

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendMagicEmail(to: string, link: string) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [to],
      subject: "Sign in to Full Circle",
      text: `Open this link to sign in to your Full Circle account. It works once and expires in 15 minutes.\n\n${link}\n\nIf you did not ask for this, ignore this email.`,
      html: `<p>Open this link to sign in to your Full Circle account. It works once and expires in 15 minutes.</p><p><a href="${esc(link)}">Sign in to Full Circle</a></p><p>If you did not ask for this, ignore this email.</p>`,
    }),
  });
  if (!r.ok) throw new Error(`Email failed (${r.status})`);
}
