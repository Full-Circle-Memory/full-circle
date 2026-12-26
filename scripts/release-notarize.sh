#!/bin/bash
# Notarizes the app that scripts/release-dmg.sh built, staples it, packs it in a new DMG, then
# notarizes and staples that too. Ends with Gatekeeper checks, dist/SHA256SUMS.txt and the signed
# update feed, dist/appcast.xml. Uploads to Apple's notary service only. Usage: scripts/release-notarize.sh
# Needs a stored login once: xcrun notarytool store-credentials full-circle
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/native/macos/build/Full Circle.app"
profile="${OC_NOTARY_PROFILE:-full-circle}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# notarytool exits 0 on a rejected upload, so read the status and show Apple's reasons.
notarize() {
  xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --output-format json > "$tmp/result.json"
  local id status
  id="$(plutil -extract id raw "$tmp/result.json")"; status="$(plutil -extract status raw "$tmp/result.json")"
  echo "$(basename "$1"): $status ($id)"
  [ "$status" = Accepted ] || { xcrun notarytool log "$id" --keychain-profile "$profile" >&2; exit 1; }
}

ditto -c -k --keepParent "$app" "$tmp/Full Circle.zip"
notarize "$tmp/Full Circle.zip"
xcrun stapler staple -q "$app"

dmg="$("$root/scripts/release-dmg.sh" --no-build)"
notarize "$dmg"
xcrun stapler staple -q "$dmg"

xcrun stapler validate -q "$app"
xcrun stapler validate -q "$dmg"
for check in "execute|$app" "open|$dmg"; do
  out="$(/usr/sbin/spctl --assess --type "${check%%|*}" --context context:primary-signature -vv "${check#*|}" 2>&1)" || { echo "$out" >&2; exit 1; }
  echo "$out"
  [[ "$out" == *"source=Notarized Developer ID"* ]] || exit 1
done
(cd "$root/dist" && shasum -a 256 "$(basename "$dmg")" > SHA256SUMS.txt && cat SHA256SUMS.txt)
"$root/scripts/release-appcast.sh"
