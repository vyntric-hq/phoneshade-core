#!/bin/sh
# Builds the full setup helper for this Mac and assembles "Phone Shade Setup.app"
# in helper/build/. Unsigned: signing and notarising are release steps.
#
#   ./build.sh          build and assemble
#   ./build.sh test     run every test first (Go, Swift, and the Mac shell
#                       driving the real command against its pretend phone)
set -eu
cd "$(dirname "$0")"
out="$PWD/build"
app="$out/Phone Shade Setup.app"
mkdir -p "$out"

echo "== command (Go)"
(cd core && go build -trimpath -o "$out/phoneshade-setup" ./cmd/phoneshade-setup)

if [ "${1:-}" = "test" ]; then
  echo "== tests (Go)"
  (cd core && go vet ./... && go test -race -count=1 ./...)
  echo "== tests (Swift)"
  (cd mac && PHONESHADE_SETUP_CLI="$out/phoneshade-setup" swift test)
fi

echo "== app (Swift)"
(cd mac && swift build -c release)
bin="$(cd mac && swift build -c release --show-bin-path)"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$bin/PhoneShadeSetup" "$app/Contents/MacOS/PhoneShadeSetup"
cp "$out/phoneshade-setup" "$app/Contents/MacOS/phoneshade-setup"
cp mac/Info.plist "$app/Contents/Info.plist"
# The backup tool is looked for beside the command first. A release build
# places a relocatable idevicebackup2 here; a development build falls back
# to the one Homebrew installs.
echo "built: $app"
