#!/bin/bash
# Downloads the pinned Sparkle release (the updater) once and prints its folder. build.sh takes the
# framework from it, scripts/release-appcast.sh takes the signing tools. To move to a newer one,
# change the version and its sha256 together.
set -euo pipefail
version=2.11.1
sha=d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98
dir="$(cd "$(dirname "$0")" && pwd)/build/sparkle-$version"
if [ ! -x "$dir/bin/generate_appcast" ]; then
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/sparkle.tar.xz" "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz"
  echo "$sha  $tmp/sparkle.tar.xz" | shasum -a 256 -c - >&2
  mkdir "$tmp/out"
  tar -xf "$tmp/sparkle.tar.xz" -C "$tmp/out" ./Sparkle.framework ./bin ./LICENSE
  mkdir -p "$(dirname "$dir")"; rm -rf "$dir"; mv "$tmp/out" "$dir"
fi
echo "$dir"
