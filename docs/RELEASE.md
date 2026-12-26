# Release checklist

Run this for every public release. Items marked **(owner)** need the repo owner: they need the
Apple Developer account, GitHub admin rights, or both.

## Before the first public release

- [x] **(owner)** Make the repo public.
- [x] **(owner)** Turn on GitHub Discussions. [SUPPORT.md](../SUPPORT.md), the issue template
      config and the app's **Ask a question** button all link there.
- [x] **(owner)** Turn on private vulnerability reporting (Settings, Code security). The root
      [SECURITY.md](../SECURITY.md) tells people to use it.

## Build and sign

Two commands do everything below except the version bump. The DMG, its checksum and the update feed
land in `dist/`. Write `dist/release-notes-<version>.md` first: the update window shows it, down to the
`**Install**` line.

```
scripts/release-dmg.sh        # build, sign with the Developer ID, check, pack the DMG
scripts/release-notarize.sh   # notarize and staple the app and the DMG, Gatekeeper check, SHA256SUMS.txt, appcast.xml
```

- [x] **(owner)** Developer ID Application certificate in the build Mac's Keychain. See
      [SIGNING.md](SIGNING.md).
- [ ] Bump `version` in `package.json`, `app/package.json` and `server/package.json`. The app takes its
      number from the first one. The git tag uses the same number. It must be higher than the last
      release, or installed apps won't see it.
- [ ] Build with the Developer ID identity (`OC_SIGN_ID="Developer ID Application: ..."`),
      hardened runtime on, secure timestamp on (the release build must not pass
      `--timestamp=none`).
- [ ] `codesign --verify --deep --strict` passes, and `codesign -dv` shows
      `flags=0x10000(runtime)` on the app, `node` and `octool`.
- [ ] **(owner)** Store the notary login once: `xcrun notarytool store-credentials full-circle`.
- [ ] Notarize with `xcrun notarytool submit --wait`. Unlock the Mac first: "No Keychain password item
      found" most likely means the screen is locked.
- [ ] Staple the ticket: `xcrun stapler staple "Full Circle.app"`, then the same for the DMG.
- [ ] `spctl --assess --type execute -vv "Full Circle.app"` says "Notarized Developer ID".
- [ ] Make the DMG (app plus an Applications link). Sign, notarize and staple the DMG too.
- [ ] Write SHA-256 checksums: `shasum -a 256 *.dmg > SHA256SUMS.txt`. Publish them with the
      release.

- [ ] Sign the update feed: `scripts/release-appcast.sh` writes `dist/appcast.xml`. `release-notarize.sh`
      runs it last, because the signature covers the stapled DMG. If the DMG changes, run it again.

## Publish

- [ ] **(owner)** `gh release create v<version> --latest --notes-file dist/release-notes-<version>.md
      dist/Full-Circle-<version>.dmg dist/SHA256SUMS.txt dist/appcast.xml`
- [ ] The release is marked Latest and has `appcast.xml`. Installed apps read
      `releases/latest/download/appcast.xml`, so a Latest release without it breaks every update check.
- [ ] `curl -fsSL https://github.com/Full-Circle-Memory/full-circle/releases/latest/download/appcast.xml`
      names the new version, and **Check for Updates…** in the previous version offers it.

- [ ] `curl -sI "https://fullcirclememory.com/dl?src=release-check" | grep -i location` names the new DMG. The
      site finds it by name, so keep `Full-Circle-<version>.dmg` and the tag `v<version>` the same.

## Updates

