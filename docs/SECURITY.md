# Full Circle security

Full Circle copies a person's private life (messages, mail, calendar, notes, photos metadata,
browsing, coding sessions) into one SQLite file on their Mac and lets AI apps read parts of it.
That makes it a high-value target. This page says what we protect, how, and where the limits are.

Last audit: 2026-12-21 (server, native shell, stdio bridge). Tests: `cd server && npm test`
(`test/security.test.mjs` covers the items below).

Permission model, from 2026-12-21: source-level. The Sources switches are the only permission.
The per-AI matrix and the Titles level are gone. One exception from 2026-12-24: an AI on the web also
needs the source picked for it at sign-in.

## What we protect

| Asset | Where it lives |
| --- | --- |
| The index (every item, its text, the search index) | `~/Library/Application Support/One Context/context.db` (+ `-wal`, `-shm`) |
| Activity log (what each AI asked, what it got) | same database |
| Caches (voice memo transcripts, photo labels, all made on this Mac) | same database, `cache` table |
| Per-AI MCP tokens | Keychain `mcp:<aiId>`; the database keeps a SHA-256 hash |
| Peer sync tokens (shared with each paired Mac) | Keychain `peer:<deviceId>`; the database keeps a SHA-256 hash |
| UI session token | `ui.token` in the data folder, 0600 |
| macOS privacy grants (Full Disk Access, Contacts, Calendars, Photos) | held by the signed app and its bundled `node` |

Keychain items use service "One Context" in the login Keychain.

Full Circle keeps a hash of each AI's access token in its database and the token itself in the macOS Keychain. The AI app you connect stores the full private link in its own settings, and your terminal may save the Claude Code command in its history.

## Who we defend against

1. **A web page in any browser on this Mac.** It can send requests to `127.0.0.1`.
2. **Another user account on this Mac**, or a **sandboxed app** that can open network sockets but
   can't read our data folder.
3. **Another device on the tailnet** (a phone, a shared node, a compromised laptop).
4. **A compromised or curious AI client** connected over MCP.
5. **Anyone on the internet**, while the web connector is on.
6. **A lost or stolen laptop**, and copies of the data folder (backups, synced folders, disk images).

## What is defended, and how

### Network surface

- The REST API, the UI and MCP listen on `127.0.0.1:47615` only. Nothing binds `0.0.0.0`.
- Peer sync listens only on this Mac's Tailscale IPv4 (port 47616). It refuses any client outside
  `100.64.0.0/10` and `fd7a:115c:a1e0::/48`, and any Host header other than that IP.
- The web connector is off until the owner turns it on. Then a second listener on `127.0.0.1:47617`
  takes what a public tunnel forwards: sign-in discovery, the sign-in pages, tokens and `/mcp`.
  Everything else is a 404. The REST API, the UI and `/mcp/<token>` are not on that port.
- A paired Mac's sync URL must be a tailnet address, so a peer can't point us at the LAN.

### Browsers (DNS rebinding, CSRF, cross-site reads)

- Every request must carry `Host: 127.0.0.1:<port>` or `localhost:<port>`. Rebinding a domain to
  127.0.0.1 fails here.
- `/api/*`: a present `Origin` must be our own origin. `Sec-Fetch-Site: cross-site` or `same-site`
  is refused, which also blocks no-cors GETs and `<img>` tags. Same for the SSE stream.
- `/mcp/*`: any `Origin` or cross-site fetch metadata is refused. Claude Code, Claude Desktop (via
  the stdio bridge) and other MCP clients send none.
- No CORS headers are ever sent. Responses carry `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: same-origin`.
- `OC_DEV=1` (set by `npm run dev`) also allows the Vite dev server on `localhost:5173`.

### Who may use the REST API

- Every `/api/*` route except `/api/health` needs the UI token. The native app reads `ui.token`
  and gives its web view an HttpOnly, SameSite=Strict cookie, and sends it as a Bearer header on
  its own requests. Other users and sandboxed apps can't read the token, so they get 401.
- AI tokens never open the REST API. They only open `/mcp/<token>`.
- Route modules can mark a route `{ open: true }` (no UI token) for things like browser callbacks.
  The Host and Origin rules still apply.
- Opening `http://127.0.0.1:47615` in a normal browser no longer shows working data. Use the app,
  or `OC_DEV=1` for development.

