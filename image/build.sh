#!/usr/bin/env bash
# Builds the guest: an Alpine x86 root filesystem packed as an initramfs, plus its kernel.
# Needs root (chroot), an x86-64 Linux host, and build/witr from witr.sh.
# Output goes to build/.
set -euo pipefail

BRANCH=v3.25
MIRROR=https://dl-cdn.alpinelinux.org/alpine/$BRANCH
SEABIOS=https://deb.debian.org/debian/pool/main/s/seabios/seabios_1.17.0-1_all.deb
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

echo "== overlay"
cp -r "$here/rootfs/." "$root/"
cp "$here/../node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2" "$root/var/www/html/archivo.woff2"
cp "$out/witr" "$root/usr/local/bin/witr"
chmod 755 "$root"/etc/init.d/rcS "$root"/usr/local/bin/* "$root"/usr/local/sbin/* "$root"/var/www/html/cgi-bin/*
rm -rf "$root"/var/cache/apk/* "$root"/usr/share/{man,doc} "$root"/lib/apk/db/installed
ln -sf /sbin/init "$root/init"
chroot "$root" /bin/sh -c 'mkdir -p /var/log/lighttpd /run && chown lighttpd:lighttpd /var/log/lighttpd'
chown -R 0:0 "$root/var/www" "$root/etc" "$root/usr/local"

echo "== initramfs"
# Sorted, because this order decides what "rm -rf /" reaches first: the guest lists
# the newest entries first, so /var goes early and the site dies at once.
( cd "$root" && find . | sed 's|^\./||' | LC_ALL=C sort > "$work/list" && cp "$work/list" "$root/.list" )
chroot "$root" /bin/sh -c 'grep -vx -e .list -e . /.list | cpio -o -H newc' > "$work/initramfs"
gzip -9 -c "$work/initramfs" > "$out/initramfs.gz"

echo "== bios"
curl -fsS "$SEABIOS" -o "$work/seabios.deb"
echo "$SEABIOS_SHA256  $work/seabios.deb" | sha256sum -c --quiet
dpkg-deb -x "$work/seabios.deb" "$work/bios"
cp "$work/bios/usr/share/seabios/bios-256k.bin" "$out/bios.bin"
cp "$work/bios/usr/share/seabios/vgabios-stdvga.bin" "$out/vgabios.bin"

ls -la "$out"
