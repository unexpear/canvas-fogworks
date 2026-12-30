/**
 * @module GamePatch.test
 * @description Binary patch size, reconstruction and corruption checks with real 2D, inline 3D and streamed 3D game packages.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml } from "../core/export/GameExport";
import { collectGamePackage, externalizePackageStreams } from "../electron/GamePackageExport";
import { gameBuildId, type SaveBuild } from "../electron/SaveCompatibility";
import { applyGamePatch, createGamePatch, isGamePatch, PATCH_LIMIT } from "./GamePatch";
import { createGameUpdate, readBundledGame, readGameUpdate } from "./GameUpdate";

const brand = { title: "Copper & Snow", version: "1.0.0" };
function twoD(name: string) {
    const doc = gameReference();
    doc.metadata.project_name = name;
    const levels = { level0: { content: serializeDocument(doc), links: {} } };
    return { mode: "2d" as const, game: { entry: "level0", levels } };
}
const original = readBundledGame(gameHtml(twoD("First").game, "AA==", brand), "2d");
function full(previous: SaveBuild, build: SaveBuild, version = "1.1.0") {
    return createGameUpdate({ title: brand.title, version, fromGameId: gameBuildId(previous), build });
}
const next = full(original.build, twoD("A new area with snow ☃"));
const patch = createGamePatch(original.build, next);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

test("an inserted 2D name reuses shifted game data and produces a deterministic independent update", () => {
    const envelope = Buffer.concat([Buffer.of(0), next, Buffer.of(1)]);
    expect(createGamePatch(original.build, envelope.subarray(1, -1)).equals(patch)).toBe(true);
    expect(isGamePatch(patch)).toBe(true);
    expect(isGamePatch(next)).toBe(false);
    expect(isGamePatch(patch.subarray(0, 4))).toBe(false);
    expect(patch.length).toBeLessThan(next.length / 3);
    expect(patch.includes("A new area with snow ☃")).toBe(true);
    const sliced = Buffer.concat([Buffer.of(0), patch, Buffer.of(1)]);
    const result = applyGamePatch(original.build, sliced.subarray(1, -1));
    sliced.fill(0);
    expect(result.equals(next)).toBe(true);
    expect(readGameUpdate(result).fromGameId).toBe(original.gameId);

    const updated = readGameUpdate(result).build;
    const third = full(updated, twoD("Final"), "1.2.0");
    const secondPatch = createGamePatch(updated, third);
    expect(applyGamePatch(updated, secondPatch).equals(third)).toBe(true);
    expect(() => applyGamePatch(original.build, secondPatch)).toThrow(/different starting build/);
    expect(() => createGamePatch(updated, next)).toThrow(/different starting build/);
});

async function spatial() {
    const file = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    const serialized = await collectGamePackage(file, readFileSync(file, "utf8"));
    return { mode: "3d" as const, serialized };
}

test("patches handle inline 3D data, migrations and changes between inline and streamed layouts", async () => {
    const base = await spatial();
    const manifest = JSON.parse(base.serialized);
    manifest.saveMigrations = [{ fromGameId: gameBuildId(base), versions: [6] }];
    const changed = { ...base, serialized: JSON.stringify(manifest) };
    const streamed = { mode: "3d" as const, ...externalizePackageStreams(changed.serialized) };
    for (const [previous, build] of [[base, changed], [changed, streamed], [streamed, changed]]) {
        const target = full(previous, build);
        const delta = createGamePatch(previous, target);
        expect(delta.length).toBeLessThan(target.length / 2);
        expect(applyGamePatch(previous, delta).equals(target)).toBe(true);
    }
    expect(() => createGamePatch(original.build, full(original.build, changed))).toThrow(/player mode/);
});

test("a single edit inside a large 3D stream reuses its unchanged prefix and suffix", async () => {
    const base = await spatial();
    const model = JSON.parse(base.serialized);
    const gltf = model.files.find((file: { kind: string }) => file.kind === "gltf");
    const data = model.files.find((file: { kind: string }) => file.kind === "buffer");
    const json = JSON.parse(Buffer.from(gltf.data, "base64").toString());
    const large = Buffer.alloc(256 * 1024);
    for (let at = 0; at < large.length; at += 4) large.writeUInt32LE(at, at);
    Buffer.from(data.data, "base64").copy(large);
    json.buffers[0].byteLength = large.length;
    const text = Buffer.from(JSON.stringify(json));
    Object.assign(gltf, { bytes: text.length, data: text.toString("base64") });
    Object.assign(data, { bytes: large.length, data: large.toString("base64") });
    const previous = { mode: "3d" as const, ...externalizePackageStreams(JSON.stringify(model)) };
    large[100003] ^= 17;
    data.data = large.toString("base64");
    const changed = { mode: "3d" as const, ...externalizePackageStreams(JSON.stringify(model)) };
    const target = full(previous, changed);
    const delta = createGamePatch(previous, target);
    expect(delta.length).toBeLessThan(2048);
    expect(applyGamePatch(previous, delta).equals(target)).toBe(true);
    // A long changed region still allows the later unchanged geometry to be reused.
    large.fill(0xff, 2051, 62058);
    data.data = large.toString("base64");
    const edited = full(previous, { mode: "3d", ...externalizePackageStreams(JSON.stringify(model)) });
    const largerPatch = createGamePatch(previous, edited);
    expect(largerPatch.length).toBeLessThan(64000);
    expect(applyGamePatch(previous, largerPatch).equals(edited)).toBe(true);
    expect(() => createGamePatch({ ...previous, chunks: [] }, target)).toThrow(/stream/);
    previous.chunks[0].bytes[3] ^= 1;
    expect(() => applyGamePatch(previous, delta)).toThrow(/stream/);
    target[target.length - 1] ^= 1;
    expect(() => createGamePatch(changed, target)).toThrow(/checksum/);
});

// Recompute the envelope digest to exercise the parser beyond transport damage.
function checked(bytes: Buffer) {
    sha(bytes.subarray(40)).copy(bytes, 8);
    return applyGamePatch(original.build, bytes);
}

test("reject damaged patch bytes and unsupported formats before reconstruction", () => {
    for (const index of [0, 7, 8, 41, 106, patch.length - 1]) {
        const bad = Buffer.from(patch);
        bad[index] ^= 1;
        expect(() => applyGamePatch(original.build, bad)).toThrow(/format|checksum/);
    }
    expect(() => applyGamePatch(original.build, patch.subarray(0, 7))).toThrow(/size/);
    expect(() => applyGamePatch(original.build, patch.subarray(0, -1))).toThrow(/checksum/);
    expect(() => applyGamePatch(original.build, Buffer.concat([patch, Buffer.of(0)]))).toThrow(/checksum/);
});

test("a checked envelope cannot authorize a bad length, source offset or operation budget", () => {
    const header = patch.subarray(0, 108);
    const operation = (length: number, offset?: number, size = next.length) => {
        const bytes = Buffer.concat([header, Buffer.alloc(offset === undefined ? 4 : 8)]);
        bytes.writeUInt32LE(size, 104);
        bytes.writeInt32LE(length, 108);
        if (offset !== undefined) bytes.writeUInt32LE(offset, 112);
        return () => checked(bytes);
    };
    expect(operation(4, 0, PATCH_LIMIT + 1)).toThrow(/target size/);
    expect(operation(1, 0, 0)).toThrow(/target size/);
    expect(operation(0)).toThrow(/operation length/);
    expect(operation(-0x80000000, 0)).toThrow(/operation length/);
    expect(operation(20)).toThrow(/Truncated/);
    expect(operation(-40)).toThrow(/Truncated/);
    expect(operation(-32, 0xffffffff)).toThrow(/copy exceeds/);
    expect(operation(4, 0)).toThrow(/Incomplete/);
    const tooMany = Buffer.concat([header, Buffer.alloc(262145 * 5, Buffer.of(1, 0, 0, 0, 65))]);
    tooMany.writeUInt32LE(262145, 104);
    expect(() => checked(tooMany)).toThrow(/operation list/);
});

test("a patch must reconstruct the declared update and pass the normal content and predecessor checks", () => {
    const badResult = Buffer.from(patch);
    badResult[72] ^= 1;
    expect(() => checked(badResult)).toThrow(/Reconstructed/);
    const literal = (bytes: Buffer) => {
        const result = Buffer.concat([patch.subarray(0, 108), Buffer.alloc(4), bytes]);
        sha(bytes).copy(result, 72);
        result.writeUInt32LE(bytes.length, 104);
        result.writeInt32LE(bytes.length, 108);
        return () => checked(result);
    };
    expect(literal(Buffer.alloc(100, 7))).toThrow(/update format/);
    expect(literal(full(twoD("Wrong"), twoD("Destination")))).toThrow(/different starting build/);
    expect(() => checked(Buffer.concat([patch, Buffer.of(1)]))).toThrow(/operation list/);
});
