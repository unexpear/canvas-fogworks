/**
 * @module DesktopExport
 * @description Build an unpacked game offline from the installed Electron runtime and the dedicated player bundles.
 */
import { constants, promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { desktopIdentity, parseUpdateFeed, type GameBranding } from "../core/export/ExportPresets";

export interface DesktopGame {
    html: string;
    mode: "2d" | "3d";
    branding?: GameBranding;
    chunks?: { id: string; bytes: Buffer }[];
}

// Keep the runtime list explicit. The installed editor may have projects, plugins,
// an uninstaller or update data alongside it. Nothing under resources/ is copied.
const COMMON = [
    "LICENSES.chromium.html", "chrome_100_percent.pak", "chrome_200_percent.pak", "icudtl.dat",
    "resources.pak", "snapshot_blob.bin", "v8_context_snapshot.bin", "vk_swiftshader_icd.json"
];
const HOST_FILES = {
    linux: ["chrome-sandbox", "chrome_crashpad_handler", "libEGL.so", "libGLESv2.so", "libffmpeg.so",
        "libvk_swiftshader.so", "libvulkan.so.1"],
    win32: ["d3dcompiler_47.dll", "dxcompiler.dll", "dxil.dll", "ffmpeg.dll", "libEGL.dll",
        "libGLESv2.dll", "vk_swiftshader.dll", "vulkan-1.dll"]
};
const LOCALES = new Set(("af am ar bg bn ca cs da de el en-GB en-US es-419 es et fa fi fil fr gu he hi hr hu id it " +
    "ja kn ko lt lv ml mr ms nb nl pl pt-BR pt-PT ro ru sk sl sr sv sw ta te th tr uk ur vi zh-CN zh-TW")
    .split(" ").map(locale => locale + ".pak"));

/**
 * Generate a new unsigned game launcher. Only the installed editor path
 * reads a signed runtime. Its Authenticode certificate and ASAR digest
 * belong to the editor and cannot be carried into the new executable.
 * The CLI requires an unsigned template and keeps its own ASAR digest.
 */
export function brandWindowsExecutable(binary: Buffer, branding?: GameBranding, unpacked = false): Buffer {
    // Use the CJS entry. The ESM wrapper uses createRequire(import.meta.url),
    // which cannot locate its sibling file in the bundled Electron main process.
    const { Data, NtExecutable, NtExecutableResource, Resource } = require("resedit") as typeof import("resedit");
    const { productName, version } = desktopIdentity(branding);
    const exe = NtExecutable.from(binary, { ignoreCert: unpacked });
    const resources = NtExecutableResource.from(exe);
    // An unpacked resources/app has no ASAR. Don't ship the editor archive's digest.
    if (unpacked) resources.removeResourceEntry("INTEGRITY", "ELECTRONASAR");
    const versions = Resource.VersionInfo.fromEntries(resources.entries);
    if (!versions.length) throw new Error("The Windows runtime has no version information.");
    for (const info of versions) {
        info.setFileVersion(version);
        info.setProductVersion(version);
        for (const lang of info.getAllLanguagesForStringValues()) {
            info.removeAllStringValues(lang);
            info.setStringValues(lang, {
                ProductName: productName, FileDescription: productName, InternalName: productName,
                OriginalFilename: productName + ".exe", FileVersion: version, ProductVersion: version
            });
        }
        info.outputToResourceEntries(resources.entries);
    }
    if (branding?.icon) {
        const image = Data.RawIconItem.from(Buffer.from(branding.icon, "base64"), 256, 256, 32);
        const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
        for (const group of groups.length ? groups : [{ id: 1, lang: 1033 }]) {
            Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, [image]);
        }
    }
    resources.outputResource(exe);
    return Buffer.from(exe.generate());
}

