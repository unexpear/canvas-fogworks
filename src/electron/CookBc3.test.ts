/**
 * @module CookBc3.test
 * @description Native block layout, fallback pixels, eligibility, package streams, embedded images and build cache.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { CookOptions } from "../core/export/ExportPresets";
import { bc3Layout, readBc3 } from "../renderer/Bc3Texture";
import { GameAssetCook } from "./GameAssetCook";
import { createPackageReader, GAME_PACKAGE_LIMITS } from "../runtime/GamePackage";
import { RuntimeProject } from "../runtime/RuntimeProject";
import { collectGamePackage, externalizePackageStreams, GameBuildCache } from "./GamePackageExport";
import { cookPng, type CookStats } from "./CookTextures";

const cook: CookOptions = { target: "windows", maxTextureSize: 0, optimize: false, textureCompression: "bc3" };
const uri = (bytes: Buffer) => "data:image/png;base64," + bytes.toString("base64");
const report = (): CookStats => ({ pixels: 0, resized: 0, indices: 0, skipped: 0 });
function chunk(name: string, data: Buffer) {
    const result = Buffer.concat([Buffer.alloc(4), Buffer.from(name), data, Buffer.alloc(4)]);
    result.writeUInt32BE(data.length);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
}
function png(width = 8, height = 4) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 6;
    const stride = 1 + width * 4, rows = Buffer.alloc(stride * height);
    // First block alternates opaque red and invisible blue, second is opaque green.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        rows.writeUInt32BE(x >= width / 2 ? 0x00ff00ff : x % 2 ? 0x0000ff00 : 0xff0000ff, stride * y + 1 + 4 * x);
    }
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("DXT5 blocks carry alpha selectors, RGB565 and a full alpha-aware mip chain alongside the original PNG", () => {
    const bytes = png(), stats = report();
    const cooked = cookPng(bytes, cook, stats);
    expect(stats.compressed).toBe(1);
    expect(cooked.toString("ascii", 37, 45)).toBe("cfBCDXT5");
    expect(Buffer.concat([cooked.subarray(0, 33), cooked.subarray(45 + cooked.readUInt32BE(33))])).toEqual(bytes);
    expect(cookPng(cooked, cook, report())).toEqual(cooked);
    const { levels } = readBc3(uri(cooked), 8192)!;
    expect(levels.map(l => [l.width, l.height, l.blocks.length])).toEqual([[8,4,32], [4,2,16], [2,1,16], [1,1,16]]);
    const top = Buffer.from(levels[0].blocks);
    expect(top[0]).toBe(255);
    expect(top[1]).toBe(0);
    const alpha = top.readUIntLE(2, 6);
    for (let i = 0; i < 16; i++) expect(Math.floor(alpha / 8 ** i) % 8).toBe(i % 2);
    expect(top.readUInt16LE(8)).toBe(0xf800);
    expect(top.readUInt16LE(24)).toBe(0x07e0);
    expect(levels[1].blocks[1]).toBe(128);
    expect(levels[3].blocks[0]).toBe(192);
    // Last texel still has no blue component from the transparent columns.
    expect(levels[3].blocks[8] & 31).toBe(0);
});

test("BC3 respects resize first, eligibility, texture limits and separate numeric and 2D workflows", () => {
    const bytes = png(1024, 8), stats = report();
    const resized = cookPng(bytes, { ...cook, maxTextureSize: 512 }, stats);
    expect(readBc3(uri(resized), 512)).toMatchObject({ width: 512, height: 4 });
    expect(stats).toMatchObject({ resized: 1, compressed: 1 });
    const nonPowerOfTwo = png(12, 4);
    expect(cookPng(nonPowerOfTwo, cook, stats)).toBe(nonPowerOfTwo);
    expect(stats.compressionSkipped).toBe(1);
    expect(bc3Layout(4096, 4096)).toBeNull();
    expect(bc3Layout(2, 512)).toBeNull();
    expect(cookPng(bytes, cook, stats, true)).toBe(bytes);
    expect(cookPng(bytes, cook, stats, false, true)).toBe(bytes);
    expect(cookPng(bytes, { ...cook, textureCompression: "none" }, stats)).toBe(bytes);
});

test("corrupt chunks, truncated mip data and devices below the required dimensions use the ordinary image path", () => {
    const bytes = cookPng(png(), cook, report());
    expect(readBc3(uri(bytes), 4)).toBeNull();
    expect(readBc3(uri(bytes.subarray(0, 90)), 4096)).toBeNull();
    for (const i of [19, 31, 36, 37, 44, 45, 66]) {
        const corrupt = Buffer.from(bytes);
        corrupt[i] ^= 1;
        expect(readBc3(uri(corrupt), 4096)).toBeNull();
    }
});

test("cached streamed textures and inline emissive maps hydrate without sources while shared data maps stay lossless", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fogworks-bc3-"));
    try {
        const root = resolve(__dirname, "../../reference-projects");
        const content = readFileSync(join(root, "animated-3d.vde"), "utf8");
        const model = JSON.parse(readFileSync(join(root, "triangle.gltf"), "utf8"));
        const project = join(dir, "game.vde"), image = png();
        writeFileSync(project, content);
        copyFileSync(join(root, "triangle.bin"), join(dir, "triangle.bin"));
        writeFileSync(join(dir, "surface.png"), image);
        writeFileSync(join(dir, "numeric.png"), image);
        model.images = [{ uri: "surface.png" }, { uri: uri(image) }, { uri: "numeric.png" }];
        model.textures = model.images.map((_: unknown, source: number) => ({ source }));
        model.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
            emissiveTexture: { index: 1 }, normalTexture: { index: 2 } }];
        model.meshes[0].primitives[0].material = 0;
        writeFileSync(join(dir, "triangle.gltf"), JSON.stringify(model));
        const build = (options: CookOptions, cache = new GameBuildCache(dir)) =>
            collectGamePackage(project, content, { cook: options, cache });
        const plain = await build({ ...cook, textureCompression: "none" });
        const cold = await build(cook);
        expect(cold).not.toEqual(plain);
        const cache = new GameBuildCache(dir);
        expect(await build(cook, cache)).toEqual(cold);
        expect(cache.stats.misses).toBe(0);
        const { serialized, chunks } = externalizePackageStreams(cold);
        expect(readFileSync(join(dir, "surface.png"))).toEqual(image);
        rmSync(dir, { recursive: true, force: true });
        const reader = createPackageReader(serialized, { async read(id) {
            return new Uint8Array(chunks.find(c => c.id === id)!.bytes);
        } });
        const runtime = new RuntimeProject();
        expect(await runtime.open(reader, reader.entryKey)).toBe(true);
        const material = runtime.meshes.get("triangle-mesh")!.materials![0];
        expect(readBc3(material.baseColorTexture!, 1024)?.width).toBe(8);
        expect(material.emissiveTexture).toEqual(material.baseColorTexture);
        expect(material.normalTexture).toEqual(uri(image));
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("extra mip levels yield to the total asset and JSON budgets, including fonts", async () => {
    const bytes = png();
    const image = { id: "image", kind: "image" as const, bytes: bytes.length, data: bytes.toString("base64") };
    for (const jsonRoom of [0, Infinity]) {
        const cooker = new GameAssetCook(cook);
        const file = { ...image };
        const font = { id: "font", kind: "font" as const, bytes: GAME_PACKAGE_LIMITS.assetBytes - bytes.length, data: "" };
        await cooker.resources(jsonRoom ? [file, font] : [file], jsonRoom);
        expect(file).toEqual(image);
        expect(cooker.summary()).toContain("0 BC3 textures");
        expect(cooker.summary()).toContain("1 kept as PNG");
    }
});
