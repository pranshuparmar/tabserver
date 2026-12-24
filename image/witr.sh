#!/usr/bin/env bash
# Downloads witr (https://github.com/pranshuparmar/witr) for the machines, and the
# license texts that have to come with it, and checks them against the release's
# checksums. To try a build of your own, put the same three files in a folder:
#   WITR_RELEASE=file:///path/to/folder bash image/witr.sh
set -euo pipefail

VERSION=v0.5.0
WITR_RELEASE=${WITR_RELEASE:-https://github.com/pranshuparmar/witr/releases/download/$VERSION}

out=$(cd "$(dirname "$0")/.." && pwd)/build
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"

for file in SHA256SUMS witr-linux-386 witr-licenses.txt; do
  curl -fsSL --retry 3 "$WITR_RELEASE/$file" -o "$file" || { echo "Could not download $file of witr $VERSION" >&2; exit 1; }
done
for file in witr-linux-386 witr-licenses.txt; do
  awk -v file="$file" '{ name = $2; sub(/^\*/, "", name) } name == file' SHA256SUMS > sum
  [ -s sum ] || { echo "SHA256SUMS does not list $file" >&2; exit 1; }
  sha256sum -c sum
done

mkdir -p "$out/notices"
rm -f "$out"/notices/witr*.txt
install -m 755 witr-linux-386 "$out/witr-linux-386"
install -m 644 witr-licenses.txt "$out/notices/witr-$VERSION.txt"
