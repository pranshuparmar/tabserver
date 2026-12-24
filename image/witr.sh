#!/usr/bin/env bash
# Builds witr (https://github.com/pranshuparmar/witr) for the guest. Its releases
# have no 32-bit x86 binary, so it is compiled here from the release's source.
set -euo pipefail

VERSION=v0.4.0
COMMIT=f10d298522d5f3cf354073bfca81e50f9b528a8a

out=$(cd "$(dirname "$0")/.." && pwd)/build
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
mkdir -p "$out"

git -c advice.detachedHead=false clone -q --depth 1 --branch "$VERSION" https://github.com/pranshuparmar/witr "$src"
cd "$src"
[ "$(git rev-parse HEAD)" = "$COMMIT" ] || { echo "witr $VERSION is not the commit we expect"; exit 1; }

pkg=github.com/pranshuparmar/witr/internal/version
date=$(TZ=UTC git log -1 --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd)
CGO_ENABLED=0 GOOS=linux GOARCH=386 go build -mod=vendor -trimpath \
  -ldflags "-s -w -X $pkg.Version=$VERSION -X $pkg.Commit=${COMMIT:0:7} -X $pkg.BuildDate=$date" \
  -o "$out/witr" .

# The licenses of witr and of the libraries compiled into it, for the site's notices.
mkdir -p "$out/notices"
{
  echo "witr $VERSION"; echo; cat LICENSE
  find vendor -type f \( -iname 'license*' -o -iname 'copying*' -o -iname 'notice*' \) | LC_ALL=C sort | while read -r file; do
    printf '\n\n---- %s ----\n\n' "${file#vendor/}"
    cat "$file"
  done
} > "$out/notices/witr.txt"
ls -la "$out/witr"
