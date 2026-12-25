// Talks to Slack with the person's own token, straight from this Mac. Every call here only reads.
// The token belongs to a Slack app they made in their own workspace, so there is no Full Circle
// server in between and nobody to share it with.
import { sleep } from "../util.mjs";

export const secretFor = (team) => `slack:${team}`;

/** Read-only, and only as the person. Nothing here can post, react, or change anything. */
export const SCOPES = ["channels:history", "groups:history", "im:history", "mpim:history", "channels:read", "groups:read", "im:read", "mpim:read", "users:read", "team:read", "search:read"];

/** Opens Slack's "create an app" page with everything filled in. */
export const createAppUrl = () =>
  `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(
    JSON.stringify({
      display_information: { name: "Full Circle", description: "Lets Full Circle on my Mac read my messages. Read-only." },
      oauth_config: { scopes: { user: SCOPES } },
      settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
    }),
  )}`;

const SAY = {
  invalid_auth: "Slack didn't accept that token. Copy it again",
  not_authed: "Slack didn't accept that token. Copy it again",
  token_revoked: "That token was turned off in Slack. Add the workspace again",
  token_expired: "That token ran out. Add the workspace again",
  account_inactive: "That Slack account is no longer active",
  missing_scope: "That token can't read messages. Install the app again and copy the new token",
  org_login_required: "Slack needs you to sign in to that workspace first",
};
export const sayError = (code) => SAY[code] || `Slack said no (${code})`;
export class SlackError extends Error {
  constructor(code) {
    super(sayError(code));
    this.code = code;
  }
}

/** call(method, args) for one workspace. Waits when Slack asks it to, up to the deadline. */
export function client(token, { fetch = globalThis.fetch, deadline = Infinity } = {}) {
  const call = async (method, args = {}, tries = 4) => {
    const body = new URLSearchParams(Object.entries(args).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    let res;
    try {
      res = await fetch(`https://slack.com/api/${method}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error("Couldn't reach Slack. Check your connection");
    }
    if (res.status === 429) {
      const wait = (Number(res.headers.get("retry-after")) || 5) * 1000;
      if (tries > 1 && Date.now() + wait < deadline) return await sleep(wait), call(method, args, tries - 1);
      throw new SlackError("ratelimited");
    }
    const json = await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }));
    if (!json.ok) throw new SlackError(json.error || "unknown");
    return json;
  };
  /** Every page of a list, or as many as `most` allows. */
  call.all = async (method, args, key, most = 20) => {
    const out = [];
    let cursor;
    for (let i = 0; i < most; i++) {
      const r = await call(method, { ...args, cursor });
      out.push(...(r[key] || []));
      cursor = r.response_metadata?.next_cursor;
      if (!cursor) break;
    }
    return out;
  };
  return call;
}

/** Who a pasted token belongs to: { team, name, domain, user, userName }. Throws in plain words when it won't do. */
export async function checkToken(token, opts) {
  const t = String(token || "").trim();
  if (/^xoxb-/.test(t)) throw new Error("That's the bot token. Copy the User OAuth Token, it starts with xoxp-");
  if (!/^xoxp-/.test(t)) throw new Error("That doesn't look like a Slack user token. It starts with xoxp-");
  const call = client(t, opts);
  const who = await call("auth.test");
  // Fails here, not later in the background, when a scope is missing.
  await call("users.conversations", { types: "im", limit: 1 });
  return { team: who.team_id, name: who.team, domain: String(who.url || "").replace(/^https:\/\/|\/$/g, ""), user: who.user_id, userName: who.user };
}
