<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/brand/logo-white.svg">
    <img src="design/brand/logo.svg" alt="Full Circle" height="56">
  </picture>
</h1>

One memory for your AIs. Connect your sources once and stop repeating yourself.

Full Circle is a free Mac app that indexes your own data on your Mac: messages, mail, notes,
calendar, files, coding sessions and more. Claude Desktop, Claude Code, Cursor and other MCP apps
on your Mac read from that one place. Your index stays on your Mac. You choose what your AI can read.

Full Circle never sends your data to an AI company. The AI app you connect may send what it
reads to its own provider, under its own privacy policy. No account or API key needed.

## Quick start

**Requirements:** macOS 13.5 or later, a Mac with Apple silicon.

**Install.** [Download the latest release](https://github.com/Full-Circle-Memory/full-circle/releases/latest),
open the DMG, drag Full Circle to Applications and open it. The app is signed and notarized by Apple.

**Or build it from source.** You need [Node 24](https://nodejs.org) and the Xcode command line
tools. Run each step in Terminal.

1. Install the Xcode command line tools (skip if you have them):

   ```bash
   xcode-select --install
   ```

2. Get the code:

   ```bash
   git clone https://github.com/Full-Circle-Memory/full-circle.git
   cd full-circle
   ```

3. Install the UI's packages:

   ```bash
   cd app && npm ci && cd ..
   ```

4. Build the app and copy it to `~/Applications`:

   ```bash
   native/macos/build.sh install
   ```

5. Open it:

   ```bash
   open "$HOME/Applications/Full Circle.app"
   ```

Privacy grants survive a rebuild only when the app is signed with a stable identity, such as
your own Apple Development certificate. Ad-hoc builds lose them on every rebuild. See
[docs/SIGNING.md](docs/SIGNING.md).

**First run.** Your first search, step by step:

1. Turn on Calendar and allow access.
2. Wait until Calendar shows events in **Sources**.
3. Connect Claude Code (or Claude Desktop, then restart it). In **Settings**, click **Connect
   one** and follow the steps.
4. Ask: "Use Full Circle to find my next calendar event."
5. Check the read under **Settings**, Recent reads.

Or skip the setup: type the question into the app itself. Chat uses Claude Code or Codex if one is
installed and signed in on your Mac, with Full Circle as its only tool.

No calendar events? Turn on Files and pick a folder, then ask about a document in it.

Private sources (Messages, Mail, Notes, Photos, WhatsApp, Calls, Screen Time, Voice Memos, Location)
start off. Messages, Mail and Safari need Full Disk Access: **Settings** opens the right pane
for you.

## Which AI apps work

| AI app | How it connects |
| --- | --- |
| Claude Desktop | One click |
| Claude Code | One command |
| Cursor | One click |
| Other MCP apps on your Mac | Copy a private link |
| Claude on the web and phone, ChatGPT on the web | Paste an address and sign in. You need your own public HTTPS address for your Mac, see [docs/CONNECTORS.md](docs/CONNECTORS.md) |

Every source that is on is readable by every AI on your Mac. For an AI on the web you pick the sources when you sign in. Switch a source off and no AI can
see it. Every read is logged in Settings, blocked ones too.

Full Circle keeps a hash of each AI's access token in its database and the token itself in the macOS Keychain. The AI app you connect stores the full private link in its own settings, and your terminal may save the Claude Code command in its history.

## Support

Help, troubleshooting and how to report a bug: [SUPPORT.md](SUPPORT.md). Security issues go
privately, see [SECURITY.md](SECURITY.md).

Free and open source under [AGPL-3.0](LICENSE). Everything that runs on your Mac is free, with
no limits. City names come from [GeoNames](https://www.geonames.org) (CC BY 4.0), and the map is [Natural Earth](https://www.naturalearthdata.com) (public domain).

---

The rest of this page is for developers.

## How the MCP works

1. The daemon (`server/`) runs on `127.0.0.1:47615`. It reads your sources into one local
   SQLite index with full-text search.
2. When you connect an AI, it gets its own MCP endpoint: `http://127.0.0.1:47615/mcp/<token>`.
   The token is random and tied to that one app. The database keeps its hash, the Keychain
   keeps the token.
3. One memory, one gate. Every tool call checks the source switches before it returns
   anything. Sources that are on come back in full. Sources that are off are invisible to
   every AI, and the tool list only names sources that are on and readable. Private sources
   (Messages, Mail, Notes, Photos, WhatsApp, Calls, Screen Time, Voice Memos, Location) start off.
4. Every read lands in the activity log on Home with which AI asked, what it asked, and what
   was returned or blocked. Home can clear the log or export it as CSV to Downloads.
5. Disconnect an app in Settings and its token stops working at once.

Click Connect an AI on Home, pick the app, do its one step:

- Claude Desktop: "Add to Claude Desktop" writes the entry (a stdio bridge,
  `server/bin/oc-mcp-bridge.mjs`, run by the app's own node) into Claude's config and keeps a
  backup. Restart Claude.
- Claude Code: the app shows a `claude mcp add --transport http --scope user full-circle ...` command
  with your link in it. Click **Copy command**, paste it in Terminal. Your terminal may keep it in
  its history.
- Cursor: "Add to Cursor" opens Cursor's own install prompt, or paste the JSON into `~/.cursor/mcp.json`.
- Other MCP apps on your Mac: copy the private link.
- Claude and ChatGPT on the web: `node scripts/remote.mjs on` puts sign-in and MCP, and nothing else, on
  a public address with Tailscale Funnel. Off by default. See [docs/CONNECTORS.md](docs/CONNECTORS.md).

## Build from source

Needs macOS 13.5+, Node 24+ and the Xcode command line tools.

```bash
git clone https://github.com/Full-Circle-Memory/full-circle.git
cd full-circle
cp .env.example .env    # optional, every value has a default
```

**Terminal 1: daemon.** From the repo root. Data goes in `~/Library/Application Support/One Context`.

```bash
cd server
npm start               # http://127.0.0.1:47615, zero npm deps
```

Run the tests from the same folder with `npm test` (policy, MCP, security, sync and account).

**Terminal 2: UI.** Open a second Terminal window in the repo root.

```bash
cd app
npm ci
npx vite build          # the daemon serves app/dist
npm run dev             # or hot reload; /api and /mcp proxy to :47615
```

**Mac app.** From the repo root:

```bash
native/macos/build.sh install
```

This builds the UI and the native menu bar app, bundles node and the daemon, signs it, and
copies it to `~/Applications/Full Circle.app`.

Privacy grants survive a rebuild only when the app is signed with a stable identity, such as
your own Apple Development certificate. Ad-hoc builds lose them on every rebuild. See
[docs/SIGNING.md](docs/SIGNING.md).

Try one connector without the app: `cd server && OC_DATA_DIR=/tmp/oc-try node scripts/try.mjs calendar`.

## What's here

- `server/` the local daemon. Node 24, zero npm deps (`node:sqlite` + FTS5). Connectors,
  scheduler, REST API for the UI, one MCP endpoint per connected AI.
- `app/` the UI, React + Tailwind v4, in `app/src/one-context/live/`.
- `native/macos/` the Mac app shell. It starts the daemon on launch and loads the UI from it.
- `account/` the optional account service (Convex). Never holds context data.
- `landing/` the marketing page (static). `scripts/verify-landing.mjs` checks it.
  `scripts/sample-shots.mjs` makes app screenshots from fixtures, never real data.
- `docs/` architecture ([ONE-CONTEXT.md](docs/ONE-CONTEXT.md)), threat model
  ([SECURITY.md](docs/SECURITY.md)), signing ([SIGNING.md](docs/SIGNING.md)) and the release
  checklist ([RELEASE.md](docs/RELEASE.md)).

The app is three screens: Home (what's indexed and the read log), Sources (the switches) and
Settings (connected apps, Macs, permissions, data). Deep links: `#home`, `#home?sheet=connect`,
`#sources`, `#source/imessage`, `#settings`.

## Coding sessions

Claude Code, Codex, Cursor, Gemini CLI, Aider, opencode, Cline / Roo and Windsurf are each their
own source. One item per session: repo, branch, model, prompts, tools used, files touched,
active minutes, tokens. Automated runs (`claude -p`, `codex exec`, SDK) are skipped unless the
source's `includeAutomated` is set. Long sessions re-read only their new bytes. MCP adds
`sessions` and `session`. An agent that isn't installed shows "Not installed on this Mac".

## Your Macs

Each Mac has a device id and a name (from the Computer Name, renamable in Settings).
Every item records the Mac it came from. Two Macs pair once with a 6-digit code, then pull each
other's items every minute over Tailscale, peer to peer. No Full Circle server sees them.

- Sync listens on port 47616 on the Mac's Tailscale IP only, and only answers Tailscale
  addresses.
  Each pair shares one random token.
- Pulls are incremental by cursor and idempotent. A source turned off on one Mac disappears on
  the other. Deletes reconcile every 30 minutes.
- iCloud-type items (Messages, Notes, Calendar, Reminders, Contacts, Photos) seen on both Macs
  show once with both device chips.
- The source switches apply to every item, whichever Mac it came from.
- Both Macs swap copies of every source that's on. Unpairing stops future sync but doesn't
  delete copies already sent.

## Permissions

Settings lists every macOS permission, what it covers, and a live check. Contacts,
Calendars, Reminders, Photos, notifications and Automation are real macOS prompts asked by the
app. Full Disk Access can't be asked for by any app: Settings opens the right pane and turns
green when it lands, then the daemon re-syncs those sources.

## On-device only

Full Circle never calls a model. Your own AI does the thinking when it reads your memory over
MCP. The two things that need a model run on your Mac with Apple's frameworks:

- Voice memo transcripts: Apple Speech with on-device recognition required. If your Mac has no
  on-device model for your language, memos stay untranscribed. The audio never leaves.
- Photo labels: Apple Vision scene labels plus any text in the photo. The photo never leaves.

## Account (optional)

The app works fully signed out. An account only adds code-free pairing of your own Macs and an
encrypted settings backup. Sign in from Settings: the app shows a code and opens the account page
in your browser, where you use a passkey. The session lives only in the Keychain. The service
(`account/`) stores your email, passkey public keys, Mac names, hashed tokens and the backup
ciphertext. Never context data. Self-host it by deploying `account/` to your own Convex project
and setting `OC_ACCOUNT_URL`.

## Security

[docs/SECURITY.md](docs/SECURITY.md) has the threat model and every finding. In short: the REST API needs the UI
token the app hands its window as a cookie, Host and Origin are checked, browsers can't reach
`/mcp`, the database keeps hashes of AI and peer tokens and the Keychain keeps the tokens, files are
0600, wipe zeroes freed pages, and the app runs with the hardened runtime.

What is not defended: the index is not encrypted by Full Circle (turn on FileVault), and other
apps running under your Mac account can read it. Source switches control what your AI gets, not
what other software on your Mac can do. Report a vulnerability: see [SECURITY.md](SECURITY.md).

## Roadmap

- **Now:** the Mac app. Chat, Sources and Settings in one window.
- **Next:** v1 on your phone, a private web link to the same UI served from your Mac through an encrypted relay.
- **Later:** a native mobile app, and a Windows app (Electron, reusing the server and the React UI).

Details in [docs/ROADMAP.md](docs/ROADMAP.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
