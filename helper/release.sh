#!/bin/sh
# Builds the copy of "Phone Shade Setup.app" that is given to customers: runs
# every test, puts idevicebackup2 and the libraries it needs inside the app so
# nothing depends on Homebrew, adds the licences, signs, and packs a disk image.
#
#   ./release.sh
#
#   PHONESHADE_SIGN_IDENTITY   a "Developer ID Application: ..." identity in the
#                              keychain. Without it the app is signed ad hoc and
#                              is for testing on this Mac only.
#   PHONESHADE_NOTARY_PROFILE  a notarytool keychain profile. With it the app and
#                              the disk image are sent to Apple and the tickets
#                              are stapled on.
#   PHONESHADE_NOTARY_KEY      instead of a profile (for CI): the path of an App
#   PHONESHADE_NOTARY_KEY_ID   Store Connect API key (.p8), its key ID, and the
#   PHONESHADE_NOTARY_ISSUER   issuer ID.
#   PHONESHADE_VERSION         the version to stamp on the app, e.g. 1.2.0
#                              (default: the one in mac/Info.plist). The release
#                              workflow passes the tag's.
#   PHONESHADE_BACKUP_TOOL     the idevicebackup2 to bundle (default: the one on
#                              PATH). The app runs on the macOS it was built for
#                              or later.
#
# Leaves build/PhoneShadeSetup-<version>.dmg and a .sha256 beside it. Nothing
# here talks to a phone.
set -eu
cd "$(dirname "$0")"
out="$PWD/build"
app="$out/Phone Shade Setup.app"
macos="$app/Contents/MacOS"
frameworks="$app/Contents/Frameworks"
licenses="$app/Contents/Resources/Licenses"
inside="@executable_path/../Frameworks"

die() { echo "release: $*" >&2; exit 1; }

identity="${PHONESHADE_SIGN_IDENTITY:-}"
profile="${PHONESHADE_NOTARY_PROFILE:-}"
# How notarytool signs in: a keychain profile, or an API key. Empty: no notarising.
notary=""
if [ -n "$profile" ]; then
  notary="--keychain-profile $profile"
elif [ -n "${PHONESHADE_NOTARY_KEY:-}" ]; then
  [ -f "$PHONESHADE_NOTARY_KEY" ] || die "PHONESHADE_NOTARY_KEY is not a file"
  [ -n "${PHONESHADE_NOTARY_KEY_ID:-}" ] && [ -n "${PHONESHADE_NOTARY_ISSUER:-}" ] \
    || die "PHONESHADE_NOTARY_KEY needs PHONESHADE_NOTARY_KEY_ID and PHONESHADE_NOTARY_ISSUER"
  notary="--key $PHONESHADE_NOTARY_KEY --key-id $PHONESHADE_NOTARY_KEY_ID --issuer $PHONESHADE_NOTARY_ISSUER"
fi
if [ -n "$notary" ] && [ -z "$identity" ]; then
  die "notarising was asked for without PHONESHADE_SIGN_IDENTITY; Apple only notarises an app signed with a Developer ID"
fi
tool="${PHONESHADE_BACKUP_TOOL:-$(command -v idevicebackup2 || true)}"
[ -n "$tool" ] && [ -x "$tool" ] || die "idevicebackup2 was not found; install libimobiledevice or set PHONESHADE_BACKUP_TOOL"

./build.sh test
if [ -n "${PHONESHADE_VERSION:-}" ]; then
  case "$PHONESHADE_VERSION" in
    *[!0-9.]* | .* | *. | *..*) die "PHONESHADE_VERSION must be digits and dots, like 1.2.0" ;;
  esac
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $PHONESHADE_VERSION" "$app/Contents/Info.plist" \
    && /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $PHONESHADE_VERSION" "$app/Contents/Info.plist" \
    || die "could not stamp the version"
fi
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" \
  || die "could not read the version from Info.plist"
zip="$out/PhoneShadeSetup-$version.zip"
dmg="$out/PhoneShadeSetup-$version.dmg"

# linked FILE: the libraries FILE loads that are neither part of macOS nor
# already inside the app.
linked() {
  otool -L "$1" | awk 'NR > 1 { print $1 }' | grep -v -e '^/usr/lib/' -e '^/System/' -e "^$inside/" || true
}

