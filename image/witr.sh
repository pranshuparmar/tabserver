#!/usr/bin/env bash
# Builds witr (https://github.com/pranshuparmar/witr) for the machines. Releases
# up to v0.4.0 have no 32-bit x86 binary, so it is compiled here from source.
# Once v0.5.0 is out, both machines can use its witr-linux-386 instead.
set -euo pipefail

out=$(cd "$(dirname "$0")/.." && pwd)/build
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

build() { # machine, version to show, commit, main package, kind of floating point
  local src=$work/$1 pkg=github.com/pranshuparmar/witr/internal/version date
  mkdir -p "$out/$1" "$out/notices" "$src"
  cd "$src"
  git init -q
  git fetch -q --depth 1 https://github.com/pranshuparmar/witr "$3"
  git -c advice.detachedHead=false checkout -q "$3"
  date=$(TZ=UTC git log -1 --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd)
  CGO_ENABLED=0 GOOS=linux GOARCH=386 GO386=$5 go build -mod=vendor -trimpath \
    -ldflags "-s -w -X $pkg.Version=$2 -X $pkg.Commit=${3:0:7} -X $pkg.BuildDate=$date" \
    -o "$out/$1/witr" "$4"

  # The licenses of witr and of the libraries compiled into it, for the notices.
  if [ -x packaging/licenses.sh ]; then
    packaging/licenses.sh > "$out/notices/witr-$2.txt"
  else
    {
      cat LICENSE
      find vendor -type f \( -iname 'license*' -o -iname 'copying*' -o -iname 'notice*' \) | LC_ALL=C sort | while read -r file; do
        printf '\n\n---- %s ----\n\n' "${file#vendor/}"
        cat "$file"
      done
      printf '\n\n---- Go ----\n\n'
      cat "$(go env GOROOT)/LICENSE"
    } > "$out/notices/witr-$2.txt"
  fi
  ls -la "$out/$1/witr"
}

rm -f "$out"/notices/witr*.txt
build tabserver v0.4.0 f10d298522d5f3cf354073bfca81e50f9b528a8a . sse2
# witr's staging branch, for as long as v0.5.0 is not released.
build witr v0.5.0-staging b5ecb5e91ccd91a43ffcee2bde7700462fb24387 ./cmd/witr softfloat
