# Getting help with Full Circle

Start with the fixes below. Most problems are one of these four.

**Never include your connect link, messages or database** in an issue, a discussion or an email.
A connect link looks like `http://127.0.0.1:47615/mcp/...`. Anyone who has it can read every
source you have on. If you shared one by mistake, disconnect that AI in Settings and connect it
again. That makes a new link.

## Troubleshooting

### Full Disk Access doesn't stick

Messages, Mail, Safari and a few other sources need Full Disk Access. macOS can't ask for it
in a prompt, so you turn it on yourself.

1. In Full Circle, open **Settings** and click the Full Disk Access row. System Settings opens
   the right pane.
2. Turn on **Full Circle**. If it is already on, turn it off, select it, click the minus button,
   then add it again with the plus button from `~/Applications/Full Circle.app`.
3. Quit Full Circle from the menu bar and open it again. The row in Settings turns green.

If you build from source, macOS forgets the grant every time you rebuild with an ad-hoc
signature. Sign with your own Apple Development certificate to keep it. See
[docs/SIGNING.md](docs/SIGNING.md). Also make sure you grant the copy you actually open. An old
copy somewhere else on your Mac can hold the grant instead.

### Claude doesn't see Full Circle

1. Check that Full Circle is running. Click its icon in the menu bar. If it says "Not
   running", restart it (see below).
2. Check that at least one source is on and has items. Your AI only sees sources that are on
   and readable.
3. Claude Desktop: quit it fully with Cmd-Q, then open it again. Closing the window is not
   enough.
4. Claude Code: run `claude mcp list` in Terminal and look for `full-circle` (`one-context` if you added it before the rename). If it is missing,
   copy the command from **Connect an AI** on Home again.
5. Still nothing? Disconnect that AI in **Settings**, then connect it again from Home.

### A source is stuck

1. Open **Sources** and click the source. It shows what it is waiting for.
2. If it needs a permission, grant it in **Settings** (or **Permissions…** in the menu bar).
3. Click **Sync Now** in the menu bar.
4. If it still doesn't move, restart Full Circle.

### Restart Full Circle

Click the Full Circle icon in the menu bar, choose **Quit Full Circle**, then open it again from
`~/Applications`. The app starts its background service when it opens, and restarts the
service on its own if it stops. While it is quit, your AIs can't read anything.

## Ask a question

Use [GitHub Discussions](https://github.com/Full-Circle-Memory/full-circle/discussions) for questions,
ideas and setup help. In the app: **Settings**, **Help & feedback**, **Ask a question**.

## Report a bug

1. In the app, open **Settings**, **Help & feedback**, and click **Copy diagnostics**. This
   copies a short report with app and macOS versions, which sources are on, their states and
   short error codes such as `permission` or `timeout`. It never holds messages, file names,
   paths, device names or keys, and nothing is sent automatically. Review it before you share
   it.
2. Open a [new issue](https://github.com/Full-Circle-Memory/full-circle/issues/new/choose) and pick
   **Bug report**. Paste the diagnostics, your macOS version and the steps that cause the
   problem.

The app's **Report a problem** button opens the same page.

## Security problems

Don't open a public issue for anything that could expose someone's data. Report it privately,
as described in [SECURITY.md](SECURITY.md).
