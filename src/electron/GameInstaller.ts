/**
 * @module GameInstaller
 * @description Produce per-user Linux and Windows installers from a freshly staged game. Each release owns a distinct install directory.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { desktopIdentity } from "../core/export/ExportPresets";
import { type DesktopGame, publishDesktopGame } from "./DesktopExport";

const run = promisify(execFile);
type Game = Pick<DesktopGame, "mode" | "branding">;
export type NsisTool = { path: string; env: { NSISDIR: string } };
type Payload = {
    id: string; title: string; version: string; mode: Game["mode"]; executable: string;
    files: string[]; directories: string[];
};

async function inventory(launcher: string, game: Game, windows: boolean): Promise<Payload> {
    if (game.mode !== "2d" && game.mode !== "3d") throw new Error("Choose a 2D or 3D game.");
    const { productName, name, version } = desktopIdentity(game.branding);
    if (windows && productName.toLowerCase() === "uninstall") throw new Error("Choose another game title. Uninstall.exe is reserved.");
    const executable = basename(launcher);
    if (executable !== (windows ? productName + ".exe" : name)) throw new Error("Unexpected game launcher.");
    const digest = createHash("sha256").update(productName).digest("hex").slice(0, 12);
    const id = `fogworks-${name.slice(0, 24)}-${digest}-${game.mode}-${version}-${process.arch}`;
    const files: string[] = [], directories: string[] = [];
    async function scan(folder: string) {
        for (const entry of await fs.readdir(join(dirname(launcher), folder), { withFileTypes: true })) {
            const relative = folder + entry.name;
            // Only the branded Windows executable can have a user-defined filename.
            if (relative !== executable && !/^[\w.+ -]+$/.test(entry.name)) throw new Error("Unexpected game file name.");
            if (entry.isDirectory()) {
                await scan(relative + "/");
                directories.push(relative);
            } else if (entry.isFile()) files.push(relative);
            else throw new Error("Expected regular game files.");
        }
    }
    await scan("");
    if (!files.includes(executable)) throw new Error("Missing game launcher.");
    return { id, title: productName, version, mode: game.mode, executable, files, directories };
}

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

function linuxScript(payload: Payload, size: number, checksum: string, icon: boolean) {
    const { id, title, version, executable, files, directories } = payload;
    // All substitutions are literals. The launcher uses desktop-entry quoting,
    // which differs from shell quoting, including for % field codes.
    return String.raw`#!/bin/bash
set -euo pipefail
export PATH=/usr/bin:/bin
umask 077
fail() { echo "$1" >&2; exit 1; }
data="${'\${XDG_DATA_HOME:-$HOME/.local/share}'}"
[[ "$data" == /* && ! "$data" =~ [[:cntrl:]] ]] || fail "Expected an absolute data folder."
id=${quote(id)}
title=${quote(title + " " + version)}
dest="$data/$id"
apps="$data/applications"
menu="$apps/$id.desktop"
exe="$dest/${executable}"
uninstall() {
    [[ -d "$dest" && ! -L "$dest" && -f "$dest/.installed" && ! -L "$dest/.installed" &&
        "$(cat "$dest/.installed")" == "$id" ]] || fail "Could not verify this installation."
    for dir in ${[".", ...directories].map(quote).join(" ")}; do
        [[ ! -L "$dest/$dir" ]] || fail "A game folder is now a link. Inspect it before uninstalling."
    done
    if [[ ! -L "$(dirname "$menu")" && -f "$menu" && ! -L "$menu" ]] && grep -Fqx "X-Fogworks-Release=$id" "$menu"; then rm -- "$menu"; fi
    for file in ${[...files, "uninstall.sh", ".installed"].map(quote).join(" ")}; do rm -f -- "$dest/$file"; done
    for dir in ${[...directories, "."].map(quote).join(" ")}; do
        if [[ "$dir" == . ]]; then rmdir -- "$dest" 2>/dev/null || true
        else rmdir -- "$dest/$dir" 2>/dev/null || true; fi
    done
    echo "Uninstalled $title. Player saves are preserved."
}
case "${'\${1:-}'}" in
    --uninstall) uninstall; exit 0 ;;
    --help) echo "Run with --yes to install $title or --uninstall to remove it."; exit 0 ;;
    --yes) ;;
    "") read -r -p "Install $title in $dest? [y/N] " choice
        [[ "$choice" == y || "$choice" == Y ]] || exit 0 ;;
    *) fail "Use --help for usage." ;;
esac
[[ ! -e "$dest" && ! -L "$dest" && ! -e "$menu" && ! -L "$menu" ]] || fail "This release already exists. Uninstall it first."
[[ ! -L "$apps" ]] || fail "The applications folder is a link."
mkdir -p -- "$apps"
stage=$(mktemp -d -- "$data/.fogworks-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tail -c ${size} -- "$0" > "$stage/game.tar.gz"
(cd "$stage"; echo '${checksum}  game.tar.gz' | sha256sum -c --status -) || fail "Damaged installer payload."
mkdir "$stage/app"
tar --no-same-owner -xzf "$stage/game.tar.gz" -C "$stage/app"
printf '%s\n' "$id" > "$stage/app/.installed"
{
    echo '#!/bin/bash'
    echo 'set -euo pipefail'
    echo 'export PATH=/usr/bin:/bin'
    declare -p id title dest menu
    declare -f fail uninstall
    echo uninstall
} > "$stage/app/uninstall.sh"
chmod 755 "$stage/app/uninstall.sh"
{
    echo '[Desktop Entry]'
    echo 'Type=Application'
    printf 'Name=%s\n' "$title"
    printf 'Exec=/usr/bin/env -- "%s"\n' "$(printf '%s' "$exe" | sed 's/[\\"$${"`"}]/\\&/g;s/\\/\\\\/g;s/%/%%/g')"
    ${icon ? String.raw`printf 'Icon=%s\n' "$(printf '%s' "$dest/game-icon.png" | sed 's/\\/\\\\/g')"` : ""}
    echo 'Categories=Game;'
    echo 'Terminal=false'
    echo "X-Fogworks-Release=$id"
} > "$stage/launcher"
mv -nT -- "$stage/app" "$dest"
[[ ! -d "$stage/app" ]] || fail "Installation folder already exists."
if ! (set -o noclobber; cat "$stage/launcher" > "$menu"); then
    mv -T -- "$dest" "$stage/app"
    fail "Could not create the application menu entry."
fi
echo "Installed $title. Run $exe to play or $dest/uninstall.sh to remove it."
exit 0
`;
}

async function linuxInstaller(stage: string, source: string, payload: Payload, icon?: string) {
    const archive = join(stage, "game.tar.gz"), setup = join(stage, "setup.run");
    const args = ["-czf", archive, "-C", source, "."];
    if (icon) {
        await fs.writeFile(join(stage, "game-icon.png"), Buffer.from(icon, "base64"), { flag: "wx" });
        args.push("-C", stage, "game-icon.png");
        payload.files.push("game-icon.png");
    }
    await run("/usr/bin/tar", args, { env: { PATH: "/usr/bin:/bin" } });
    const digest = createHash("sha256");
    const input = await fs.open(archive, "r");
    try {
        const output = await fs.open(setup, "wx", 0o755);
        try {
            // Reserve the exact prefix length so the compressed game only crosses memory once.
            const size = (await input.stat()).size;
            const prefix = (sha: string) => Buffer.from(linuxScript(payload, size, sha, !!icon));
            await output.writeFile(prefix("0".repeat(64)));
            const buffer = Buffer.allocUnsafe(1024 * 1024);
            let copied = 0;
            while (copied < size) {
                const { bytesRead } = await input.read(buffer);
                if (!bytesRead) throw new Error("Incomplete game archive.");
                const part = buffer.subarray(0, bytesRead);
                digest.update(part);
                await output.writeFile(part);
                copied += bytesRead;
            }
            const header = prefix(digest.digest("hex"));
            if ((await output.write(header, 0, header.length, 0)).bytesWritten !== header.length) {
                throw new Error("Incomplete installer header.");
            }
        } finally { await output.close(); }
    } finally { await input.close(); }
    return setup;
}

// Windows filenames and branding already exclude quotes, separators and controls.
// Emit a literal dollar even before NSIS variable and preprocessor syntax.
const nsis = (text: string) => text.replace(/\$/g, () => "${U+0024}").replace(/\//g, "\\");

async function windowsInstaller(stage: string, source: string, payload: Payload, compiler: NsisTool) {
    const { title, version, mode, id, executable, files, directories } = payload;
    if (dirname(source) !== dirname(stage) || !/^[a-z0-9-]+$/i.test(basename(source))) throw new Error("Invalid installer staging folder.");
    const key = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + id;
    const link = "$SMPROGRAMS\\" + nsis(title) + " " + version + " (" + mode + ").lnk";
    const installed = "$LOCALAPPDATA\\Programs\\" + id;
    const program = "$INSTDIR\\" + nsis(executable);
    // A replaced subdirectory could otherwise redirect the uninstaller into unrelated files.
    const guard = ["", ...directories].map(dir => {
        const folder = dir ? "$INSTDIR\\" + nsis(dir) : "$INSTDIR";
        return `System::Call 'kernel32::GetFileAttributesW(w "${folder}") i.r0'
    IntCmp $0 -1 +4
    IntOp $0 $0 & 0x400
    IntCmp $0 0 +2
    Abort "Installation folder is a reparse point."`;
    }).join("\n");
    const cleanup = [
        ...files.map(file => `Delete "$INSTDIR\\${nsis(file)}"`),
        ...directories.map(folder => `RMDir "$INSTDIR\\${nsis(folder)}"`),
        'Delete "$INSTDIR\\Uninstall.exe"', 'RMDir "$INSTDIR"'
    ].join("\n");
    const script = String.raw`Unicode true
RequestExecutionLevel user
SetCompressor zlib
Name "${nsis(title)} ${version}"
OutFile "setup.exe"
VIProductVersion "${version}.0"
VIAddVersionKey "ProductName" "${nsis(title)}"
VIAddVersionKey "FileDescription" "${nsis(title)} Setup"
VIAddVersionKey "FileVersion" "${version}"
VIAddVersionKey "LegalCopyright" ""
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Section
    StrCpy $INSTDIR "${installed}"
    IfFileExists "$INSTDIR" exists
    IfFileExists "${link}" exists
    ReadRegStr $0 HKCU "${key}" "UninstallString"
    StrCmp $0 "" +2
        Goto exists
    MessageBox MB_YESNO "Install $(^Name) for this user?" /SD IDYES IDNO cancel
    SetOverwrite off
    ClearErrors
    SetOutPath "$INSTDIR"
    IfErrors failed
    File /r "${nsis("../" + basename(source))}\*"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "${link}" "${program}"
    WriteRegStr HKCU "${key}" "DisplayName" "$(^Name)"
    WriteRegStr HKCU "${key}" "DisplayVersion" "${version}"
    WriteRegStr HKCU "${key}" "DisplayIcon" "${program}"
    WriteRegStr HKCU "${key}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    IfErrors failed
    Goto done
    failed:
        Delete "${link}"
        DeleteRegKey HKCU "${key}"
        SetOutPath "$TEMP"
        ${cleanup}
        Abort "Installation failed."
    exists:
        Abort "This release already exists. Uninstall it first."
    cancel:
        Quit
    done:
SectionEnd
Section "Uninstall"
    StrCmp $INSTDIR "${installed}" +2
        Abort "Uninstaller is outside the game folder."
    ReadRegStr $0 HKCU "${key}" "UninstallString"
    StrCmp $0 '"$INSTDIR\Uninstall.exe"' +2
        Abort "Installation registration changed."
    ${guard}
    Delete "${link}"
    DeleteRegKey HKCU "${key}"
    ${cleanup}
SectionEnd
`;
    await fs.writeFile(join(stage, "setup.nsi"), "\ufeff" + script, { flag: "wx" });
    const flag = process.platform === "win32" ? "/" : "-";
    await run(compiler.path, [flag + "NOCONFIG", flag + "V2", "setup.nsi"], {
        cwd: stage, windowsHide: true, env: { ...process.env, ...compiler.env }
    });
    return join(stage, "setup.exe");
}

/** Both callers own a fresh private build tree. No renderer-chosen source directory or compiler. */
export async function createGameInstaller(folder: string, launcher: string, game: Game, compiler?: NsisTool) {
    const source = dirname(launcher);
    const payload = await inventory(launcher, game, !!compiler);
    const stage = await fs.mkdtemp(join(dirname(source), ".fogworks-setup-"));
    const { name, version } = desktopIdentity(game.branding);
    const suffix = compiler ? "windows-" + process.arch + ".exe" : "linux-" + process.arch + ".run";
    const filename = `${name}-${game.mode}-${version}-setup-${suffix}`;
    const destination = join(folder, filename);
    try {
        const file = compiler ? await windowsInstaller(stage, source, payload, compiler)
            : await linuxInstaller(stage, source, payload, game.branding?.icon);
        try { await fs.link(file, destination); }
        catch (error) {
            if (!["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            await fs.copyFile(file, destination, constants.COPYFILE_EXCL);
        }
        return destination;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(filename + " already exists. Choose another folder.");
        throw error;
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
}

export async function publishGameInstaller(folder: string, input: DesktopGame, tools: string) {
    const stage = await fs.mkdtemp(join(await fs.realpath(folder), ".fogworks-game-"));
    try {
        const launcher = await publishDesktopGame(stage, input);
        const compiler = process.platform === "win32"
            ? { path: join(tools, "Bin", "makensis.exe"), env: { NSISDIR: tools } } : undefined;
        return await createGameInstaller(folder, launcher, input, compiler);
    } finally { await fs.rm(stage, { recursive: true, force: true, maxRetries: 3 }); }
}
