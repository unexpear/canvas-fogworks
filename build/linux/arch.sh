#!/usr/bin/env bash
# Package the Linux tree prepared by stage.sh with Arch's own makepkg.
set -euo pipefail

version=$(node -p 'require("./package.json").version')
if [[ $version =~ ^([0-9]+\.[0-9]+\.[0-9]+)(-(alpha|beta|rc)\.([0-9]+))?$ ]]; then
    # Arch compares 1.2.3rc1 before 1.2.3. Keep the release tag in the asset name.
    pkgver="${BASH_REMATCH[1]}${BASH_REMATCH[3]}${BASH_REMATCH[4]}"
else
    echo "Unsupported release version: $version" >&2
    exit 1
fi

output="release/artifacts/canvas-fogworks-$version-1-x86_64.pkg.tar.zst"
test -x release/linux-root/usr/bin/canvas-fogworks
mkdir -p release/artifacts
work=$(mktemp -d "$PWD/release/.arch.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

# The container only needs the prebuilt payload and recipe. Keep the rest of
# the checkout out of the container and give it one empty output directory.
image=docker.io/library/archlinux:base-devel@sha256:77c25013573c376b92eb96021aa0e2920d7430c0cb81c44dcfe98838d4b05b4a
docker run --rm -i --network=none --cap-drop=ALL --security-opt=no-new-privileges \
    --user "$(id -u):$(id -g)" --env HOME=/tmp --env "FOGWORKS_PKGVER=$pkgver" \
    --volume "$PWD/release/linux-root:/payload:ro" \
    --volume "$PWD/build/linux/PKGBUILD:/PKGBUILD:ro" \
    --volume "$work:/out" "$image" bash -euo pipefail <<'ARCH'
cd "$(mktemp -d)"
cp /PKGBUILD .
# No compilation or execution of the desktop app is needed in the build image.
makepkg --nodeps --nosign --nocolor
archive="canvas-fogworks-$FOGWORKS_PKGVER-1-x86_64.pkg.tar.zst"
pacman -Qip "$archive"
test "$(pacman -Qp "$archive")" = "canvas-fogworks $FOGWORKS_PKGVER-1"
mkdir verified
bsdtar -xf "$archive" -C verified
test -s verified/.MTREE
test -x verified/usr/bin/canvas-fogworks
test ! -u verified/opt/canvas-fogworks/chrome-sandbox
diff -qr --no-dereference /payload/opt verified/opt
diff -qr --no-dereference /payload/usr verified/usr
cp "$archive" /out/package
ARCH

mv "$work/package" "$output"
echo "Verified $output"
