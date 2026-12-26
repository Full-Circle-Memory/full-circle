#!/bin/bash
# Writes dist/appcast.xml, the signed update feed for the DMG in dist/. Installed apps read it from the
# latest GitHub release, so every release needs it as an asset. release-notarize.sh runs this last,
# because the signature covers the finished DMG. Usage: scripts/release-appcast.sh
# The key is in ~/.config/full-circle/sparkle-key (OC_SPARKLE_KEY picks another file). Never commit it.
# OC_DOWNLOAD_BASE points the download somewhere else, for a local update test.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
info="$root/native/macos/build/Full Circle.app/Contents/Info.plist"
key="${OC_SPARKLE_KEY:-$HOME/.config/full-circle/sparkle-key}"
[ -r "$key" ] || { echo "no update signing key at $key" >&2; exit 1; }
version="$(plutil -extract CFBundleShortVersionString raw "$info")"
repo="https://github.com/Full-Circle-Memory/full-circle/releases"
base="${OC_DOWNLOAD_BASE:-$repo/download/v$version}"
dmg="$root/dist/Full-Circle-$version.dmg"; feed="$root/dist/appcast.xml"
[ -n "${OC_DOWNLOAD_BASE:-}" ] || xcrun stapler validate -q "$dmg" || { echo "$dmg is not notarized" >&2; exit 1; }
tools="$("$root/native/macos/sparkle.sh")/bin"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

cp "$dmg" "$tmp/"
# The update window shows the release notes, minus the download steps it does for the user.
notes="$root/dist/release-notes-$version.md"
if [ -f "$notes" ]; then sed '/^\*\*Install\*\*/,$d' "$notes" > "$tmp/Full-Circle-$version.md"
else echo "warning: no $notes, the update window will have no release notes" >&2; fi
"$tools/generate_appcast" --ed-key-file "$key" --download-url-prefix "$base/" --embed-release-notes \
  --link "$repo" --maximum-deltas 0 -o "$tmp/appcast.xml" "$tmp" >&2

# Fail here, not on someone's Mac: the feed offers this DMG, and the app's own key accepts both signatures.
"$root/native/macos/build/Full Circle.app/Contents/MacOS/node" --input-type=module - "$tmp/appcast.xml" "$dmg" \
  "$base/$(basename "$dmg")" "$(plutil -extract SUPublicEDKey raw "$info")" "$(plutil -extract CFBundleIdentifier raw "$info")" <<'JS'
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
const [feedPath, dmgPath, url, pub, bundle] = process.argv.slice(2);
const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(pub, "base64").toString("base64url") }, format: "jwk" });
const raw = readFileSync(feedPath), xml = raw.toString(), dmg = readFileSync(dmgPath);
const need = (ok, what) => { if (!ok) { console.error(`appcast: ${what}`); process.exit(1); } };
const enc = xml.match(/<enclosure [^>]*>/)?.[0] ?? "";
need(enc.includes(`url="${url}"`), `does not offer ${url}`);
need(enc.includes(`length="${dmg.length}"`), "wrong download size");
need(verify(null, dmg, key, Buffer.from(enc.match(/edSignature="([^"]+)"/)?.[1] ?? "", "base64")), "the app's key does not accept the DMG signature");
need(xml.includes(`<sparkle:bundleIdentifier>${bundle}<`), "names another app");
JS
"$tools/sign_update" --verify --ed-key-file "$key" "$tmp/appcast.xml" >&2
mv "$tmp/appcast.xml" "$feed"
echo "$feed"
