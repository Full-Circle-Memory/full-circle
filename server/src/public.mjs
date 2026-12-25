// The only part of Full Circle the internet can reach, and only when the owner turned it on
// (setting "public_url", see routes/remote.mjs). Its own listener on 127.0.0.1, separate from the
// app's, that Tailscale Funnel or another tunnel forwards to. It serves sign-in discovery, the
// sign-in pages, tokens and MCP. Everything else is a 404: the app, its API and the private links
// are not on this port. Pages use no cookies and no scripts.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOAuth, publicLimits, SCOPES } from "./oauth.mjs";
import { connector } from "./registry.mjs";
import { readBody } from "./security.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ICONS = path.resolve(here, "../icons");
const MAX_BODY = 256 << 10;
const BODY_MS = 5000; // to send a form or a message
const OPEN = { each: 8, all: 100 }; // bodies being read before we know who is asking. The port takes 200, so MCP keeps room
const MCP_ORIGINS = new Set(["https://claude.ai", "https://claude.com", "https://chatgpt.com"]);

export function createPublic({ store, policy, mcp, port, log = () => {}, web, limits, now }) {
  const oauth = createOAuth(store, { now });
  const limit = publicLimits(limits);
  const font = web && [path.join(web, "fonts/Inter-100-900-latin.woff2")].find((f) => fs.existsSync(f));
  let server = null;
  const open = new Map(); // address -> bodies being read
  let opened = 0;

  /** A body from someone we don't know yet. Answers and returns null when it is too big, too slow or one of too many. */
  async function strangersBody(req, res, ip) {
    const n = open.get(ip) || 0;
    if (n >= OPEN.each || opened >= OPEN.all) return tooMany(res), null;
    open.set(ip, n + 1);
    opened++;
    try {
      return await bodyOf(req, res);
    } finally {
      opened--;
      if (open.get(ip) > 1) open.set(ip, open.get(ip) - 1);
      else open.delete(ip);
    }
  }

  /** The public address, split: { host, origin, base: "/one-context" }. */
  function site() {
    const raw = oauth.publicUrl();
    if (!raw) return null;
    const u = new URL(raw);
    return { url: raw, host: u.host, origin: u.origin, base: u.pathname.replace(/\/$/, "") };
  }

  const metadata = (s) => ({
    issuer: s.url,
    authorization_endpoint: `${s.url}/authorize`,
    token_endpoint: `${s.url}/token`,
    registration_endpoint: `${s.url}/register`,
    revocation_endpoint: `${s.url}/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: SCOPES,
    authorization_response_iss_parameter_supported: true,
  });
  const protectedResource = () => ({
    resource: oauth.resource(),
    authorization_servers: [oauth.publicUrl()],
    scopes_supported: ["memory:read"],
    bearer_methods_supported: ["header"],
    resource_name: "Full Circle",
  });
  const prmUrl = (s) => `${s.origin}/.well-known/oauth-protected-resource${s.base}/mcp`;

  async function handle(req, res) {
    const s = site();
    for (const [k, v] of Object.entries({ "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" })) res.setHeader(k, v);
    if (!s || String(req.headers.host || "").toLowerCase() !== s.host) return json(res, 404, { error: "not found" });
    const [rawPath, query = ""] = String(req.url || "/").split("?");
    const ip = clientIp(req);
    const wk = (name) => [`/.well-known/${name}${s.base}`, `${s.base}/.well-known/${name}`];
    const is = (...paths) => paths.includes(rawPath);

    /* --- discovery: public by design, any page may read it */
    const doc = is(...wk("oauth-authorization-server"), ...wk("openid-configuration"))
      ? metadata(s)
      : is(`/.well-known/oauth-protected-resource${s.base}/mcp`, `${s.base}/mcp/.well-known/oauth-protected-resource`, ...wk("oauth-protected-resource"))
        ? protectedResource()
        : null;
    if (doc) {
      res.setHeader("access-control-allow-origin", "*");
      if (req.method === "OPTIONS") return res.writeHead(204, { "access-control-allow-methods": "GET", "access-control-allow-headers": "MCP-Protocol-Version" }).end();
      return req.method === "GET" || req.method === "HEAD" ? json(res, 200, doc) : json(res, 405, { error: "method not allowed" }, { allow: "GET" });
    }

    if (!rawPath.startsWith(`${s.base}/`)) return json(res, 404, { error: "not found" });
    const route = rawPath.slice(s.base.length);

    /* --- MCP: a live access token or nothing. Checked before any body is read. */
    if (route === "/mcp") {
      const origin = req.headers.origin;
      if (origin !== undefined && !MCP_ORIGINS.has(origin)) return json(res, 403, { error: "forbidden origin" });
      const given = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""))?.[1];
      const ai = oauth.aiFor(given);
      if (!ai) {
        if (given && !limit.mcp.hit(ip)) return tooMany(res);
        return json(res, 401, { error: given ? "invalid_token" : "unauthorized", error_description: "Sign in to Full Circle" }, { "www-authenticate": `Bearer ${given ? 'error="invalid_token", ' : ""}resource_metadata="${prmUrl(s)}", scope="memory:read"` });
      }
      const body = req.method === "POST" ? await bodyOf(req, res) : "";
      if (body === null) return;
      return mcp.serve(req, res, ai, body);
    }

    if (req.method === "GET") {
      if (!limit.pages.hit(ip)) return tooMany(res);
      if (route === "/authorize") return start(res, s, fields(new URLSearchParams(query)));
      if (route === "/inter.woff2" && font) return res.writeHead(200, { "content-type": "font/woff2", "cache-control": "public, max-age=604800" }).end(fs.readFileSync(font));
      // Citations from an AI point here. The same page for every id: it says nothing about what exists.
      if (/^\/open\/\d{1,15}$/.test(route)) return page(res, 200, "Open this on your Mac", `<h1>This is in your Full Circle</h1><p>It lives on your Mac, not on the web. Open the Full Circle app there to see it.</p>`);
      return json(res, 404, { error: "not found" });
    }
    if (req.method !== "POST" || !["/authorize", "/consent", "/register", "/token", "/revoke"].includes(route)) return json(res, 404, { error: "not found" });
    if (route === "/register" && !limit.register.hit(ip)) return tooMany(res);
    if ((route === "/authorize" || route === "/consent") && !limit.approve.hit(ip)) return tooMany(res);
    const body = await strangersBody(req, res, ip);
    if (body === null) return;
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();

    if (route === "/register") {
      if (type !== "application/json") return json(res, 400, { error: "invalid_client_metadata", error_description: "Send JSON" });
      let meta = null;
      try {
        meta = JSON.parse(body);
      } catch {}
      return json(res, 201, oauth.register(meta));
    }
    // Everything else is a form.
    if (type !== "application/x-www-form-urlencoded") return json(res, 400, { error: "invalid_request", error_description: "Send a form" });
    const params = new URLSearchParams(body);
    if (route === "/token") {
      try {
        return json(res, 200, oauth.token(fields(params)));
      } catch (e) {
        // A good token always works. Only wrong ones count.
        if (e.oauth && !limit.token.hit(ip)) return tooMany(res);
        throw e;
      }
    }
    if (route === "/revoke") {
      oauth.revoke(params.get("token"));
      return json(res, 200, {});
    }
    // The two pages only take a form this site served.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== s.origin) return json(res, 403, { error: "forbidden origin" });
    return route === "/authorize" ? checkCode(res, s, params) : consent(res, params);
  }

  /* ------------------------------------------------------------ the pages */

  /** A bad request from an app: tell the app when we know where it lives, else tell the person. */
  function refuse(res, e) {
    if (e.request) return go(res, oauth.redirectTo(e.request, { error: e.oauth, error_description: e.message }));
    if (e.page) return page(res, 400, "Can't connect", `<h1>This link doesn't work</h1><p>Go back to the app you came from, remove Full Circle there and add it again.</p>`);
    throw e;
  }

  /** Step one: who is asking, and a code only someone at the Mac can get. */
  function start(res, s, q, { status = 200, error } = {}) {
    let r;
    try {
      r = oauth.checkRequest(q);
    } catch (e) {
      return refuse(res, e);
    }
    const keep = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "resource", "scope"]
      .filter((k) => q[k] !== undefined)
      .map((k) => `<input type="hidden" name="${k}" value="${esc(q[k])}">`)
      .join("");
    return page(
      res,
      status,
      `Connect ${short(r)}`,
      `${logo(r)}<h1>Connect ${esc(short(r))} to Full Circle</h1>
      <p>${r.app === "computer" ? `It calls itself ${r.clientName ? `“${esc(r.clientName)}”` : "nothing"}. Go on only if you just started this on this computer.` : `Go on only if you just started this in ${esc(r.name)}.`}</p>
      <form method="post" action="${s.base}/authorize">${keep}
        <label class="field" for="code">Code from Full Circle on your Mac</label>
        <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="1234 5678" maxlength="12" required autofocus${error ? ' aria-invalid="true" aria-describedby="hint"' : ' aria-describedby="hint"'}>
        <p id="hint" class="${error ? "hint bad" : "hint"}"${error ? ' role="alert"' : ""}>${error || "In the app, open Settings and choose Get a code."}</p>
        <div class="actions"><button class="primary">Continue</button><button name="cancel" value="1" formnovalidate>Cancel</button></div>
      </form>`,
    );
  }

  function checkCode(res, s, params) {
    let q, r;
    try {
      q = fields(params);
      r = oauth.checkRequest(q);
    } catch (e) {
      return refuse(res, e);
    }
    if (q.cancel) return cancelled(res, r);
    if (!oauth.useOwnerCode(q.code)) return start(res, s, q, { status: 403, error: "That code is wrong or too old. Get a new one in Settings." });
    return choose(res, r);
  }

  /** Step two: what this AI may read. */
  function choose(res, r, { status = 200, error, chosen } = {}) {
    const list = policy.visible();
    if (!list.length) return page(res, 200, "Nothing to share yet", `<h1>Nothing to share yet</h1><p>Turn on a source in Full Circle on your Mac, then connect ${esc(short(r))} again.</p>`);
    const rows = list
      .map(({ id, name }) => {
        const c = connector(id);
        const on = chosen ? chosen.includes(id) : !c.private;
        return `<label class="row">${icon(c.catalog || id)}<span>${esc(name)}</span><input type="checkbox" name="sources" value="${esc(id)}"${on ? " checked" : ""}><i></i></label>`;
      })
      .join("");
    return page(
      res,
      status,
      `Connect ${short(r)}`,
      `${logo(r)}<h1>What can ${esc(short(r))} read?</h1>
      ${error ? `<p class="bad" role="alert">${error}</p>` : `<p>You can disconnect it any time in Full Circle.</p>`}
      <form method="post" action="${site().base}/consent"><input type="hidden" name="ticket" value="${oauth.newTicket(r)}">
        <div class="list">${rows}</div>
        <div class="actions stick"><button class="primary">Connect ${esc(short(r))}</button><button name="cancel" value="1">Cancel</button></div>
      </form>`,
    );
  }

  function consent(res, params) {
    const r = oauth.useTicket(params.get("ticket"));
    if (!r) return page(res, 400, "Start again", `<h1>That took too long</h1><p>Go back to the app you came from and connect again.</p>`);
    if (params.get("cancel")) return cancelled(res, r);
    const open = new Set(policy.visible().map((x) => x.id));
    const sources = [...new Set(params.getAll("sources"))].filter((id) => open.has(id));
    if (!sources.length) return choose(res, r, { status: 400, error: "Turn on at least one source.", chosen: [] });
    return go(res, oauth.redirectTo(r, { code: oauth.approve(r, sources) }));
  }
  const cancelled = (res, r) => go(res, oauth.redirectTo(r, { error: "access_denied", error_description: "The owner said no" }));

  function page(res, status, title, body) {
    const nonce = crypto.randomBytes(16).toString("base64");
    // No form-action: Chrome applies it to the redirect back to the app too, and would block it.
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
    });
    const face = font ? `@font-face{font-family:Inter;src:url(${site().base}/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}` : "";
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style nonce="${nonce}">${face}${CSS}</style></head><body><main>${body}</main></body></html>`);
  }

  /* ------------------------------------------------------------ listening */

  /** Open or close the port to match the setting. Safe to call any time. */
  function apply() {
    if (!oauth.publicUrl()) return stop();
    oauth.prune();
    if (server) return;
    server = http.createServer({ headersTimeout: 10_000, requestTimeout: 30_000, maxHeaderSize: 16 << 10 }, (req, res) => {
      handle(req, res).catch((e) => {
        if (e.oauth) return json(res, e.status, { error: e.oauth, error_description: e.message });
        log("[public]", e);
        if (!res.headersSent) return json(res, 500, { error: "server_error" });
        res.end();
      });
    });
    server.maxConnections = 200;
    server.on("error", (e) => {
      log("[public]", e.code === "EADDRINUSE" ? `Port ${port} is busy, web AIs can't connect` : e.message);
      server = null;
    });
    server.listen(port, "127.0.0.1", () => log(`Web connector on 127.0.0.1:${port}`));
  }
  function stop() {
    server?.close();
    server?.closeAllConnections();
    server = null;
  }
  const daily = setInterval(() => oauth.publicUrl() && oauth.prune(), 24 * 3600e3);
  daily.unref();

  return { oauth, apply, stop, handle, listening: () => !!server?.listening };
}

