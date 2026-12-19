#!/usr/bin/env bash
# Build the portable Bazzite archive and the single-file Linux AppImage.
set -euo pipefail
version=$(node -p 'require("./package.json").version')
root=release/linux-root
base="Canvas-Fogworks-$version-x86_64"
output=release/artifacts
desktop=com.canvasfogworks.app
work=$(mktemp -d release/.portable.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$output"

# Preserve the relative launcher when extracting into a directory with spaces.
portable="$work/$base"
mkdir -p "$portable/licenses"
cp -a "$root/opt/canvas-fogworks" "$portable/runtime"
ln -s runtime/canvas-fogworks "$portable/Canvas Fogworks"
cp "$root/usr/share/icons/hicolor/scalable/apps/$desktop.svg" "$portable/Canvas Fogworks.svg"
cp "$root/usr/share/doc/canvas-fogworks/THIRD_PARTY_NOTICES.md" "$portable/"
cp "$root"/usr/share/doc/canvas-fogworks/*.LICENSE "$portable/licenses/"
cat > "$portable/README.txt" <<TXT
Canvas Fogworks $version for Linux x86_64

Extract the whole folder. Open "Canvas Fogworks" and choose Run, or launch
"./Canvas Fogworks" from a terminal in this folder. Keep the runtime folder
beside the launcher. If the launcher link is missing, run ./runtime/canvas-fogworks.

Save projects outside this folder so you can replace the app when updating.
Settings and recovery data use your normal Linux user profile.
TXT
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$work" \
    -I 'zstd -T2 -10' -cf "$output/$base.tar.zst" "$base"

# Use a fixed Type 2 runtime and keep Electron's normal sandbox settings.
appdir="$work/AppDir"
cp -a "$root" "$appdir"
cp "$appdir/usr/share/applications/$desktop.desktop" "$appdir/"
cp "$appdir/usr/share/icons/hicolor/scalable/apps/$desktop.svg" "$appdir/"
ln -s "$desktop.svg" "$appdir/.DirIcon"
echo "X-AppImage-Version=$version" >> "$appdir/$desktop.desktop"
cat > "$appdir/AppRun" <<'LAUNCH'
#!/bin/sh
set -eu
exec "${APPDIR:-$(dirname "$(readlink -f "$0")")}/opt/canvas-fogworks/canvas-fogworks" "$@"
LAUNCH
chmod 755 "$appdir/AppRun"
curl -fsSL --retry 3 https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 -o "$work/runtime"
curl -fsSL --retry 3 https://raw.githubusercontent.com/AppImage/type2-runtime/dd6cebedcbddde9c82f89b011e8e1d40b6e43868/LICENSE -o "$work/LICENSE"
(
    cd "$work"
    sha256sum --check <<'CHECKSUMS'
2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  runtime
aa154fc9070614bbe7921f89db11efd1dba7a1f3a41685958110e2230f9c0ca1  LICENSE
CHECKSUMS
)
install -m644 "$work/LICENSE" "$appdir/usr/share/doc/canvas-fogworks/type2-runtime-LICENSE"
mksquashfs "$appdir" "$work/linux.squashfs" -noappend -comp zstd -Xcompression-level 15 \
    -b 1M -all-root -no-xattrs -no-progress
cat "$work/runtime" "$work/linux.squashfs" > "$output/$base.AppImage"
chmod 755 "$output/$base.AppImage"