The app updates itself with [Sparkle 2](https://sparkle-project.org). It checks once a day and asks
before it installs. v0.1.1 and older have no updater, so those users download the next version by hand
once.

- The signing key is `~/.config/full-circle/sparkle-key` on the build Mac. The public half is
  `SUPublicEDKey` in `native/macos/build.sh`. **(owner)** Keep a copy of the key somewhere safe. The app
  refuses a feed or a DMG signed with any other key, so without it every user must reinstall by hand.
- To try an update without a release, use a local feed:

```
OC_VERSION=9.9.9 scripts/release-dmg.sh
OC_DOWNLOAD_BASE=http://127.0.0.1:8899 scripts/release-appcast.sh
(cd dist && python3 -m http.server 8899 --bind 127.0.0.1)
OC_FEED_URL=http://127.0.0.1:8899/appcast.xml OC_SIGN_ID="Developer ID Application: ..." native/macos/build.sh install
```

  Open the app and choose **Check for Updates…**. After, delete the test files from `dist/` and install a
  normal build.

## Test on a clean Mac

Use a Mac (or a fresh macOS user) with no Node, no Xcode tools and no old Full Circle.

- [ ] **Install.** Open the DMG, drag to Applications, open. No Gatekeeper warning.
- [ ] **First source.** Calendar is on. Messages, Mail, Notes, Photos, WhatsApp, Calls,
      Screen Time and Voice Memos are off. Turn one on, grant the permission, and items appear.
- [ ] **Full Disk Access.** Grant it from Settings. The row turns green and Messages indexes.
- [ ] **First MCP read.** Connect Claude Desktop with one click, quit and reopen Claude, ask
      "What's on my calendar this week?" The answer uses real events and the read shows in the
      log on Home.
- [ ] Repeat the read with Claude Code (one command) and Cursor (one click).
- [ ] **Source off hides it.** Switch a source off. The AI's tool list no longer names it, and
      a read that asks for it is logged as blocked and returns nothing.
- [ ] **Disconnect revokes.** Disconnect an AI in Settings. Its next call fails at once.
- [ ] **Read log.** Export writes a CSV to Downloads. Clear empties the log.
- [ ] **Diagnostics.** Copy diagnostics. The JSON has versions and source states only. No
      messages, file names, paths, device names or keys.
- [ ] **Wipe.** Delete the index from Settings. Items are gone, sources re-index.
- [ ] **Quit.** Quitting from the menu bar warns that AIs lose access, and they do.

## Upgrade test

- [ ] Install the previous release, grant Full Disk Access, Contacts and Calendars, connect an
      AI.
- [ ] Update to the new release from **Check for Updates…**, and once by hand from the DMG.
- [ ] The new version is running, one background service answers with the new version, and the login item
      still opens the app.
- [ ] Every privacy grant is still there, the connected AI still reads without reconnecting,
      and the index is intact.

## Docs and site

- [ ] Every relative link in the README, SUPPORT.md and docs/ resolves to a real file.
- [ ] Every link on the landing page and privacy page works, GitHub and Download included.
      Then run `node scripts/verify-landing.mjs`.
- [x] The README Quick Start links to the download.
- [ ] Write the changelog entry in the GitHub release: what's new, what's fixed, anything a user
      must do.

## Automate next

These release gates are checked by hand today. Each one should become a CI test.

- **Clean launch.** A fresh install starts and syncs, with sync on and with sync off.
- **Permission denial and recovery.** Deny a macOS permission, see the source explain why, grant
  it, and the source recovers.
- **First source indexing.** The first source turned on indexes and shows items in Sources.
- **Connect with no readable data.** Connecting an AI while no source has items gives a clear
  empty answer, not an error.
- **First real retrieval.** A connected AI reads a real item and the read lands on Home.
- **Source off hides it.** A switched-off source leaves the tool list and its reads log as
  blocked.
- **Disconnect revokes.** A disconnected AI's next call fails at once.
- **Paired-Mac changes.** Items, source switches and deletes carry across two paired Macs.
- **Wipe during sync.** Wipe while a sync runs and no item text survives.
- **Crash recovery.** Kill the daemon mid-sync and it restarts with the index intact.
- **Signed install and upgrade.** The signed DMG installs clean, and an upgrade keeps grants,
  connected AIs and the index.
- **Screenshots from fixtures.** `scripts/sample-shots.mjs` builds every app shot from
  sample data only.
- **Link check.** Every link in the docs, the landing page and the privacy page resolves.

## Not built yet

- **Opt-in crash report submission.** Today the user copies diagnostics by hand. A future
  version could offer to send a crash report, off by default and shown before sending.