/* ------------------------------------------------------------------ helpers */

/** The body, or null after answering: too big, or not here in time. */
async function bodyOf(req, res) {
  let late;
  const slow = new Promise((r) => (late = setTimeout(r, BODY_MS, false)));
  const body = await Promise.race([readBody(req, MAX_BODY), slow]);
  clearTimeout(late);
  if (typeof body === "string") return body;
  if (body === null) tooLarge(res);
  else json(res, 408, { error: "request timeout" }, { connection: "close" });
  res.once("finish", () => req.destroy());
  return null;
}

/**
 * The caller's address as the tunnel saw it. The tunnel appends, so only the last hop is trustworthy.
 * One home or phone has a whole IPv6 /64 to pick from, so that counts as one address.
 */
export function clientIp(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",").at(-1).trim() || req.socket?.remoteAddress || "local";
  if (!net.isIPv6(ip) || /^::ffff:/i.test(ip)) return ip;
  const [head, tail] = ip.toLowerCase().split("%")[0].split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const all = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
}

/** Parameters as an object. OAuth forbids sending one twice. */
function fields(params) {
  const out = Object.create(null);
  for (const [k, v] of params) {
    if (k in out) throw Object.assign(new Error("A parameter was sent twice"), { oauth: "invalid_request", status: 400, page: true });
    out[k] = v;
  }
  return out;
}

