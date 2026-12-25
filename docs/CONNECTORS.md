# Claude and ChatGPT on the web

Full Circle can be added to claude.ai (and so the Claude phone apps) and to ChatGPT as a custom
connector. The AI runs in the vendor's cloud, so it needs a public HTTPS address for this Mac and a
way to sign in. This is the version for one person: your Mac answers, through Tailscale Funnel.
A hosted relay for everyone else is not built.

## Use it

1. Turn on Funnel for the Mac in your Tailscale admin console, once.
2. `node scripts/remote.mjs on` prints the public base. The app's Settings then shows the address,
   an on and off switch, and Get a code. `off` removes the paths again.
3. Claude: claude.ai, Customize, Connectors, +, Add custom connector. Paste the address. Press
   Connect.
4. ChatGPT: chatgpt.com/plugins, +, Add custom MCP server. Paste the address, pick OAuth, create it,
   then @-mention it in a chat.
5. The page that opens asks for a code. Get it in Full Circle, Settings, Get a code. Then pick what
   this AI can read.

It shows up in Settings with your other AI apps. Disconnect cuts it off at once. Adding it again
replaces the old sign-in.

Any public HTTPS tunnel works if it forwards the four paths below to `127.0.0.1:47617` and keeps the
Host header. Then `POST /api/remote {"url": "https://your.host/one-context"}`.

## What is public

A second listener, `server/src/public.mjs`, on `127.0.0.1:47617`. The app, its API and the private
links stay on 47615 and are not on it. It only listens while the switch is on.

| Path | What | Who |
| --- | --- | --- |
| `/.well-known/oauth-protected-resource/one-context/mcp` | Where to sign in (RFC 9728) | Anyone |
| `/.well-known/oauth-authorization-server/one-context`, `/.well-known/openid-configuration/one-context` | How to sign in (RFC 8414) | Anyone |
| `/one-context/register` | Client registration (RFC 7591) | Anyone, but only Claude, ChatGPT and loopback return addresses |
| `/one-context/authorize`, `/one-context/consent` | The sign-in page, then the source list | A registered client's request, then the Mac's code |
| `/one-context/token`, `/one-context/revoke` | Tokens (PKCE S256), revoke (RFC 7009) | A valid code or token |
| `/one-context/mcp` | MCP over streamable HTTP | A live access token |
| `/one-context/open/<id>` | Where citations point. The same "open your Mac" page for every id | Anyone |

Funnel mounts exactly `/one-context` and the three `/.well-known/<name>/one-context` paths on port
443, next to whatever else the Mac already serves. Port 443 is not a choice: Claude reaches no other.

## Sign-in

- **Proof that it's you**: an 8-digit code the app makes, good once, for 10 minutes, dead after 50
  wrong tries. Only the app's own API can make one. There is no approve button without it.
- **What it can read**: picked per AI on the sign-in page. Private sources (Health, Lunch Money and
  others marked private) start unticked there. A source switched off in the app is off for everyone.
- **Tokens**: code 2 minutes, access 1 hour, refresh 30 days and replaced on every use. A replaced
  refresh token works for one more minute, up to three times, in case the answer got lost. Only the
  first answer that gets used goes on. Later use of any other ends the sign-in.
  SQLite holds SHA-256 hashes only. Nothing is in the Keychain because nothing needs reading back.
- **Return addresses** are a fixed list. The page names the app from that address, never from the
  name a client gives itself.

### Where sign-in should live

On the Mac for now: one owner, no account needed, no server that costs money, and no third place
that could hand out keys. The long-term home is the account backend (`account/convex`): passkey
instead of a code, one issuer for the hosted relay, and sign-in that works while the Mac sleeps.
`oauth.mjs` keeps the rules apart from HTTP so that move is a new issuer in the metadata plus a token
check on the Mac.

## Tools