### AI clients (MCP)

- Sensitive sources start off on a fresh install: Messages, Mail, Notes, Photos, WhatsApp,
  Calls, Screen Time and Voice Memos. The user turns each one on. Calendar, Reminders, Files and
  coding sessions start on.
- The permission model is source-level. A source that is on is readable in full by every
  connected AI on this Mac. A source that is off is invisible to all of them, and reads that hit it are
  logged as blocked. There is no per-AI matrix: one memory, one gate. Turning a source off cuts
  every AI off from it at once.
- The MCP tool list only names sources that are on and readable, so an AI can't learn which
  sources are off.
- Each connected app still has its own token, so it can be disconnected on its own. The database
  stores `sha256:<hex>`, and the token itself is in the Keychain. Lookup hashes the presented token and compares against every row
  with `crypto.timingSafeEqual`.
- A token resolves to exactly one AI row, and every tool call goes through `policy.mjs` with that
  row, so each read is logged under the app that made it. A test checks that a switched-off
  source returns no body, title, person or id to any AI.
- Rate limits: 240 calls per minute per AI (each message in a batch counts), batches of at most
  20 messages, and 20 wrong tokens per IP per 10 minutes before 429.
- Disconnecting an app (Settings, Connected apps) deletes its token and Keychain entry. Its URL fails at once.

### AIs on the web

Details in [CONNECTORS.md](CONNECTORS.md). Tests: `test/oauth.test.mjs`.

- OAuth 2.1: PKCE S256 only, exact return addresses from a fixed list (Claude, ChatGPT, loopback),
  `iss` on every answer, single-use codes for 2 minutes, access tokens for 1 hour, refresh tokens for
  30 days that change on every use. A replayed code or old refresh token ends that sign-in.
- Approving needs an 8-digit code from the app: one use, 10 minutes, 50 wrong tries. Then a
  single-use ticket holds the request while the owner picks sources. The app names the only address
  to type it on, and shows a notification when an AI signs in. A fake page could still pass a code
  on until passkeys replace it (see Known limits in CONNECTORS.md).
- An app on a computer is always called that, with the name it gave itself in brackets.
- A web AI reads only the sources picked for it, and only while they are on. Reads outside that are
  logged as blocked. Hidden sources are left out of the query itself, so they can't change what it
  finds, and a hidden source looks the same whether it is off or not shared. Graph summaries, roles and links built from a source it wasn't given are held back.
- The database holds SHA-256 hashes of codes and tokens, never the values.
- Pages have no scripts and no cookies, a nonce CSP, `frame-ancestors 'none'`, and only take a form
  from their own origin. `/mcp` refuses any browser origin but Claude's and ChatGPT's.
- Limits per address in 10 minutes: 30 registrations, 120 pages, 20 approvals, 60 wrong tokens.
  An IPv6 /64 counts as one address. At most 500 clients: a new one replaces the oldest unused one.
  Bodies stop at 256 KB and 5 seconds, 8 at a time per address before we know who is asking.
- Disconnect, the switch, and erasing everything each cut access at once, and cancel sign-ins that
  are halfway.

### Paired Macs

- Pairing: a 6-digit code shown on one Mac, valid 5 minutes, burned after 5 wrong tries,
  compared in constant time. At most 10 pairing attempts per IP per 10 minutes.
- The shared token (256 bits) is stored in the Keychain on both Macs; each database keeps its
  hash. Wrong tokens: 20 per IP per 10 minutes, then 429.
- Sync runs over WireGuard (Tailscale), so the plain HTTP on the tailnet is encrypted on the wire.
- Both Macs swap copies of every source that's on. Unpairing stops future sync but doesn't delete
  copies already sent.

### Secrets at rest

- MCP tokens and peer tokens are in the login Keychain, not in the data folder. Full Circle
  holds no AI provider key.
- On start, old installs are migrated in place: plaintext tokens move to the Keychain and the
  rows are hashed. The AI provider key, spend ledger and cached answers that older builds kept are
  deleted. Existing Claude URLs
  and existing pairings keep working. A row is only hashed after its Keychain write succeeds.

### Files

- The daemon sets `umask 077` at start. The data folder is 0700. `context.db`, `-wal`, `-shm`,
  `device.json` and `ui.token` are 0600, and existing files are fixed on every
  start. The log folder `~/Library/Logs/One Context` is 0700 and `daemon.log` is 0600.

