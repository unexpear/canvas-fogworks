#!/usr/bin/env bash
# Stage the common x86_64 Linux layout and produce the Ubuntu package.
set -euo pipefail
umask 022
export LC_ALL=C

version=$(node -p 'require("./package.json").version')
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$ ]]; then
    echo "Unsupported release version: $version" >&2
    exit 1
fi
name=canvas-fogworks
desktop=com.canvasfogworks.app
source_dir=release/linux-unpacked
root=release/linux-root
output="release/artifacts/${name}_${version}_amd64.deb"
node scripts/check-package.js "$source_dir/resources/app.asar"
if [[ $(file -b "$source_dir/$name") != "ELF 64-bit "*"x86-64"* ]]; then
    echo "Expected an x86_64 Electron build in $source_dir" >&2
    exit 1
fi

# Assemble in a fresh directory so an old build cannot add files to the package.
work=$(mktemp -d release/.linux-stage.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
shared=$work/shared
app=$shared/opt/$name
share=$shared/usr/share
docs=$share/doc/$name
install -d "$app" "$shared/usr/bin" "$docs"
cp -a "$source_dir/." "$app/"
# The editor loads app.asar directly. There is no updater in this distribution.
rm -f "$app/resources/default_app.asar" "$app/resources/app-update.yml"
chmod 0755 "$app/chrome-sandbox"
ln -s "../../opt/$name/$name" "$shared/usr/bin/$name"
test -x "$shared/usr/bin/$name"
install -Dm644 build/icon.svg "$share/icons/hicolor/scalable/apps/$desktop.svg"
install -Dm644 "build/linux/$desktop.desktop" "$share/applications/$desktop.desktop"
if command -v desktop-file-validate >/dev/null; then
    desktop-file-validate "$share/applications/$desktop.desktop"
fi
install -m644 THIRD_PARTY_NOTICES.md "$docs/"
for license in LICENSE.electron.txt LICENSES.chromium.html; do
    ln -s "../../../../opt/$name/$license" "$docs/$license"
    test -s "$docs/$license"
done
for dep in react react-dom scheduler; do
    install -m644 "node_modules/$dep/LICENSE" "$docs/$dep.LICENSE"
done
install -m644 node_modules/uuid/LICENSE.md "$docs/uuid.LICENSE"

# Only the Ubuntu package needs this AppArmor profile. Keep its installation
# path and the executable path in the profile in sync.
deb=$work/ubuntu
cp -a "$shared" "$deb"
install -m644 build/linux/ubuntu/apparmor-profile "$deb/opt/$name/resources/"
install -d "$deb/etc/apparmor.d"
ln -s "../../opt/$name/resources/apparmor-profile" "$deb/etc/apparmor.d/$name"
test -s "$deb/etc/apparmor.d/$name"
cat > "$deb/usr/share/doc/$name/copyright" <<'NOTICE'
Canvas Fogworks
https://github.com/unexpear/canvas-fogworks

See THIRD_PARTY_NOTICES.md, LICENSE.electron.txt, LICENSES.chromium.html
and the React, React DOM, Scheduler and uuid license files in this directory.
NOTICE

# Debian prereleases must sort before the corresponding final version.
deb_version=${version/-/\~}
size=$(du -sk --apparent-size "$deb" | cut -f1)
install -d "$deb/DEBIAN"
sed -e "s/@VERSION@/$deb_version/" -e "s/@INSTALLED_SIZE@/$size/" \
    build/linux/ubuntu/control.in > "$deb/DEBIAN/control"
for script in postinst prerm; do
    sh -n "build/linux/ubuntu/$script"
    install -m755 "build/linux/ubuntu/$script" "$deb/DEBIAN/"
done
(
    cd "$deb"
    find opt usr etc -type f -print0 | sort -z | xargs -0 md5sum > DEBIAN/md5sums
)

archive=$work/package.deb
dpkg-deb --root-owner-group -Zxz -z4 --build "$deb" "$archive"
test "$(dpkg-deb --field "$archive" Version)" = "$deb_version"
test "$(dpkg-deb --field "$archive" Architecture)" = amd64
dpkg-deb --raw-extract "$archive" "$work/verified"
diff -qr --no-dereference "$deb" "$work/verified"
test -x "$work/verified/usr/bin/$name"

mkdir -p release/artifacts
rm -rf -- "$root"
mv "$shared" "$root"
mv "$archive" "$output"
echo "Verified $output and staged $root"