/** Only the main process chooses the runtime and bundles. The renderer supplies export settings. */
export async function publishDesktopGame(folder: string, input: DesktopGame, runtime = {
    platform: process.platform, executable: process.execPath, bundles: __dirname
}): Promise<string> {
    const { platform, bundles } = runtime;
    if (platform !== "win32" && platform !== "linux") throw new Error("Desktop export requires Windows or Linux.");
    if (input.mode !== "2d" && input.mode !== "3d") throw new Error("Choose a 2D or 3D game.");
    const { name, productName, version } = desktopIdentity(input.branding);
    const windows = platform === "win32";
    const directory = `${name}-${input.mode}-${windows ? "windows" : "linux"}-${process.arch}`;
    const output = join(await fs.realpath(folder), directory);
    const launcher = join(output, windows ? productName + ".exe" : name);
    const executable = await fs.realpath(runtime.executable);
    const host = dirname(executable);
    const locales = join(host, "locales");
    if (!(await fs.lstat(locales)).isDirectory()) throw new Error("Expected an Electron locales directory.");
    const languages = (await fs.readdir(locales)).filter(file => LOCALES.has(file));
    if (!languages.includes("en-US.pak")) throw new Error("Missing the Electron en-US locale.");
    const license = (await fs.readdir(host)).includes("LICENSE.electron.txt") ? "LICENSE.electron.txt" : "LICENSE";
    const streams = new Set<string>();
    for (const { id } of input.chunks ?? []) {
        if (input.mode !== "3d" || typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)
            || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id) || streams.has(id)) {
            throw new Error("Invalid or duplicate package stream id.");
        }
        streams.add(id);
    }
    // mkdir is the exclusive claim, including against empty folders and links.
    // Keep track of exactly what this build created for best-effort rollback.
    const files: string[] = [], directories: string[] = [];
    async function mkdir(path: string) {
        await fs.mkdir(path);
        directories.push(path);
    }
    async function write(path: string, content: string | Buffer) {
        const file = await fs.open(path, "wx");
        files.push(path);
        try { await file.writeFile(content); }
        finally { await file.close(); }
    }
    async function copy(source: string, target: string) {
        const stat = await fs.lstat(source);
        if (!stat.isFile() || !stat.size) throw new Error(`Expected an Electron runtime file at ${source}.`);
        await fs.copyFile(source, target, constants.COPYFILE_EXCL);
        files.push(target);
        // Retain executable bits for the launcher and helpers, never setuid/setgid.
        if (!windows) await fs.chmod(target, stat.mode & 0o777);
    }
    try {
        await mkdir(output);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new Error(`${directory} already exists. Choose another export folder to preserve it.`);
        }
        throw error;
    }
    try {
        const app = join(output, "resources", "app");
        await mkdir(dirname(app));
        await mkdir(app);
        // These two bundles can be inside the editor ASAR. Read via Electron's
        // fs shim, which understands both packaged and development layouts.
        await write(join(app, "main.cjs"), await fs.readFile(join(bundles, "desktopMain.cjs")));
        await write(join(app, "progressPreload.js"), await fs.readFile(join(bundles, "progressPreload.js")));
        await write(join(app, "game.html"), input.html);
        await write(join(app, "package.json"), JSON.stringify({
            name, productName, version, gameMode: input.mode, private: true, main: "main.cjs",
            ...(input.branding?.updates && { updateFeed: parseUpdateFeed(input.branding.updates) })
        }, null, 2));
        if (input.branding?.icon) await write(join(app, "icon.png"), Buffer.from(input.branding.icon, "base64"));
        if (streams.size) {
            await mkdir(join(app, "streams"));
            for (const chunk of input.chunks!) await write(join(app, "streams", chunk.id + ".bin"), chunk.bytes);
        }
        await copy(join(host, license), join(output, "LICENSE.electron.txt"));
        for (const file of [...COMMON, ...HOST_FILES[platform]]) await copy(join(host, file), join(output, file));
        await mkdir(join(output, "locales"));
        for (const file of languages) await copy(join(locales, file), join(output, "locales", file));
        // The launcher appears last, once the player, assets and libraries are in place.
        if (windows) await write(launcher, brandWindowsExecutable(await fs.readFile(executable), input.branding, true));
        else await copy(executable, launcher);
        return launcher;
    } catch (error) {
        for (const file of files.reverse()) await fs.unlink(file).catch(() => {});
        for (const path of directories.reverse()) await fs.rmdir(path).catch(() => {});
        throw error;
    }
}
