/**
 * @module CookMesh.test
 * @description Triangle reduction through GLB, data URI and streamed glTF builds, including shared and deforming meshes.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CookOptions } from "../core/export/ExportPresets";
import { parseGlb, parseGltf, type GltfJson } from "../core/import/Gltf";
import { createPackageReader, GAME_PACKAGE_LIMITS } from "../runtime/GamePackage";
import { RuntimeProject } from "../runtime/RuntimeProject";
import { prepareMeshCook } from "./CookMesh";
import { cookModel } from "./CookModel";
import { GameAssetCook } from "./GameAssetCook";
import { collectGamePackage, externalizePackageStreams, GameBuildCache } from "./GamePackageExport";

const cook: CookOptions = { target: "web", optimize: false, maxTextureSize: 0, meshRatio: 50 };
const prefix = "data:application/octet-stream;base64,";

// A flat patch with 128 triangles, an open boundary and interleaved normals and UVs.
// Place the vertices *after* the index view to exercise offset and alignment changes.
function grid(width = 4) {
    const bin = Buffer.alloc(384 * width + 81 * 28);
    let offset = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const i = y * 9 + x;
        for (const n of [i, i + 1, i + 9, i + 9, i + 1, i + 10]) {
            bin.writeUIntLE(n, offset, width);
            offset += width;
        }
    }
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
        bin.writeFloatLE(x, offset);
        bin.writeFloatLE(y, offset + 4);
        bin.writeFloatLE(1, offset + 20);
        bin.writeUInt16LE(Math.round(65535 * x / 8), offset + 24);
        bin.writeUInt16LE(Math.round(65535 * y / 8), offset + 26);
        offset += 28;
    }
    const json: GltfJson = {
        asset: { version: "2.0" }, nodes: [{ mesh: 0 }], buffers: [{ byteLength: bin.length }],
        bufferViews: [{ buffer: 0, byteLength: 384 * width },
            { buffer: 0, byteOffset: 384 * width, byteStride: 28, byteLength: 81 * 28 }],
        accessors: [
            { bufferView: 0, type: "SCALAR", componentType: width === 4 ? 5125 : width === 2 ? 5123 : 5121, count: 384 },
            { bufferView: 1, type: "VEC3", componentType: 5126, count: 81 },
            { bufferView: 1, type: "VEC3", byteOffset: 12, componentType: 5126, count: 81 },
            { bufferView: 1, type: "VEC2", byteOffset: 24, componentType: 5123, normalized: true, count: 81 }
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 1, NORMAL: 2, TEXCOORD_0: 3 }, indices: 0 }] }]
    };
    Object.assign(json.accessors![0], { min: [0], max: [80] });
    return { bin, json };
}

function glb(model: GltfJson, bin: Buffer) {
    const text = Buffer.from(JSON.stringify(model));
    const padded = Buffer.alloc((text.length + 3) & ~3, 32);
    text.copy(padded);
    const header = Buffer.alloc(20), tail = Buffer.alloc(8);
    header.write("glTF"); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + padded.length + bin.length, 8);
    header.writeUInt32LE(padded.length, 12); header.write("JSON", 16);
    tail.writeUInt32LE(bin.length); tail.write("BIN", 4);
    return Buffer.concat([header, padded, tail, bin]);
}

test.each([1, 2, 4])("GLB simplification with %i-byte indices alone keeps the full boundary, winding, normals and UVs", async width => {
    const { bin, json } = grid(width);
    const source = glb(json, bin).toString("base64");
    const asset = new GameAssetCook(cook);
    const result = parseGlb(Buffer.from(await asset.asset("glb", source), "base64"));
    const { indices, ...attributes } = parseGltf(result.json, result.bin!).instances[0].primitive;
    const { indices: original, ...expected } = parseGltf(json, bin).instances[0].primitive;
    expect(original).toHaveLength(384);
    expect(indices).toHaveLength(192);
    expect(attributes).toEqual(expected);
    expect(result.json.accessors![0]).toEqual({ ...json.accessors![0], count: 192 });
    expect(result.json.bufferViews![1].byteOffset).toBe(indices.length * width);
    const used = new Set(indices);
    for (let i = 0; i <= 80; i++) {
        if (i % 9 === 0 || i % 9 === 8 || i < 9 || i >= 72) expect(used.has(i)).toBe(true);
    }
    let twiceArea = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.subarray(i, i + 3);
        const area = (b % 9 - a % 9) * (Math.floor(c / 9) - Math.floor(a / 9))
            - (c % 9 - a % 9) * (Math.floor(b / 9) - Math.floor(a / 9));
        expect(area).toBeGreaterThan(0);
        twiceArea += area;
    }
    expect(twiceArea).toBe(128);
    expect(asset.summary()).toMatch(/64 triangles/);
    expect(await new GameAssetCook({ ...cook, meshRatio: 100 }).asset("glb", source)).toBe(source);
});

test("data URI reduction can combine with platform index packing and no extra vertex attributes", async () => {
    const { bin, json } = grid();
    json.meshes![0].primitives[0].attributes = { POSITION: 1 };
    json.buffers![0].uri = prefix + bin.toString("base64");
    const source = Buffer.from(JSON.stringify(json)).toString("base64");
    for (const target of ["web", "linux", "windows"] as const) {
        const asset = new GameAssetCook({ ...cook, target, optimize: true, meshRatio: 75 });
        const packed = JSON.parse(Buffer.from(await asset.asset("gltf", source), "base64").toString());
        expect(packed.accessors[0]).toMatchObject({ count: 288, componentType: target === "windows" ? 5123 : 5121 });
        const bytes = Buffer.from(packed.buffers[0].uri.slice(prefix.length), "base64");
        expect(bytes.length).toBe(packed.buffers[0].byteLength);
        expect(parseGltf(packed, bytes).instances[0].primitive.indices).toHaveLength(288);
    }
});

test("streamed glTF sidecars reduce identically in warm and cold builds and leave the project untouched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fogworks-mesh-"));
    try {
        const { bin, json } = grid();
        json.buffers![0].uri = "triangle.bin";
        const project = join(dir, "level.vde");
        const content = readFileSync(join(__dirname, "../../reference-projects/animated-3d.vde"), "utf8");
        writeFileSync(project, content);
        writeFileSync(join(dir, "triangle.bin"), bin);
        writeFileSync(join(dir, "triangle.gltf"), JSON.stringify(json));
        const build = (meshRatio: 25 | 50, cache?: GameBuildCache) =>
            collectGamePackage(project, content, { cook: { ...cook, meshRatio }, cache });
        const cold = await build(25, new GameBuildCache(dir)), warm = new GameBuildCache(dir);
        expect(await build(25, warm)).toBe(cold);
        expect(warm.stats.misses).toBe(0);
        expect(await build(25)).toBe(cold);
        expect(await build(50, new GameBuildCache(dir))).not.toBe(cold);
        expect(readFileSync(join(dir, "triangle.bin"))).toEqual(bin);
        expect(readFileSync(join(dir, "triangle.gltf"), "utf8")).toBe(JSON.stringify(json));
        const { serialized, chunks } = externalizePackageStreams(cold);
        const reader = createPackageReader(serialized, { async read(id) {
            return new Uint8Array(chunks.find(chunk => chunk.id === id)!.bytes);
        } });
        const runtime = new RuntimeProject();
        expect(await runtime.open(reader, reader.entryKey)).toBe(true);
        expect(runtime.meshes.get("triangle-mesh")!.instances[0].primitive.indices).toHaveLength(96);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

const exclusions: Record<string, (json: GltfJson, bin: Buffer) => void> = {
    "unknown extensions": j => { j.extensionsUsed = ["CUSTOM_geometry"]; },
    "skin": j => { j.nodes![0].skin = 0; },
    "morph": j => { j.meshes![0].primitives[0].targets = [{ POSITION: 1 }]; },
    "non-triangles": j => { j.meshes![0].primitives[0].mode = 1; },
    "index accessor aliases": j => { j.meshes![0].primitives.push(j.meshes![0].primitives[0]); },
    "non-numeric aliases": j => { j.meshes![0].primitives.push({ attributes: { POSITION: 1 }, indices: "0" as unknown as number }); },
    "shared view": j => { j.accessors!.push({ ...j.accessors![0] }); },
    "animation sampler aliases": j => { j.animations = [{ samplers: [{ input: 0, output: 2 }], channels: [] }]; },
    "invalid index": (_, bytes) => { bytes.writeUInt32LE(81, 0); },
    "oversized vertices": j => { j.accessors![1].count = 1_000_000_000; },
    "out of bounds UVs": j => { j.accessors![3].byteOffset = 32; },
    "nonfinite positions": (_, bytes) => { bytes.writeFloatLE(NaN, 384 * 4); },
    "overlapping views": j => { j.bufferViews![1].byteOffset = 12; }
};
test.each(Object.keys(exclusions))("skip %s without changing the source", async name => {
    const { bin, json } = grid();
    exclusions[name](json, bin);
    const source = glb(json, bin).toString("base64");
    expect(await new GameAssetCook(cook).asset("glb", source)).toBe(source);
});

test("an oversized BC3 payload falls back to PNG without losing mesh changes or double-counting the retry", async () => {
    const { bin, json } = grid();
    // Synthetic solid black 64×64 RGB PNG. Its mipmaps would grow the model by over 5 KiB.
    const image = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAIklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAA8G4wQAABiwCo9wAAAABJRU5ErkJggg==";
    json.images = [{ uri: "data:image/png;base64," + image }];
    const full = Buffer.alloc(GAME_PACKAGE_LIMITS.fileBytes - 4096);
    bin.copy(full);
    json.buffers![0].byteLength = full.length;
    const original = glb(json, full);
    const stats = { pixels: 0, skipped: 0, indices: 0, resized: 0 };
    await prepareMeshCook();
    const out = cookModel(original, "glb", { ...cook, textureCompression: "bc3" }, stats);
    const result = parseGlb(out).json;
    expect(result.images).toEqual(json.images);
    expect(result.accessors![0].count).toBe(192);
    expect(out.length).toBeLessThan(original.length);
    expect(stats).toMatchObject({ trianglesRemoved: 64, compressionSkipped: 1, pixels: 4096 });
    expect(stats).not.toHaveProperty("compressed");
});
