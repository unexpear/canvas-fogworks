/**
 * @module PatchSource.test
 * @description Stream source validation for packaged-game patches, including moved games and redirected inputs.
 */
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { collectGamePackage, externalizePackageStreams, game3DHtml } from "../electron/GamePackageExport";
import { readBundledGame } from "../runtime/GameUpdate";
import { readPatchSource } from "./PatchSource";

let root: string;
let htmlPath: string;
let streams: string;
let source: { mode: "3d"; serialized: string };
let payload: { id: string; bytes: Buffer };
let html: string;
let inline: string;

beforeAll(async () => {
    const sample = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    inline = await collectGamePackage(sample, readFileSync(sample, "utf8"));
    const { serialized, chunks } = externalizePackageStreams(inline);
    expect(chunks).toHaveLength(1);
    payload = chunks[0];
    html = game3DHtml(serialized, Buffer.from("player()"));
    const { build } = readBundledGame(html, "3d");
    if (build.mode !== "3d") throw new Error("Expected a 3D game.");
    source = build;
});

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fogworks-patch-"));
    htmlPath = join(root, "Game Folder", "game.html");
    streams = join(root, "Game Folder", "streams");
    mkdirSync(streams, { recursive: true });
    writeFileSync(htmlPath, html);
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

test("the previous HTML supplies only declared sibling streams and self-contained builds require no disk reads", async () => {
    writeFileSync(join(streams, payload.id + ".bin"), payload.bytes);
    writeFileSync(join(streams, "other.bin"), "unused");
    const bundled = await readPatchSource(source, htmlPath);
    expect(bundled).toEqual({ ...source, chunks: [payload] });
    expect(source).not.toHaveProperty("chunks");
    const missing = join(root, "absent", "game.html");
    expect(await readPatchSource(bundled, missing)).toBe(bundled);
    const compact = { mode: "3d" as const, serialized: inline };
    expect(await readPatchSource(compact, missing)).toBe(compact);
    expect(readFileSync(htmlPath, "utf8")).toBe(html);
});

test("a missing, shortened or corrupt source stream stops patch reconstruction", async () => {
    const file = join(streams, payload.id + ".bin");
    await expect(readPatchSource(source, htmlPath)).rejects.toThrow(/ENOENT/);
    writeFileSync(file, payload.bytes.subarray(1));
    await expect(readPatchSource(source, htmlPath)).rejects.toThrow(/size/);
    const damaged = Buffer.from(payload.bytes);
    damaged[0] ^= 1;
    writeFileSync(file, damaged);
    await expect(readPatchSource(source, htmlPath)).rejects.toThrow(/damaged/);
});

test("a redirected stream folder or hard-linked chunk is never a patch source", async () => {
    const outside = join(root, "elsewhere");
    const file = join(streams, payload.id + ".bin");
    writeFileSync(file, payload.bytes);
    linkSync(file, join(root, "linked.bin"));
    await expect(readPatchSource(source, htmlPath)).rejects.toThrow(/regular file/);
    rmSync(join(root, "linked.bin"));
    renameSync(streams, outside);
    symlinkSync(outside, streams, process.platform === "win32" ? "junction" : "dir");
    await expect(readPatchSource(source, htmlPath)).rejects.toThrow(/redirection/);
});

test("invalid stream IDs fail before touching the filesystem", async () => {
    const data = JSON.parse(source.serialized);
    const item = data.files.find((f: { id: string }) => f.id === payload.id);
    for (const id of ["../escape", "sub/file", "aux"]) {
        item.id = id;
        const bad = { ...source, serialized: JSON.stringify(data) };
        await expect(readPatchSource(bad, join(root, "missing", "game.html"))).rejects.toThrow(/package|stream/);
    }
});
