#!/usr/bin/env bash
# Builds the two machines: Alpine x86 root filesystems packed as initramfs, plus the
# kernel that they share. Needs root (chroot), an x86-64 Debian or Ubuntu host, and
# what witr.sh downloads. Output goes to build/ and build/<machine>/.
set -euo pipefail

BRANCH=v3.25
MIRROR=https://dl-cdn.alpinelinux.org/alpine/$BRANCH
# Debian removes old versions from its mirrors, but its archive keeps them.
SEABIOS="https://snapshot.debian.org/archive/debian/20250909T203333Z/pool/main/s/seabios/seabios_1.17.0-1_all.deb
https://deb.debian.org/debian/pool/main/s/seabios/seabios_1.17.0-1_all.deb"
SEABIOS_SHA256=3b957cbc305adaeafec78db2575bd122107647c653ba8eaa4f4348f9153295d0
PACKAGES="alpine-baselayout alpine-release busybox lighttpd nano ncurses-terminfo-base"

here=$(cd "$(dirname "$0")" && pwd)
out=$here/../build
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work"/{tool,keys,kernel,bios}
root=$work/root
mkdir -p "$root"

newest() { curl -fsS "$MIRROR/main/$1/" | grep -oE "$2-[0-9][^\"<>]*\.apk" | head -1; }

echo "== apk"
curl -fsS "$MIRROR/main/x86_64/$(newest x86_64 apk-tools-static)" -o "$work/apk.apk"
tar xzf "$work/apk.apk" -C "$work/tool" sbin/apk.static 2>/dev/null
curl -fsS "$MIRROR/main/x86_64/$(newest x86_64 alpine-keys)" -o "$work/keys.apk"
tar xzf "$work/keys.apk" -C "$work/keys" usr/share/apk/keys 2>/dev/null
apk() { "$work/tool/sbin/apk.static" --arch x86 --keys-dir "$work/keys/usr/share/apk/keys" -X "$MIRROR/main" -X "$MIRROR/community" --no-cache "$@"; }

echo "== root filesystem"
# shellcheck disable=SC2086
apk --root "$root" --initdb add $PACKAGES

echo "== kernel"
apk fetch --output "$work" linux-virt
tar xzf "$work"/linux-virt-*.apk -C "$work/kernel" boot/vmlinuz-virt lib/modules 2>/dev/null || true
cp "$work/kernel/boot/vmlinuz-virt" "$out/vmlinuz"
moddir=$(find "$work/kernel" -type d -path '*/modules/*' -name kernel | head -1)
mkdir -p "$root/lib/modules/net"
for m in failover net_failover virtio_net; do
  find "$moddir" -name "$m.ko.gz" -exec sh -c 'gunzip -c "$1" > "$2"' _ {} "$root/lib/modules/net/$m.ko" \;
  test -s "$root/lib/modules/net/$m.ko"
done

echo "== notices"
mkdir -p "$out/notices"
{
  # What apk installed: name, version, license, and the recipe it was built from.
  awk -F: '
    /^$/ { if (name) print name "\t" version "\t" license "\t" origin "\t" commit; name = "" }
    { value = $0; sub(/^[^:]*:/, "", value) }
    $1 == "P" { name = value } $1 == "V" { version = value } $1 == "L" { license = value }
    $1 == "o" { origin = value } $1 == "c" { commit = value }
  ' "$root/lib/apk/db/installed"
  tar xzOf "$work"/linux-virt-*.apk .PKGINFO 2>/dev/null | awk -F ' = ' '
    { v[$1] = $2 } END { print v["pkgname"] "\t" v["pkgver"] "\t" v["license"] "\t" v["origin"] "\t" v["commit"] }'
} > "$out/notices/alpine.tsv"
grep -q "^linux-virt	[0-9]" "$out/notices/alpine.tsv"
grep -q "^busybox	[0-9]" "$out/notices/alpine.tsv"
for text in GPL-2 GPL-3 LGPL-2.1 LGPL-3 Apache-2.0; do cp -L "/usr/share/common-licenses/$text" "$out/notices/$text.txt"; done

echo "== packages done"
rm -rf "$root"/var/cache/apk/* "$root"/usr/share/{man,doc} "$root"/lib/apk/db/installed
ln -sf /sbin/init "$root/init"

pack() { # machine, its root filesystem
  local name=$1 root=$2
  mkdir -p "$out/$name"
  cp "$out/witr-linux-386" "$root/usr/local/bin/witr"
  find "$root"/etc/init.d "$root"/usr/local "$root"/var/www/html -type f \( -path '*bin/*' -o -name rcS -o -name '*.cgi' \) -exec chmod 755 {} +
  chroot "$root" /bin/sh -c 'mkdir -p /var/log/lighttpd /run && chown lighttpd:lighttpd /var/log/lighttpd'
  chown -R 0:0 "$root/var/www" "$root/etc" "$root/usr/local" "$root/root" "$root/srv"
  # Sorted, because this order decides what "rm -rf /" reaches first: the guest lists
  # the newest entries first, so /var goes early and the site dies at once.
  ( cd "$root" && find . | sed 's|^\./||' | LC_ALL=C sort > "$work/list" && cp "$work/list" "$root/.list" )
  chroot "$root" /bin/sh -c 'grep -vx -e .list -e . /.list | cpio -o -H newc' > "$work/initramfs"
  gzip -9 -c "$work/initramfs" > "$out/$name/initramfs.gz"
}

echo "== machine: tabserver"
cp -a "$root" "$work/tabserver"
cp -r "$here/rootfs/." "$work/tabserver/"
cp "$here/../node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2" "$work/tabserver/var/www/html/archivo.woff2"
pack tabserver "$work/tabserver"

echo "== machine: witr"
# The same files, with rootfs-witr on top and without the website.
cp -a "$root" "$work/witr"
cp -r "$here/rootfs/." "$work/witr/"
rm -rf "$work"/witr/var/www/html/* "$work"/witr/etc/init.d/lighttpd "$work"/witr/etc/lighttpd
cp -r "$here/rootfs-witr/." "$work/witr/"
pack witr "$work/witr"

echo "== bios"
for url in $SEABIOS; do
  curl -fsSL --retry 2 --max-time 60 "$url" -o "$work/download" || continue
  echo "$SEABIOS_SHA256  $work/download" | sha256sum -c --quiet || continue
  mv "$work/download" "$work/seabios.deb"
  break
done
test -s "$work/seabios.deb"
dpkg-deb -x "$work/seabios.deb" "$work/bios"
cp "$work/bios/usr/share/seabios/bios-256k.bin" "$out/bios.bin"
cp "$work/bios/usr/share/seabios/vgabios-stdvga.bin" "$out/vgabios.bin"
cp "$work/bios/usr/share/doc/seabios/copyright" "$out/notices/seabios.txt"

ls -la "$out" "$out"/{tabserver,witr}
