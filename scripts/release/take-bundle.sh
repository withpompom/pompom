#!/bin/sh
# One target's bundle, taken from the artifact its own build job uploaded (docs/release-workflow.md).
# The artifact was downloaded by the ID that build's upload step gave, as it was uploaded (a zip,
# not unpacked), into a folder of its own. That folder must hold the one zip; its SHA-256 must be the
# digest the same upload step gave (Codex's recheck: a name can be deleted and uploaded again by any
# job of the run, an ID and its digest cannot); and the zip must hold exactly that target's three
# files, as plain files, and nothing else: the archive, its sum naming that archive alone, and the
# check's record naming the same sum and archive. They are unpacked beside the folder, then copied
# into the folder the release gathers, refusing any file already there, so no job's artifact can
# stand in for another target's or add a file beside them. Prints the archive's sum.
#
#   sh scripts/release/take-bundle.sh <download folder> <version> <target> <into> "<target>=<digest> ..."
#
# The runner's own tools only (sha256sum or shasum, unzip): it runs where nothing is installed.
set -eu
fail() {
  echo "take-bundle: $*" >&2
  exit 1
}
[ $# -eq 5 ] || fail "give the download's folder, the version, the target, the folder to copy into and the digests"
download=$1 version=$2 target=$3 into=$4 digests=$5
case "$target" in
darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64) extension=tar.gz ;;
win32-x64) extension=zip ;;
*) fail "not a target: $target" ;;
esac
printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?' || fail "not a version: $version"
name="pompom-$version-$target.$extension"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | cut -d' ' -f1
  else
    shasum -a 256 <"$1" | cut -d' ' -f1
  fi
}

# The digest its build's upload step gave, and only one.
digest=$(printf '%s\n' "$digests" | tr ' ' '\n' | sed -n "s/^$target=//p")
[ "$(printf '%s\n' "$digests" | tr ' ' '\n' | grep -c "^$target=")" = 1 ] || fail "$target: not one digest given for it"
printf '%s\n' "$digest" | grep -Eqx '[0-9a-f]{64}' || fail "$target: its build gave no SHA-256 digest"

# The download: one plain file, the zip its build uploaded.
{ [ -d "$download" ] && [ ! -L "$download" ]; } || fail "$target: no download folder"
[ "$(find "$download" -mindepth 1 | wc -l | tr -d ' ')" = 1 ] || fail "$target: the download is not one file"
zip=$(find "$download" -mindepth 1)
{ [ -f "$zip" ] && [ ! -L "$zip" ]; } || fail "$target: the download is not a plain file"
[ "$(sha256 "$zip")" = "$digest" ] || fail "$target: the download is not the artifact its build uploaded"
# Exactly the three names, so nothing it unpacks can lie in a folder or outside this one.
listed=$(unzip -Z1 "$zip" </dev/null | LC_ALL=C sort) || fail "$target: the artifact is not a zip"
expected=$(printf '%s\n' "$name" "$name.check.json" "$name.sha256" | LC_ALL=C sort)
[ "$listed" = "$expected" ] || fail "$target: the artifact holds other files than $name, its sum and its check"
# Check the stored types before extraction: macOS's unzip itself refuses links, hiding their names.
# With one member named, Info-ZIP's short listing has no header or totals; '-' means a plain file.
for f in "$name" "$name.sha256" "$name.check.json"; do
  entry=$(LC_ALL=C unzip -Z -s "$zip" "$f" </dev/null) || fail "$target: the artifact is not a zip"
  case "$entry" in
  -*) ;;
  *) fail "$target: $f is not a plain file" ;;
  esac
done
from="$download.files"
{ [ ! -e "$from" ] && [ ! -L "$from" ]; } || fail "$target: $from is there already"
mkdir "$from"
unzip -qq "$zip" -d "$from" </dev/null || fail "$target: the artifact could not be unpacked"

got=$(cd "$from" && find . -mindepth 1 -print | LC_ALL=C sort)
want=$(printf './%s\n' "$name" "$name.check.json" "$name.sha256" | LC_ALL=C sort)
[ "$got" = "$want" ] || fail "$target: the artifact holds other files than $name, its sum and its check"
for f in "$name" "$name.sha256" "$name.check.json"; do
  { [ -f "$from/$f" ] && [ ! -L "$from/$f" ]; } || fail "$target: $f is not a plain file"
done

[ "$(wc -l <"$from/$name.sha256" | tr -d ' ')" = 1 ] || fail "$target: the sum file is not one line"
line=$(cat "$from/$name.sha256")
sum=${line%%  *}
[ "${line#*  }" = "$name" ] || fail "$target: the sum file names another archive"
printf '%s\n' "$sum" | grep -Eqx '[0-9a-f]{64}' || fail "$target: the sum file holds no SHA-256"
[ "$(sha256 "$from/$name")" = "$sum" ] || fail "$target: the archive is not the one its sum names"
grep -Fq "\"sha256\": \"$sum\"" "$from/$name.check.json" || fail "$target: the check was not of this archive"
grep -Fq "\"archive\": \"$name\"" "$from/$name.check.json" || fail "$target: the check names another archive"

mkdir -p "$into"
for f in "$name" "$name.sha256" "$name.check.json"; do
  { [ ! -e "$into/$f" ] && [ ! -L "$into/$f" ]; } || fail "$target: $f is there already"
done
for f in "$name" "$name.sha256" "$name.check.json"; do
  cp "$from/$f" "$into/$f"
done
echo "$sum"