# keep_licence FILE: copies the licence texts of the package FILE was
# installed from, which sit two folders above it (prefix/lib/x.dylib,
# prefix/bin/tool). In Homebrew the prefix ends name/version.
keep_licence() {
  prefix="$(dirname "$(dirname "$(realpath "$1")")")"
  package="$(basename "$(dirname "$prefix")")-$(basename "$prefix")"
  [ ! -d "$licenses/$package" ] || return 0
  mkdir -p "$licenses/$package"
  found=0
  for text in "$prefix"/COPYING* "$prefix"/LICENSE* "$prefix"/LICENCE*; do
    [ -f "$text" ] || continue
    cp "$text" "$licenses/$package/"
    found=1
  done
  [ "$found" = 1 ] || die "no licence text for $1 in $prefix; it cannot be shipped without one"
  packages="$packages
  $package"
}

echo "== backup tool"
mkdir -p "$frameworks" "$licenses"
packages=""
cp "$tool" "$macos/idevicebackup2"
chmod u+w "$macos/idevicebackup2"
keep_licence "$tool"
# Each library can bring its own, so go round until a pass adds nothing.
added=1
while [ "$added" = 1 ]; do
  added=0
  for file in "$macos/idevicebackup2" "$frameworks"/*.dylib; do
    [ -f "$file" ] || continue
    for lib in $(linked "$file"); do
      case "$lib" in
        /*) ;;
        *) die "$(basename "$file") loads $lib, which is not a full path; this script cannot place it" ;;
      esac
      name="$(basename "$lib")"
      if [ ! -f "$frameworks/$name" ]; then
        cp "$lib" "$frameworks/$name" || die "could not copy $lib"
        chmod u+w "$frameworks/$name"
        install_name_tool -id "$inside/$name" "$frameworks/$name" 2>/dev/null || die "could not rename $name"
        keep_licence "$lib"
        added=1
      fi
      install_name_tool -change "$lib" "$inside/$name" "$file" 2>/dev/null \
        || die "could not point $(basename "$file") at the bundled $name"
    done
  done
done
for file in "$macos/idevicebackup2" "$frameworks"/*.dylib; do
  left="$(linked "$file")"
  [ -z "$left" ] || die "$(basename "$file") still loads from outside the app: $left"
  if otool -L "$file" | awk 'NR > 1' | grep -q -e /opt/homebrew -e /usr/local; then
    die "$(basename "$file") still points at Homebrew"
  fi
done

echo "== licences"
# Every Go module compiled into the command, and Go itself.
(cd core && go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}}@{{.Version}} {{.Dir}}{{end}}{{end}}' ./cmd/phoneshade-setup) \
  | sort -u > "$out/go-modules.txt" || die "could not list the Go modules in the command"
goroot="$(cd core && go env GOROOT)"
# Homebrew keeps Go's licence one folder above the rest of Go.
[ -f "$goroot/LICENSE" ] || goroot="$(dirname "$goroot")"
echo "go $goroot" >> "$out/go-modules.txt"
while read -r module dir; do
  dest="$licenses/$(echo "$module" | tr '/' '_')"
  mkdir -p "$dest"
  found=0
  for text in "$dir"/LICENSE* "$dir"/LICENCE* "$dir"/COPYING* "$dir"/NOTICE*; do
    [ -f "$text" ] || continue
    cp "$text" "$dest/"
    chmod u+w "$dest/$(basename "$text")"
    found=1
  done
  [ "$found" = 1 ] || die "no licence text for $module in $dir; it cannot be shipped without one"
done < "$out/go-modules.txt"
rm "$out/go-modules.txt"
cp ../LICENSE "$licenses/Phone Shade Setup (AGPL-3.0).txt"
cat > "$licenses/SOURCE-OFFER.txt" <<OFFER
Phone Shade Setup $version: other people's software inside this app

Backing up and restoring your iPhone is done by idevicebackup2, a separate
program from the libimobiledevice project, and the libraries it loads. They are
in this app as separate files, Contents/MacOS/idevicebackup2 and
Contents/Frameworks/*.dylib, built from their authors' source without changes.
The only alteration is the path each file records for finding the others, so
that they load from inside the app.

Packages and versions in this copy:
$packages

libimobiledevice, libimobiledevice-glue, libplist and libusbmuxd are free
software under the GNU Lesser General Public License, version 2.1 or later.
OpenSSL is under the Apache License 2.0. Each package's licence text is in the
folder with its name beside this file.

Written offer of source code. For three years from the day you received this
copy, Walnut Forge Ltd. Co. will send anyone who asks the complete source code
of the packages listed above, in the versions listed, for no more than the cost
of sending it. Write to support@phoneshade.app and say which version of Phone
Shade Setup you have. The same source is published by its authors at
https://github.com/libimobiledevice and https://github.com/openssl/openssl.

You may replace any of these files with your own build. Put it in the same
place under the same name, then sign the app again on your Mac:
  codesign --force --deep -s - "Phone Shade Setup.app"

The phoneshade-setup command in this app is built with Go and includes the Go
modules whose licences are in the other folders here, go-ios (MIT) among them.
Phone Shade Setup itself is AGPL-3.0-only; the licence is beside this file and
its source is yours for the asking at the same address.
OFFER

# The app must not claim to run on a macOS older than its newest part needs.
needs="$(for file in "$macos"/* "$frameworks"/*.dylib; do
  otool -l "$file" | awk '/LC_BUILD_VERSION/ { build = 1 } build && $1 == "minos" { print $2; exit }'
done | sort -t. -k1,1n -k2,2n | tail -1)"
[ -n "$needs" ] || die "could not read which macOS the bundled programs need"
# A customer build ignores the developer overrides (ProcessRunner.locate).
if [ -n "${PHONESHADE_SIGN_IDENTITY:-}" ]; then
	/usr/libexec/PlistBuddy -c "Add :PSCustomerBuild bool true" "$app/Contents/Info.plist"
fi
/usr/libexec/PlistBuddy -c "Set :LSMinimumSystemVersion $needs" "$app/Contents/Info.plist" \
  || die "could not set the minimum macOS in Info.plist"

echo "== signing"
if [ -n "$identity" ]; then
  sign() { codesign --force --options runtime --timestamp -s "$identity" "$@"; }
else
  # Ad hoc, without the hardened runtime: under it macOS refuses to load
  # libraries that carry no Team ID, and an ad hoc signature has none.
  sign() { codesign --force -s - "$@"; }
fi
# Inside out: a signature covers what is already inside it.
for file in "$frameworks"/*.dylib "$macos/idevicebackup2" "$macos/phoneshade-setup" "$app"; do
  sign "$file" || die "could not sign $file"
done
codesign --verify --deep --strict "$app" || die "the signature on the app does not verify"
# Does not look for a phone; it shows the relocated tool finds its libraries.
"$macos/idevicebackup2" --version || die "the bundled idevicebackup2 does not run"

# submit FILE: sends FILE to Apple and waits for the answer.
submit() {
  echo "== notarising $(basename "$1") (waits for Apple, up to an hour)"
  # shellcheck disable=SC2086 # $notary is a list of options
  if ! xcrun notarytool submit "$1" $notary --wait --timeout 1h > "$out/notary.log" 2>&1; then
    cat "$out/notary.log" >&2
    die "could not send $(basename "$1") to Apple, or Apple did not answer within the hour"
  fi
  cat "$out/notary.log"
  grep -q 'status: Accepted' "$out/notary.log" || die "Apple did not accept $(basename "$1"); see: xcrun notarytool log <id from above>"
}

if [ -n "$notary" ]; then
  # The app first, so its ticket is stapled on before it goes into the disk image
  # and it opens on a Mac that is offline.
  rm -f "$zip"
  ditto -c -k --keepParent "$app" "$zip" || die "could not zip the app"
  submit "$zip"
  xcrun stapler staple "$app" || die "could not staple the notarisation ticket to the app"
  rm -f "$zip"
fi

echo "== disk image"
# What the person sees on opening it: the app, and Applications to drag it to.
stage="$out/dmg"
rm -rf "$stage" "$dmg"
mkdir -p "$stage"
ditto "$app" "$stage/Phone Shade Setup.app" || die "could not copy the app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "Phone Shade Setup" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg" > /dev/null \
  || die "could not make the disk image"
rm -rf "$stage"
if [ -n "$identity" ]; then
  codesign --force --timestamp -s "$identity" "$dmg" || die "could not sign the disk image"
fi
if [ -n "$notary" ]; then
  submit "$dmg"
  xcrun stapler staple "$dmg" || die "could not staple the notarisation ticket to the disk image"
fi
hdiutil verify "$dmg" > /dev/null || die "the disk image does not verify"
(cd "$out" && shasum -a 256 "$(basename "$dmg")" > "$(basename "$dmg").sha256") || die "could not write the checksum"

echo "built: $dmg (macOS $needs or later, $(uname -m) only)"
if [ -z "$identity" ]; then
  echo "NOT FOR CUSTOMERS: signed ad hoc, so this build is for testing on this Mac only."
  echo "Set PHONESHADE_SIGN_IDENTITY and PHONESHADE_NOTARY_PROFILE for a build other Macs will open."
elif [ -z "$notary" ]; then
  echo "NOT FOR CUSTOMERS: signed but not notarised, so other Macs will refuse to open it."
  echo "Set PHONESHADE_NOTARY_PROFILE (or the PHONESHADE_NOTARY_KEY trio) as well."
fi
