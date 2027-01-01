/**
 * @module DesktopExport.test
 * @description Exercise both host layouts, Windows resources, exclusive export and recovery from failed copies.
 */
import {
    chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
    symlinkSync, unlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Format, NtExecutable, NtExecutableResource, Resource } from "resedit";
import { brandWindowsExecutable, publishDesktopGame } from "./DesktopExport";

let root: string, destination: string;
beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "desktop-export-")));
    destination = join(root, "game builds");
    mkdirSync(destination);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const emptyPng = "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAABFUlEQVR4nO3BMQEAAADCoPVP7WsIo"
    + "A".repeat(339) + "eAMBPAABPO1TCQAAAABJRU5ErkJggg==";
const branding = { title: "Paper Rockets", version: "1.2.345", icon: emptyPng };
const entry = { mode: "2d" as const, html: "The bundled player" };
const language = { lang: 1033, codepage: 1200 };

function makePE() {
    const exe = NtExecutable.createEmpty(false, false);
    const resources = NtExecutableResource.from(exe);
    Resource.VersionInfo.create({ lang: 1033, fixedInfo: {}, strings: [{
        ...language, values: { ProductName: "Editor", CompanyName: "Runtime company" }
    }] }).outputToResourceEntries(resources.entries);
    resources.replaceResourceEntryFromString("INTEGRITY", "ELECTRONASAR", 1033, "archive digest");
    resources.outputResource(exe);
    return Buffer.from(exe.generate());
}

function runtime(platform: "linux" | "win32") {
    const host = join(root, "editor"), bundles = join(host, "resources", "dist");
    const executable = join(host, platform === "linux" ? "editor" : "Editor.exe");
    mkdirSync(bundles, { recursive: true });
    mkdirSync(join(host, "locales"));
    const native = platform === "linux"
        ? ["LICENSE", "chrome-sandbox", "chrome_crashpad_handler", "libEGL.so", "libGLESv2.so", "libffmpeg.so",
            "libvk_swiftshader.so", "libvulkan.so.1"]
        : ["LICENSE.electron.txt", "d3dcompiler_47.dll", "dxcompiler.dll", "dxil.dll", "ffmpeg.dll",
            "libEGL.dll", "libGLESv2.dll", "vk_swiftshader.dll", "vulkan-1.dll"];
    for (const file of [...native, "LICENSES.chromium.html", "chrome_100_percent.pak", "chrome_200_percent.pak",
        "icudtl.dat", "resources.pak", "snapshot_blob.bin", "v8_context_snapshot.bin", "vk_swiftshader_icd.json",
        "locales/en-US.pak", "locales/pt-BR.pak", "locales/mod.pak", "plugins.dll", "project.vde", "resources/app.asar"]) {
        writeFileSync(join(host, file), file);
    }
    writeFileSync(join(bundles, "desktopMain.cjs"), "player");
    writeFileSync(join(bundles, "progressPreload.js"), "bridge");
    writeFileSync(executable, platform === "linux" ? "Linux runtime" : makePE());
    chmodSync(executable, 0o755);
    return { executable, platform, bundles };
}

test("Linux keeps the runnable host, notices, dedicated player and stream bytes, excluding editor and unrelated files", async () => {
    const host = runtime("linux");
    const chunks = [{ id: "texture-0", bytes: Buffer.from([1, 2, 3]) }];
    const launcher = await publishDesktopGame(destination, { ...entry, mode: "3d", branding, chunks }, host);
    const out = dirname(launcher), app = join(out, "resources", "app");
    expect(launcher).toBe(join(destination, "paper-rockets-3d-linux-" + process.arch, "paper-rockets"));
    expect(readFileSync(launcher, "utf8")).toBe("Linux runtime");
    if (process.platform !== "win32") expect(statSync(launcher).mode & 0o7777).toBe(0o755);
    expect(readFileSync(join(out, "LICENSE.electron.txt"), "utf8")).toBe("LICENSE");
    expect(readdirSync(join(out, "resources"))).toEqual(["app"]);
    expect(readdirSync(join(out, "locales")).sort()).toEqual(["en-US.pak", "pt-BR.pak"]);
    expect(existsSync(join(out, "plugins.dll"))).toBe(false);
    expect(existsSync(join(out, "project.vde"))).toBe(false);
    expect(JSON.parse(readFileSync(join(app, "package.json"), "utf8"))).toEqual({
        name: "paper-rockets", productName: branding.title, version: branding.version,
        gameMode: "3d", private: true, main: "main.cjs"
    });
    expect(readFileSync(join(app, "main.cjs"), "utf8")).toBe("player");
    expect(readFileSync(join(app, "progressPreload.js"), "utf8")).toBe("bridge");
    expect(readFileSync(join(app, "game.html"), "utf8")).toBe(entry.html);
    expect(readFileSync(join(app, "streams", "texture-0.bin"))).toEqual(chunks[0].bytes);
    expect(readFileSync(join(app, "icon.png")).toString("base64")).toBe(emptyPng);
});