The same tools as local AIs, plus `fetch`. `search` returns `results: [{id, title, url, text}]` and
`fetch` returns `{id, title, text, url, metadata}`, as `structuredContent` and as JSON text, which is
the shape ChatGPT's deep research reads. All tools are marked read-only, or ChatGPT asks before each
call. Answers to web AIs stop at 100,000 characters, under Claude's limit of about 150,000. Every read, blocked
ones too, is in the read log under that AI's name.

## What the vendors ask for (checked 2026-12-24)

**Claude**
- Callback `https://claude.ai/api/mcp/auth_callback` on web, desktop and phone. Claude Code uses
  `http://localhost:<port>/callback`.
- Port 443 only. Needs a 401 with `WWW-Authenticate: Bearer resource_metadata="..."`. `resource` must
  equal the address as typed. Only the first authorization server is used.
- Registers with DCR on each new connection, or a client metadata document (CIMD) when advertised.
  We advertise DCR only.
- Refreshes on a 401 or up to 5 minutes early. 10 second limit on discovery, register and token.
- Tool answers up to about 150,000 characters, 240 seconds.
- Calls come from 160.79.104.0/21 and 153.61.208.0/20. We don't filter on it: a browser opens the
  sign-in page, and the list can change.
- Works in the Claude phone apps once added on the web. Free plans get one custom connector.

Sources: [authentication](https://claude.com/docs/connectors/building/authentication),
[building connectors](https://claude.com/docs/connectors/building),
[custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[IP addresses](https://platform.claude.com/docs/en/api/ip-addresses).

**ChatGPT**
- Callback `https://chatgpt.com/connector_platform_oauth_redirect` when the server returns `iss` on
  every answer (we do), else `https://chatgpt.com/connector/oauth/<id>`. Both are allowed.
- S256, `resource` on authorize and token, `offline_access` in `scopes_supported` for refresh.
- `readOnlyHint`, `destructiveHint` and `openWorldHint` on every tool.
- Help pages say custom MCP apps are **web only, not in the phone app**. They name Business,
  Enterprise and Edu plans. Plus and Pro are not stated.
- After a metadata change, delete the app in ChatGPT and add it again.

Sources: [auth](https://developers.openai.com/apps-sdk/build/auth),
[connect](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt),
[search and fetch](https://developers.openai.com/api/docs/mcp),
[developer mode](https://developers.openai.com/api/docs/guides/developer-mode),
[help article](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt).

**MCP**: [authorization, 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).
The 2026-07-28 revision deprecates DCR but keeps it for compatibility. Add CIMD before it goes.

## Tested for real (2026-12-24)

- **Yes**: the official MCP client over the public address, found through public DNS: refused without
  a token, registered, signed in with a code from the app, listed 17 tools, searched, fetched, was
  kept out of a source it wasn't given, refreshed, and was cut off by Disconnect. Done with a local
  return address and with Claude's and ChatGPT's. The sign-in pages ran in Chromium and sent it on
  to claude.ai. A server elsewhere read the discovery files. A made-up `X-Forwarded-For` didn't get
  past the limits, and the switch closed the port.
- **Not yet**: adding it inside claude.ai, the Claude phone app or ChatGPT. That needs a logged-in
  account.

## Known limits

- The address is shared with anything else the Mac serves on it. We set no cookies, so a neighbour
  page has nothing to steal, but an own hostname is cleaner.
- The Mac must be awake.
- Someone could send you a sign-in link they started. The page says to go on only if you just started
  this. Claude and ChatGPT also tie the answer to the browser that asked.
- **A copy of the sign-in page could pass your code on.** A code you type on a fake page can be used
  by whoever made it. The app says which address is the real one, next to the code, and tells you
  when an AI signs in, with a way to cut it off. Passkeys are the real answer: they don't work on
  another address. That comes with the account backend.
- Enough computers together could still burn a live code or keep the page busy. Get another code.
- What an AI reads goes to its maker, under their terms.
- A person's or project's name in the graph can come from a source you didn't share. Summaries,
  roles and links are held back for web AIs unless every source behind them is shared.