### Logs

- Every log line goes through `redact()`: MCP URLs, `oc_` tokens, Bearer headers, `sk-` keys,
  email addresses and long secret-shaped strings are replaced. The daemon never logs item text,
  AI queries, or tokens. AI queries are kept only in the activity log inside the database, which
  is a feature the user sees.
- The activity log keeps, per read: time, AI name, tool, search words, source, result and
  whether it was blocked. The log is kept until the user clears it. Home can clear it
  (`POST /api/activity/clear` deletes every row) or export it as CSV to `~/Downloads`.
  Clearing the log doesn't delete exported files.

### Support diagnostics

- `GET /api/diagnostics` (behind the UI token, like every `/api/*` route) builds the report
  behind Settings, Help & feedback, Copy diagnostics. It is an allowlist: app, macOS, arch and
  Node versions, uptime, Full Disk Access yes/no, counts of connected AIs and paired Macs, and
  per source its id, on/off, state, has-items yes/no and its last error as a short code.
- Source errors are reported as codes only: `permission`, `not_found`, `timeout` or `failed`.
  No error text goes into the report. It never holds item text, AI queries, file names, paths,
  device names, AI names or tokens.
- Nothing is sent anywhere. The user copies it and decides where to paste it. Review it before
  you share it.

### No AI provider

- The daemon never calls a model. A test fails the build if its code names an AI provider
  endpoint or key variable.
- Voice memo transcripts: Apple Speech with `requiresOnDeviceRecognition`. If there is no
  on-device model, the memo is left untranscribed, never sent to Apple's servers.
- Photo labels: Apple Vision (`VNClassifyImageRequest` + text recognition) on a local thumbnail.

### Wipe

- `POST /api/wipe {"confirm":"wipe"}` deletes items, the full-text index, activity, caches, sync
  logs, source cursors and peer cursors, with `secure_delete` on, then `VACUUM` and a WAL
  checkpoint with truncate. A test checks the database and WAL bytes no longer contain the text.
  Sources stay on and re-index.
- `POST /api/wipe {"confirm":"wipe","all":true}` also unpairs every Mac (telling it), deletes
  every connected AI, clears source settings (picked folders, export paths), switches every
  source off, and deletes every Full Circle secret in the Keychain (AI tokens, peer tokens). Account secrets belong to the account module and are not touched.

### Local actions

- `/api/reveal` only ever opens the data folder. It used to open any path it was given, and
  `open` launches apps.
- `/api/open-settings` maps a fixed key to a fixed System Settings URL.
- The folder and file pickers run a fixed AppleScript. The daemon only stores the path the user
  picked.
- Every subprocess uses `execFile` with an argument array. No shell.
- Request bodies are capped at 1 MB; bad JSON gets 400.
- Static files are resolved inside the web folder; anything that would escape it serves
  `index.html` instead.
- The stdio bridge refuses any URL that isn't `http://127.0.0.1|localhost:<port>/mcp/...`, so a
  bad config can't send the token elsewhere.

### The app

- `build.sh` signs every binary with the hardened runtime (`--options runtime`). The bundled
  `node` gets only `cs.allow-jit` and `cs.allow-unsigned-executable-memory`. No
  `disable-library-validation`: there are no native addons. The app shell gets the Contacts,
  Calendars, Photos and Apple Events entitlements so macOS can show its own prompts.
- Privacy grants survive a rebuild only when the app is signed with a stable identity (an Apple
  Development or Developer ID certificate). Ad-hoc builds get a new signature each time, and
  macOS drops their grants. See [SIGNING.md](SIGNING.md).
- Updates come from GitHub releases through Sparkle. The feed and the download must both be signed with
  our Ed25519 key, and the download is checked before it is opened. A changed feed or DMG is refused.
  The app asks before it installs. Turn the daily check off with **Check for Updates Daily** in the app
  menu.
- Builds signed without an Apple team (ad-hoc or a local certificate) get `disable-library-validation`
  on the app shell, or macOS would not load Sparkle. Release builds never have it.
- Verify: `codesign -d --entitlements - "Full Circle.app/Contents/MacOS/node"` and
  `codesign -dv` (look for `flags=0x10000(runtime)`).

## What is NOT defended

Be clear about these.

