#!/bin/bash
# Builds "Full Circle.app": native shell + bundled node + the daemon (server/) + the web UI.
# The bundle ID and executable keep the old name (One Context) so privacy grants survive the rename.
# Run on a Mac with Xcode CLT. Usage: native/macos/build.sh [install]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/../.."
out="$here/build/Full Circle.app"
NODE="${OC_NODE:-$(command -v node)}"
rm -rf "$out"; mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources/server"
(cd "$root/app" && npx vite build >/dev/null)
cp -R "$root/app/dist" "$out/Contents/Resources/web"
cp -R "$root/server/src" "$root/server/bin" "$root/server/icons" "$root/server/package.json" "$out/Contents/Resources/server/"
swiftc -O -target arm64-apple-macos13.0 -o "$out/Contents/MacOS/OneContext" "$here/main.swift"
swiftc -O -target arm64-apple-macos13.0 -o "$out/Contents/MacOS/octool" "$here/octool.swift"
cp "$NODE" "$out/Contents/MacOS/node"
cp "$here/AppIcon.icns" "$here/Assets.car" "$here/StatusIcon.svg" "$out/Contents/Resources/"
cat > "$out/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Full Circle</string>
  <key>CFBundleDisplayName</key><string>Full Circle</string>
  <key>CFBundleIdentifier</key><string>com.onecontext.app</string>
  <key>CFBundleExecutable</key><string>OneContext</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIconName</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.1</string>
  <key>CFBundleVersion</key><string>0.1.1</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSAppleEventsUsageDescription</key><string>Full Circle shows the folder picker and reads from apps you choose. Nothing is changed.</string>
  <key>NSContactsUsageDescription</key><string>Full Circle reads your contacts so it can put names on messages and calls.</string>
  <key>NSCalendarsUsageDescription</key><string>Full Circle reads your calendar so your AI knows your schedule.</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>Full Circle reads your calendar so your AI knows your schedule.</string>
  <key>NSRemindersUsageDescription</key><string>Full Circle reads your reminders so your AI knows your to-dos.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>Full Circle reads your reminders so your AI knows your to-dos.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Full Circle turns your voice memos into text on this Mac. The audio never leaves it.</string>
  <key>NSPhotoLibraryUsageDescription</key><string>Full Circle reads photo dates and places so your AI can find moments. Photos stay on this Mac.</string>
</dict></plist>
PLIST

# Signing. A stable identity keeps macOS privacy grants (Full Disk Access, Contacts, ...) across
# rebuilds, because TCC matches the designated requirement, not the binary hash. See docs/SIGNING.md.
ids="$(security find-identity -v -p codesigning 2>/dev/null || true)"
SIGN="${OC_SIGN_ID:-}"
[ -z "$SIGN" ] && SIGN="$(printf '%s\n' "$ids" | awk -F'"' '/"Apple Development:/ {print $2; exit}')"
[ -z "$SIGN" ] && security find-identity -p codesigning 2>/dev/null | grep -q '"One Context Local"' && SIGN="One Context Local"
if [ -z "$SIGN" ]; then
  echo "WARNING: no signing identity found. Signing ad-hoc. macOS will forget every privacy grant on the next rebuild." >&2
  SIGN="-"
fi
# Hardened runtime on every binary (blocks code injection, DYLD_* env, unsigned libraries).
# Entitlements are the minimum each one needs: node gets JIT only, the app gets the privacy prompts.
# Notarization needs Apple's secure timestamp, so Developer ID builds get one. Local builds stay offline.
stamp="--timestamp=none"
case "$SIGN" in "Developer ID Application:"*) stamp="--timestamp" ;; esac
sign() { codesign --force --sign "$SIGN" "$stamp" --options runtime "$@"; }
sign --identifier com.onecontext.node --entitlements "$here/node.entitlements" "$out/Contents/MacOS/node"
sign --identifier com.onecontext.octool "$out/Contents/MacOS/octool"
sign --identifier com.onecontext.app --entitlements "$here/app.entitlements" "$out"
codesign --verify --deep --strict "$out"
echo "signed with: $SIGN" >&2
if [ "${1:-}" = install ]; then
  mkdir -p "$HOME/Applications"
  # "One Context.app" is the same app under its old name, so it goes too.
  rm -rf "$HOME/Applications/Full Circle.app" "$HOME/Applications/One Context.app"
  cp -R "$out" "$HOME/Applications/"; echo "$HOME/Applications/Full Circle.app"
else echo "$out"; fi
