# Signing the Mac app

## Why it matters

macOS stores privacy grants (Full Disk Access, Contacts, Calendars, Automation, ...) against the
app's **designated requirement** (DR). An ad-hoc signature (`codesign --sign -`) has a DR that is
just the binary hash (cdhash). Every rebuild changes the hash, so macOS treats it as a new app and
every grant is lost. A real certificate gives a DR tied to the bundle id plus the certificate, which
stays the same across rebuilds.

## What build.sh does

`native/macos/build.sh` picks an identity in this order:

1. `OC_SIGN_ID` env var (a name or SHA-1 from `security find-identity -v -p codesigning`)
2. the first "Apple Development" identity in the keychain
3. a self-signed "One Context Local" code-signing cert, if present
4. ad-hoc, with a loud warning (grants reset on every rebuild)

It signs `node` (`com.onecontext.node`) and `octool` (`com.onecontext.octool`), then the app
(`com.onecontext.app`) with the hardened runtime (`--options runtime`). node gets
only `native/macos/node.entitlements` (JIT); the app gets `native/macos/app.entitlements` (the privacy
prompts it asks for). Developer ID builds get Apple's secure timestamp, which notarization needs. Other
builds use `--timestamp=none`, so they work offline. Then it runs `codesign --verify --deep --strict`.

## Checking the identity

With an Apple Development cert the designated requirement (DR) looks like:

```
identifier "com.onecontext.app" and anchor apple generic and
certificate leaf[subject.CN] = "Apple Development: Your Name (XXXXXXXXXX)" and
certificate 1[field.1.2.840.113635.100.6.2.1] /* exists */
```

Two rebuilds produced the same DR. Check with `codesign -d -r- "Full Circle.app"`.

## Public releases

Releases are signed with a "Developer ID Application" certificate through `scripts/release-dmg.sh`, then
notarized with `scripts/release-notarize.sh`. See [RELEASE.md](RELEASE.md). The Developer ID has a
different DR than Apple Development, so a Mac that moves from a local build to a release grants each
permission once more.

## Notes

- Builds made on another Mac must use the same certificate, or the DR changes and that Mac's grants
  reset once. Export the cert + key from Keychain Access (.p12) and import it there, or set
  `OC_SIGN_ID` to the same identity.
- Grants follow the responsible app. The bundled node daemon is a child of Full Circle, so a grant
  to Full Circle covers it.
- When launched from Terminal, macOS attributes access to Terminal instead. Test grants by opening
  the app from Finder.
- Apple Development certs expire after a year. After renewal the leaf CN usually stays the same, so the DR should
  still match.
- If codesign fails with `errSecInternalComponent`, the login keychain is locked (common over SSH).
  Unlock it in a GUI session, then rebuild.

## Re-sign by hand

```
OC_SIGN_ID="Apple Development: Your Name (XXXXXXXXXX)" native/macos/build.sh
codesign -dv --verbose=4 "native/macos/build/Full Circle.app"
codesign -d -r- "native/macos/build/Full Circle.app"
```

After switching from ad-hoc to the cert, grant each permission once more. After that they stick.
