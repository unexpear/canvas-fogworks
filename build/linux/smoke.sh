#!/usr/bin/env bash
# Exercise every release package without installing software on the runner.
set -euo pipefail
version=$(node -p 'require("./package.json").version')
output=release/artifacts
base="Canvas-Fogworks-$version-x86_64"
work=$(mktemp -d release/.smoke.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT

smoke() {
    echo "Testing $1"
    node scripts/smoke-startup.js --packaged "$1"
    node scripts/smoke-startup.js --packaged "$1" --project-open
}

dpkg-deb -x "$output/canvas-fogworks_${version}_amd64.deb" "$work/ubuntu"
mkdir "$work/arch" "$work/portable build"
tar -xf "$output/canvas-fogworks-$version-1-x86_64.pkg.tar.zst" -C "$work/arch"
tar -xf "$output/$base.tar.zst" -C "$work/portable build"
smoke "$work/ubuntu/usr/bin/canvas-fogworks"
smoke "$work/arch/usr/bin/canvas-fogworks"
smoke "$work/portable build/$base/Canvas Fogworks"
# Hosted runners do not need a FUSE mount to test the embedded launcher.
APPIMAGE_EXTRACT_AND_RUN=1 smoke "$output/$base.AppImage"
