#!/usr/bin/env bash
# Exercise every release package without installing software on the runner.
set -euo pipefail
version=$(node -p 'require("./package.json").version')
output=release/artifacts
base="Canvas-Fogworks-$version-x86_64"
work=$(mktemp -d "$PWD/release/.smoke.XXXXXXXX")
profile_loaded=false
cleanup() {
    if "$profile_loaded"; then
        sudo apparmor_parser --remove --skip-cache "$work/profile"
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT

project_flags=()
if [[ ${1:-} == --ubuntu-runner ]]; then
    project_flags+=(--software-webgl)
fi

smoke() {
    echo "Testing $1"
    node scripts/smoke-startup.js --packaged "$1"
    node scripts/smoke-startup.js --packaged "$1" --project-open "${project_flags[@]}"
}

dpkg-deb -x "$output/canvas-fogworks_${version}_amd64.deb" "$work/ubuntu"
mkdir "$work/arch" "$work/portable build"
tar -xf "$output/canvas-fogworks-$version-1-x86_64.pkg.tar.zst" -C "$work/arch"
tar -xf "$output/$base.tar.zst" -C "$work/portable build"
# Exercise the AppImage runtime without FUSE and keep the launcher under the test directory.
image="$PWD/$output/$base.AppImage"
(cd "$work" && "$image" --appimage-extract >/dev/null)

# Ubuntu restricts unprivileged user namespaces. The installed profile only
# matches /opt, so scope the same permission to the four temporary app copies.
if [[ ${1:-} == --ubuntu-runner ]] && [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true) == 1 ]]; then
    sed "s|^profile canvas-fogworks /opt/canvas-fogworks/canvas-fogworks |profile canvas-fogworks-ci \"$work/**/canvas-fogworks\" |" \
        build/linux/ubuntu/apparmor-profile > "$work/profile"
    sudo apparmor_parser --add --skip-cache "$work/profile"
    profile_loaded=true
fi

smoke "$work/ubuntu/usr/bin/canvas-fogworks"
smoke "$work/arch/usr/bin/canvas-fogworks"
smoke "$work/portable build/$base/Canvas Fogworks"
smoke "$work/squashfs-root/AppRun"