- **Processes running as you.** Any unsandboxed process in your account can read `context.db`
  directly, read `ui.token`, and read our Keychain items with `/usr/bin/security` (they were
  created by that tool, so it can read them without a prompt). That includes AI coding agents
  with shell access, such as Claude Code, if you let them run commands. The source switches only
  govern what an AI gets through MCP. If an agent can run `sqlite3`, the switches do not stop it. Run such agents sandboxed if this matters to you.
- **Full Disk Access scope.** The app holds Full Disk Access so it can read Messages, Mail and
  Safari. The index it builds lives in Application Support, which macOS does not protect with
  TCC. A process without Full Disk Access can't read `chat.db` but can read our copy of it.
- **Encryption at rest.** The database is not encrypted by us. A lost laptop is protected by
  FileVault, not by Full Circle. Turn FileVault on. Backups (Time Machine) contain the database.
- **Freed blocks on disk.** Wipe overwrites and truncates the files, but the SSD and APFS may keep
  old blocks until they are reused. FileVault makes those unreadable.
- **What wipe can't reach.** Wipe deletes the index only. It doesn't remove the originals in
  your apps, Time Machine backups, copies on paired Macs, or anything an AI already read.
- **Wipe while a sync is running.** The sync worker has its own database connection. If it holds
  a read open during a wipe, the WAL truncate can be partial until the next checkpoint.
- **MCP URLs in client configs.** Claude Code (`~/.claude.json`) and Claude Desktop
  (`claude_desktop_config.json`) and Cursor (`~/.cursor/mcp.json`) store the MCP URL, token
  included, in plain JSON. Disconnect and connect again if one of those files leaks.
- **A paired Mac is fully trusted.** It receives every item from every enabled source on this
  Mac, and can write items into our index. Unpair a Mac you no longer control. Unpairing stops
  future sync but doesn't delete copies already sent.
- **Your public address is shared.** The connector sits on a path of the Mac's Tailscale name, next
  to anything else served there. We set no cookies, but a separate hostname would isolate it better.
- **A sign-in link someone else started.** The page tells you to go on only if you just started it.
  Typing your code for a stranger's link is on you, like any sign-in code.
- **Your AI's provider.** Full Circle never sends data to an AI company itself. But whatever
  it returns to an AI over MCP goes to that AI's provider when the client sends it, under that
  provider's own privacy policy. That is the product working as designed. Every AI on
  this Mac reads the same sources, so connect only apps you trust with everything that is on, and switch
  off sources you don't want any AI to read.
- **Prompt injection through your data.** Messages and web pages you index can contain text
  aimed at the AI reading them. Full Circle passes item text through as data. The AI client is
  responsible for not following instructions found in it.
- **Local denial of service.** A local process can flood the daemon or trigger the MCP
  wrong-token limit for `127.0.0.1`. Valid tokens keep working during that lockout.

## Data flows: what leaves the Mac

| Flow | When | What | Where |
| --- | --- | --- | --- |
| MCP answers | An AI you connected calls a tool | Items from sources that are on | The local AI client; its provider then sees what the client sends |
| Web connector | It is on, and a web AI you signed in calls a tool | Items from the sources you picked for it | Claude's or ChatGPT's cloud, through your tunnel |
| Peer sync | Two Macs paired | Every item from enabled sources on this Mac | The paired Mac, over the tailnet |
| Update check | Once a day while the app runs, and when you choose Check for Updates | A request with the app's name and version, no data and no ID. GitHub sees your IP address, like any download | GitHub |
| "Tell us it works" | Off until you switch it on in Settings. Then once, after an AI has read from a source | The app's version number. No ID, no names, no counts. The site saves the version and when it came, not your IP address | fullcirclememory.com |
| Account server | If accounts are in use | No context data. Account details only | The account server |
| Diagnostics | Only when the user copies and pastes them | Versions and source states, no user data | Wherever the user pastes them |
| Activity export | Only when the user clicks Export | The activity log as CSV | `~/Downloads` on this Mac |

Nothing else leaves the Mac. There is no other telemetry and no automatic crash reporting.

## Findings (2026-12-21 audit)