const json = (res, status, o, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(o));
const go = (res, to) => res.writeHead(303, { location: to }).end();
const tooMany = (res) => json(res, 429, { error: "slow_down", error_description: "Too many tries. Wait a few minutes." }, { "retry-after": "600", connection: "close" });
const tooLarge = (res) => json(res, 413, { error: "request too large" }, { connection: "close" });

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Any app can call itself Claude, so one on a computer never goes by the name it gave.
const short = (r) => (r.app === "computer" ? "an app on this computer" : r.name);

const pics = new Map();
/** Logos ship with the server and go in as data, so the page loads nothing. */
function icon(id, cls = "") {
  const key = String(id).replace(/[^a-z0-9_-]/gi, "");
  if (!pics.has(key)) {
    const f = path.join(ICONS, `${key}.png`);
    pics.set(key, fs.existsSync(f) ? `data:image/png;base64,${fs.readFileSync(f).toString("base64")}` : "");
  }
  return pics.get(key) ? `<img class="${cls}" src="${pics.get(key)}" alt="">` : `<b class="${cls}"></b>`;
}
const MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.577 18.526A10 10 0 1 1 19.577 5.474L15.607 8.254A5.2 5.2 0 1 0 15.607 15.746ZM20.724 7.112A10 10 0 0 1 20.724 16.888L16.754 14.108A5.2 5.2 0 0 0 16.754 9.892Z"/></svg>';
const logo = (r) => `<div class="logos">${r.app === "computer" ? "" : icon(r.client, "app")}${MARK}</div>`;

