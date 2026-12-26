#!/bin/bash
# Builds Full Circle with a Developer ID, checks the signatures and packs a signed DMG in dist/.
# Not notarized yet: scripts/release-notarize.sh does that. See docs/RELEASE.md.
# Usage: scripts/release-dmg.sh [--no-build]   (--no-build packs the app that is already built)
# OC_SIGN_ID picks the identity. Without it, the first Developer ID in the Keychain is used.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/native/macos/build/Full Circle.app"
export OC_SIGN_ID="${OC_SIGN_ID:-$(security find-identity -v -p codesigning | awk -F'"' '/"Developer ID Application:/ {print $2; exit}')}"
case "$OC_SIGN_ID" in
  "Developer ID Application:"*) ;;
  *) echo "needs a Developer ID Application identity, see docs/SIGNING.md" >&2; exit 1 ;;
esac
[ "${1:-}" = --no-build ] || "$root/native/macos/build.sh" >/dev/null

codesign --verify --deep --strict "$app"
fw="$app/Contents/Frameworks/Sparkle.framework"
for f in "$app" "$app/Contents/MacOS/node" "$app/Contents/MacOS/octool" "$fw" "$fw/Versions/B/Autoupdate" "$fw/Versions/B/Updater.app"; do
  info="$(codesign -dvv "$f" 2>&1)"
  for want in "flags=0x10000(runtime)" "Authority=Developer ID Application:" "Timestamp="; do
    [[ "$info" == *"$want"* ]] || { echo "$f: no $want" >&2; exit 1; }
  done
done

version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
dmg="$root/dist/Full-Circle-$version.dmg"
stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/Full Circle.app"
ln -s /Applications "$stage/Applications"
mkdir -p "$root/dist"
hdiutil create -quiet -ov -volname "Full Circle" -srcfolder "$stage" -fs HFS+ -format UDZO "$dmg"
codesign --force --sign "$OC_SIGN_ID" --timestamp "$dmg"
codesign --verify --strict "$dmg"
echo "$dmg"
