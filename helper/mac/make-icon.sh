#!/bin/sh
# Draws mac/AppIcon.icns from the brand's app icon. The result is committed,
# so building the app needs no SVG tool; run this again only when the brand
# icon changes.
#
#   mac/make-icon.sh [path/to/app-icon-dark.svg]
#
# The brand folder is kept beside this repository, not in it. Needs
# rsvg-convert (librsvg); sips and iconutil come with macOS.
set -eu
cd "$(dirname "$0")"
svg="${1:-../../../brand/app-icon-dark.svg}"

die() { echo "make-icon: $*" >&2; exit 1; }
[ -f "$svg" ] || die "no icon at $svg; pass the path to the brand's app-icon-dark.svg"
command -v rsvg-convert >/dev/null || die "rsvg-convert was not found; it draws the SVG (it is part of librsvg)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
set="$work/AppIcon.iconset"
mkdir "$set"

# A Mac icon is the rounded square at 824 points in a 1024 canvas, the
# margin left clear. The brand's dark icon is that square edge to edge.
rsvg-convert --page-width 1024 --page-height 1024 --width 824 --height 824 --left 100 --top 100 \
  -o "$work/1024.png" "$svg" || die "could not draw $svg"

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$work/1024.png" --out "$set/icon_${size}x${size}.png" >/dev/null \
    || die "could not make the $size point icon"
  double=$((size * 2))
  sips -z "$double" "$double" "$work/1024.png" --out "$set/icon_${size}x${size}@2x.png" >/dev/null \
    || die "could not make the $size point icon at 2x"
done
iconutil -c icns -o AppIcon.icns "$set" || die "iconutil could not write AppIcon.icns"
echo "wrote: $PWD/AppIcon.icns"