const CSS = `
:root{color-scheme:light dark;--bg:#f7f7f7;--card:#fff;--ink:#0a0a0a;--soft:#737373;--field:#fff;--line:#d4d4d4;--off:#d4d4d4;--quiet:#f0f0f0;--blue:#2563eb;--bad:#dc2626}
@media(prefers-color-scheme:dark){:root{--bg:#121212;--card:#1c1c1c;--ink:#fafafa;--soft:#a3a3a3;--field:#262626;--line:#404040;--off:#525252;--quiet:#2a2a2a;--blue:#3b82f6;--bad:#f87171}}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--ink);font:400 15px/22px Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;min-height:100dvh;display:grid;place-items:center;padding:24px 16px}
main{width:100%;max-width:420px;background:var(--card);border-radius:20px;padding:32px 28px 24px}
.logos{display:flex;align-items:center;gap:14px;margin-bottom:20px;height:40px}
.logos img{width:40px;height:40px;border-radius:10px}.logos svg{width:36px;height:36px}
h1{font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em;margin-bottom:6px;text-wrap:balance}
p{color:var(--soft)}
form{margin-top:24px}
.field{display:block;font-weight:500;margin-bottom:8px}
#code{width:100%;height:48px;border:1px solid var(--line);border-radius:12px;background:var(--field);color:var(--ink);font:500 20px/28px Inter,-apple-system,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:.06em;padding:0 14px;outline:0}
#code::placeholder{color:var(--soft);opacity:.5}
#code:focus{border-color:var(--blue);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 25%,transparent)}
#code[aria-invalid]{border-color:var(--bad)}#code[aria-invalid]:focus{box-shadow:0 0 0 3px color-mix(in srgb,var(--bad) 25%,transparent)}
.hint{font-size:13px;line-height:18px;margin-top:8px;min-height:36px}.bad{color:var(--bad)}
.actions{display:flex;flex-direction:row-reverse;gap:8px;margin-top:16px}
button{flex:1;height:44px;border:0;border-radius:12px;background:var(--quiet);color:var(--ink);font:500 15px/22px Inter,-apple-system,sans-serif;cursor:pointer}
button.primary{flex:2;background:#2563eb;color:#fff}
button:hover{filter:brightness(.96)}
button:focus-visible,.row:has(input:focus-visible){outline:2px solid var(--blue);outline-offset:2px}
.list{margin:0 -10px}
.row{display:flex;align-items:center;gap:12px;min-height:48px;padding:0 10px;border-radius:12px;cursor:pointer}
.row:hover{background:color-mix(in srgb,var(--quiet) 60%,transparent)}
.row img,.row b{width:28px;height:28px;border-radius:7px;flex:none}.row b{background:var(--quiet)}
.row span{flex:1;min-width:0;overflow-wrap:anywhere}
.row input{position:absolute;opacity:0;pointer-events:none}
.row i{width:42px;height:24px;border-radius:12px;background:var(--off);position:relative;flex:none;transition:background .15s}
.row i::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:9px;background:#fff;transition:transform .15s}
.row input:checked+i{background:var(--blue)}.row input:checked+i::after{transform:translateX(18px)}
.stick{position:sticky;bottom:0;background:var(--card);padding:12px 0 24px;margin:8px 0 -24px}
@media(max-width:480px){body{padding:0;place-items:start stretch;background:var(--card)}main{max-width:none;border-radius:0;padding:28px 20px 24px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;
