# Full Circle

Renamed from One Context on 2026-12-25. The repo, bundle ID, data folders and Keychain service keep the old name so installs and stored data still work.

A small always-on Mac app. You turn on your life's data sources once, and every AI you
connect reads that one memory. Claude Desktop, Claude Code, Cursor and other local MCP apps
first, then a simple local API. Claude and ChatGPT on the web work too when this Mac has a public
address ([CONNECTORS.md](CONNECTORS.md)). A hosted relay for everyone else is not built.
Your index stays on the Mac. Full Circle never sends data to an AI company, but the AI app the
user connects may send what it reads to its own provider.

**One memory, one gate.** Your life's data in one place, with one switch per source and a log of
every read.

## The app

One sentence: turn on your sources, connect your AIs, see what they read.
Every screen serves that sentence. Three places:

1. **Home**: what's indexed, a Connect an AI button, and the full read log (filter by AI,
   blocked only, CSV export). The log is where AI activity lives. It is written by Full
   Circle, not the AIs. With no AI connected, one line says so next to the Connect button.
2. **Sources**: one row per source with a switch and per-Mac counts. The switch is the
   permission: on means every connected AI can read it, off means none can. Coding agents
   (Claude Code, Codex, Cursor, Gemini CLI, Aider, opencode, Cline / Roo, Windsurf) are plain
   rows here. A source page shows what is read, who reads it and the newest items.
3. **Settings**: Connected apps (each with Disconnect), Macs (this one, paired ones, pair with
   a code), Permissions (every macOS grant with a live check), Your data, Account (optional), wipe.

Connecting is one quiet step in a small sheet: Claude Desktop and Cursor in one click, Claude
Code in one command, any other MCP app by its private link. Each app gets its own revocable
token under the hood. No per-AI access matrix, no read counters, no waiting state.

Visual system: BoardUI, Inter, one blue accent, amber only for blocked. No gradients, no blobs.

## How it works

```
connectors ──► worker thread ──► SQLite (items + FTS5) ◄── REST API ◄── UI (window, menu bar)
 (read-only)    (scheduler,        context.db                │
                 watchdog)                                   └── /mcp/<token> ◄── Claude, MCP apps
                                                                  │ gate: source on / off
                                                                  └── activity log (blocked too)
```

- **Daemon** (`server/`): Node 24, no npm deps. One store in
  `~/Library/Application Support/One Context/context.db`: a normalized `items` table
  (source, kind, title, body, ts, people, meta) with FTS5 search blended with recency.
  Listens on 127.0.0.1 only, with a Host check against DNS rebinding.
- **Connectors** (`server/src/connectors/`, one file each): `detect()` returns available /
  needs permission / not found / needs setup; `sync()` is incremental with a cursor;
  stats come from the store. 23 live today, all read-only:
  Bee (its CLI), Messages, WhatsApp, Contacts, Calendar (Google calendars arrive through it),
  Notes, Reminders, Screen Time, phone calls, Apple Mail (Gmail arrives through it when Mail
  has the account), Safari, Chrome, Arc, Claude Code + Codex sessions, ChatGPT export,
  Obsidian, Files (picked folders: md, txt, rtf, docx, pdf), git commits, Voice Memos,
  Photos (metadata + on-device Vision labels), Podcasts, Apple Books highlights, recent files.
  Chats are grouped per chat per day; browsing per site per day.
- **Permissions**: macOS parks a file open while it shows a privacy prompt, which used to
  freeze everything. Syncing now runs in a worker thread with a watchdog that parks a stuck
  source and starts a fresh worker. And without Full Disk Access only the sources that need no
  permission run (Bee, Claude Code, git, Chrome, Arc); the rest wait for one Grant Access click.
- **MCP**: streamable HTTP at `/mcp/<token>`, one token per connected app. Tools: `search`,
  `recent`, `get`, `timeline`, `people`, `list_sources`, `sessions`, `session`. Each call is
  shaped by the source switches: on = raw rows, off = dropped. Every source touched gets an
  activity row, blocked reads included.
  Claude Desktop uses a stdio bridge run by the app's bundled node.
- **No AI provider.** The app never calls a model and needs no key. The user's own AI does the
  thinking over MCP. Voice memo transcripts use Apple Speech (on-device only), photo labels use
  Apple Vision, both through octool.
- **Native app**: bundles node + octool (PDF text, thumbnails, on-device transcripts and photo labels), starts the daemon, restarts it
  if it dies, keeps running in the menu bar when the window closes so AIs can still reach it.
- **Devices**: `items.device` is the origin Mac, `UNIQUE(device, source,
  ext_id)`. v1 stores migrate in place on first launch. `server/src/peers.mjs` runs a second
  listener on the tailnet IP (:47616): `/sync/hello` (open), `/sync/pair` (6-digit code, 5 min,
  5 tries), `/sync/items?after=updated_at:id` (token, gzip, only this Mac's own items from enabled
  sources, 60 s settle window), `/sync/ids` (delete reconcile). Shared sources collapse at query
  time in `store.collapse()`.
- **Coding** (`connectors/_coding.mjs` + one file per agent): kind `coding-session`, normalized
  meta, incremental by byte offset with the running aggregate cached per file.
- **Web connector**: `server/src/public.mjs` + `oauth.mjs`, a second listener on :47617
  with only sign-in and `/mcp`, reached through Tailscale Funnel. Off by default. Web AIs read only the
  sources picked at sign-in. See [CONNECTORS.md](CONNECTORS.md).
- **Not yet**: a hosted relay, so web AIs work without your own public address; Gmail and Google
  Calendar direct need OAuth. Deleted source items are not removed
  from the index yet.

## Landing

`landing/`: static HTML + CSS, no third-party calls. It holds
every file it needs, and all of its text is sample data. Check it with
`node scripts/verify-landing.mjs`.

## Brand icons

Bee shows up here as one source among many, read through its public app and CLI. Brand icons
and their sources: `shared/icons/SOURCES.md`.