test("Windows sets game title, version and PNG icon on a new executable and preserves CLI archive integrity", async () => {
    const host = runtime("win32");
    const before = readFileSync(host.executable);
    const exe = await publishDesktopGame(destination, { ...entry, branding }, host);
    expect(exe).toBe(join(destination, "paper-rockets-2d-windows-" + process.arch, "Paper Rockets.exe"));
    expect(readFileSync(host.executable)).toEqual(before);
    const app = join(dirname(exe), "resources", "app");
    expect(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).gameMode).toBe("2d");
    expect(existsSync(join(app, "streams"))).toBe(false);
    const pe = (bytes: Buffer) => NtExecutableResource.from(NtExecutable.from(bytes));
    const unpacked = pe(readFileSync(exe));
    const packed = pe(brandWindowsExecutable(before, branding));
    expect(unpacked.getResourceEntriesAsString("INTEGRITY", "ELECTRONASAR")).toEqual([]);
    expect(packed.getResourceEntriesAsString("INTEGRITY", "ELECTRONASAR")).toEqual([[1033, "archive digest"]]);
    for (const { entries } of [unpacked, packed]) {
        const [version] = Resource.VersionInfo.fromEntries(entries);
        expect(version.fixedInfo.fileVersionMS).toBe(65538);
        expect(version.fixedInfo.productVersionLS).toBe(345 << 16);
        const strings = version.getStringValues(language);
        expect(strings).toMatchObject({ ProductName: branding.title, ProductVersion: branding.version,
            FileVersion: branding.version, OriginalFilename: "Paper Rockets.exe" });
        expect(strings).not.toHaveProperty("CompanyName");
        expect(Buffer.from(entries.find(item => item.type === 3)!.bin).toString("base64")).toBe(branding.icon);
    }
});

test("a signed editor exports a separate unsigned game without transferring its signature or changing the editor", async () => {
    const host = runtime("win32");
    const unsigned = makePE();
    // Model a PE certificate table. The exporter never needs signing credentials.
    const marker = Buffer.from("editor certificate table");
    const editor = Buffer.concat([unsigned, marker]);
    const dos = Format.ImageDosHeader.from(editor);
    const nt = Format.ImageNtHeaders.from(editor, dos.newHeaderAddress);
    nt.optionalHeaderDataDirectory.set(Format.ImageDirectoryEntry.Certificate, {
        virtualAddress:unsigned.length, size:marker.length
    });
    writeFileSync(host.executable, editor);
    expect(() => brandWindowsExecutable(editor, branding)).toThrow(/signed executable/);
    const launcher = await publishDesktopGame(destination, { ...entry, branding }, host);
    const game = readFileSync(launcher);
    expect(game.includes(marker)).toBe(false);
    expect(NtExecutable.from(game).newHeader.optionalHeaderDataDirectory.get(Format.ImageDirectoryEntry.Certificate).size).toBe(0);
    expect(readFileSync(host.executable)).toEqual(editor);
});

test("two writers cannot share a destination and existing builds, empty folders and links survive untouched", async () => {
    const host = runtime("linux");
    const build = () => publishDesktopGame(destination, entry, host);
    const results = await Promise.allSettled([build(), build()]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const launcher = join(destination, "canvas-fogworks-game-2d-linux-" + process.arch, "canvas-fogworks-game");
    expect(readFileSync(launcher, "utf8")).toBe("Linux runtime");
    const out = dirname(launcher);
    rmSync(out, { recursive: true });
    mkdirSync(out);
    await expect(build()).rejects.toThrow(/already exists/);
    expect(readdirSync(out)).toEqual([]);
    rmSync(out, { recursive: true });
    const unrelated = join(root, "other");
    mkdirSync(unrelated);
    symlinkSync(unrelated, out, process.platform === "win32" ? "junction" : "dir");
    await expect(build()).rejects.toThrow(/already exists/);
    expect(readdirSync(unrelated)).toEqual([]);
});

test("bad metadata and stream paths fail before writes and an incomplete runtime rolls back only the current build", async () => {
    const host = runtime("linux");
    const outside = join(destination, "art");
    writeFileSync(outside, "keep");
    await expect(publishDesktopGame(destination, { ...entry, branding: { ...branding, title: "../../art" } }, host))
        .rejects.toThrow(/title/);
    const chunk = { id: "file", bytes: Buffer.from("bad") };
    for (const chunks of [[{ ...chunk, id: "../../art" }], [chunk, chunk]]) {
        await expect(publishDesktopGame(destination, { ...entry, mode: "3d", chunks }, host)).rejects.toThrow(/stream id/);
    }
    unlinkSync(join(dirname(host.executable), "libGLESv2.so"));
    await expect(publishDesktopGame(destination, entry, host)).rejects.toThrow(/libGLESv2/);
    expect(readdirSync(destination)).toEqual(["art"]);
    expect(readFileSync(outside, "utf8")).toBe("keep");
});