| # | Finding | Severity | Status | Fix |
| --- | --- | --- | --- | --- |
| 1 | Any web page could POST to the REST API (wipe, restart, create an AI, open pickers, `open` any path). Only Host was checked, not Origin. | High | Fixed | Origin + Sec-Fetch-Site guard in `security.mjs` `checkRequest`, applied before the body is read |
| 2 | REST API had no auth: other macOS users and sandboxed apps could read every item through it, bypassing the source switches and TCC. | High | Fixed | UI token (`ui.token`, cookie from the native app, Bearer header) on every `/api/*` route but health |
| 3 | Wipe left item text recoverable in the WAL and free pages (verified by reading file bytes). | High | Fixed | `secure_delete`, FTS `delete-all`, VACUUM, `wal_checkpoint(TRUNCATE)`; `all: true` option |
| 4 | MCP tokens and peer tokens in plaintext in `context.db`; an AI provider key in a plaintext file. | Medium | Fixed | Keychain for plaintext, SHA-256 hashes in SQLite, in-place migration that keeps paired clients working |
| 5 | `context.db`, `-wal`, `-shm`, the spend ledger and `daemon.log` were 0644. | Medium | Fixed | `umask 077`, `hardenFiles()` on start, Swift creates the log 0600 |
| 6 | `/api/reveal` ran `open` on any path in the request body. | Medium | Fixed | Opens the data folder only |
| 7 | Browsers could reach `/mcp` (no Origin check); Host check ignored the port. | Medium | Fixed | `/mcp` refuses any Origin; Host must match the exact port |
| 8 | The app sent summaries, audio and photos to an AI provider when a key was set. | Medium | Removed | No AI provider at all: Apple Speech and Vision on-device |
| 9 | No rate limits on wrong MCP tokens, wrong sync tokens, or pairing attempts per IP; no per-AI call limit. | Low | Fixed | `createLimiter` in MCP and peer sync |
| 10 | A peer could set its sync URL to any host, so we would call LAN addresses every minute. | Low | Fixed | Peer URLs must be tailnet addresses |
| 11 | No request body size limit. | Low | Fixed | 1 MB cap, 413 |
| 12 | Static file check used a string prefix, so `dist-other/` next to `dist/` was reachable. | Low | Fixed | `staticFile()` resolves and checks the relative path |
| 13 | Error messages and stack traces went to the log unredacted. | Low | Fixed | `safeLogger` and `redact()` for every log line |
| 14 | App and bundled node signed without the hardened runtime. | Low | Fixed | `--options runtime` with minimal entitlements |
| 15 | The stdio bridge would send the token to any URL in its config. | Low | Fixed | Loopback `/mcp/` URLs only |
| 16 | Same-user processes (including shell-capable AI agents) can read the database and our Keychain items. | High | Not fixed | Needs database encryption with a key behind a Keychain ACL that only the signed daemon can read, and reads through the Security framework instead of `/usr/bin/security`. Tracked |
| 17 | MCP URLs (with tokens) sit in Claude's config files in plain JSON. | Low | Accepted | Client limitation. Rotate on leak |

Web connector, reviewed 2026-12-24 before it was first switched on:

| # | Finding | Severity | Status | Fix |
| --- | --- | --- | --- | --- |
| 18 | Search matched all sources first and hid some after, so a hidden item could change or crowd out what an AI found. | High | Fixed | Sources are part of the query. Hidden ones are searched apart, for the log only |
| 19 | A fake sign-in page could pass the owner's code on. | High | Reduced | Real address shown next to the code, notification on sign-in. Passkeys to follow |
| 20 | One address could hold every connection with bodies that never end. | High | Fixed | 8 open bodies per address, 100 in all, 5 seconds each |
| 21 | Strangers could burn the code in five tries, or fill the client list. | Medium | Fixed | 50 tries, and the oldest unused client makes room |
| 22 | Disconnect and off left halfway sign-ins alive. | Medium | Fixed | Both cancel codes and tickets |
| 23 | Retries with one refresh token could become separate sign-ins. | Medium | Fixed | The first answer used wins, using another ends the sign-in |
| 24 | An app on a computer could appear as "Claude". | Low | Fixed | Named as an app on a computer |
| 25 | Location for a web AI could come from photos, calendar or browsing it wasn't given. | Medium | Fixed | Worked out only from its own sources |

## Report a vulnerability

Report privately, as described in the root [SECURITY.md](../SECURITY.md). Don't open a public
issue for anything that could expose someone's data. For help that isn't a security problem,
see [SUPPORT.md](../SUPPORT.md).
