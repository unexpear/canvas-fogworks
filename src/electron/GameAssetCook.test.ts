/**
 * @module GameAssetCook.test
 * @description Real 2D and spatial packages, texture filtering, platform choices, cache invalidation and runtime decoding.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { gameReference } from "../core/examples/ReferenceProjects";
import { serializeDocument } from "../core/document/Serializer";
import { type CookOptions } from "../core/export/ExportPresets";
import { gameHtml } from "../core/export/GameExport";
import { parseGlb } from "../core/import/Gltf";
import { createPackageReader } from "../runtime/GamePackage";
import { RuntimeProject } from "../runtime/RuntimeProject";
import { GameAssetCook } from "./GameAssetCook";
import { collectGameLevels } from "./GameHtmlExport";
import { collectGamePackage, externalizePackageStreams, GameBuildCache } from "./GamePackageExport";

const web: CookOptions = { target: "web", maxTextureSize: 512, optimize: true };
const pngURI = "data:image/png;base64,";
const original = resolve(__dirname, "../../reference-projects");
let dir: string, project: string, scene: any, model: any;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fogworks-cook-"));
    project = join(dir, "game.vde");
    scene = JSON.parse(readFileSync(join(original, "animated-3d.vde"), "utf8"));
    model = JSON.parse(readFileSync(join(original, "triangle.gltf"), "utf8"));
    for (const name of ["triangle.gltf", "triangle.bin"]) copyFileSync(join(original, name), join(dir, name));
    writeFileSync(project, JSON.stringify(scene));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function chunk(type: string, data: Buffer) {
    const result = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
    result.writeUInt32BE(data.length);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
}

function png(red = 220, width = 1024, height = 6) {
    // Alternating opaque red and invisible blue. Sub filtering on the first row,
    // Up on all following rows, split across two uncompressed IDAT chunks.
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 6;
    const rows = Buffer.alloc((1024 * 4 + 1) * 6);
    rows[0] = 1;
    for (let i = 0; i < 1024; i++) {
        rows[4 * i + 1] = i % 2 ? -red : red;
        rows[4 * i + 3] = !i ? 0 : i % 2 ? 255 : -255;
        rows[4 * i + 4] = i % 2 ? -255 : 255;
    }
    for (let i = 1; i < 6; i++) rows[(1024 * 4 + 1) * i] = 2;
    const data = deflateSync(rows, { level: 0 });
    const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
        chunk("IDAT", data.subarray(0, 52)), chunk("IDAT", data.subarray(52)), chunk("IEND", Buffer.alloc(0))]);
    return { bytes, rows };
}

function fromUri(uri: string) {
    const data = Buffer.from(uri.slice(pngURI.length), "base64");
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20),
        rows: inflateSync(data.subarray(41, 41 + data.readUInt32BE(33))), data };
}

test("web, Windows and Linux compress the same 2D pixels differently without changing sprite dimensions", async () => {
    const image = png(), doc = gameReference();
    const src = pngURI + image.bytes.toString("base64");
    Object.assign(doc.nodes.get("player")!, { type: "core.image", src });
    doc.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    const content = serializeDocument(doc);
    const next = gameReference();
    Object.assign(next.nodes.get("goal")!, { type: "core.image", src: "sheet.png" });
    writeFileSync(join(dir, "sheet.png"), image.bytes);
    writeFileSync(join(dir, "next.vde"), serializeDocument(next));
    const outputs = new Set<string>();
    for (const target of ["web", "windows", "linux"] as const) {
        const onCook = jest.fn();
        const game = await collectGameLevels(project, content, undefined, { ...web, target }, onCook);
        const cooked = JSON.parse(game.levels.level0.content).document.nodes.player.src;
        outputs.add(cooked);
        const pixel = fromUri(cooked);
        expect(pixel.width).toBe(1024);
        expect(pixel.height).toBe(6);
        expect(pixel.rows).toEqual(image.rows);
        expect(cooked.length).toBeLessThan(src.length);
        expect(JSON.parse(game.levels.level1.content).document.nodes.goal.src).toBe(cooked);
        expect(gameHtml(game, "AQ==")).toContain(cooked);
        expect(onCook.mock.calls[0][0]).toMatch(/1 changed.*0 resized/);
    }
    expect(outputs.size).toBe(3);
    expect(readFileSync(join(dir, "sheet.png"))).toEqual(image.bytes);
    expect((await collectGameLevels(project, content, undefined, { ...web, optimize: false })).levels.level0.content).toBe(content);
});

function texture(uri: string) {
    model.images = [{ uri }];
    model.textures = [{ source: 0 }];
    model.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }];
    model.meshes[0].primitives[0].material = 0;
}

test("a junction resolves model sidecars against the real model directory while retaining authored package paths", async () => {
    const shared = join(dir, "shared");
    mkdirSync(join(shared, "meshes"), { recursive: true });
    symlinkSync(join(shared, "meshes"), join(dir, "models"), process.platform === "win32" ? "junction" : "dir");
    scene.document.assets3d[0].source = "models/hero.gltf";
    model.buffers[0].uri = "../hero%20mesh.bin";
    writeFileSync(join(shared, "meshes", "hero.gltf"), JSON.stringify(model));
    copyFileSync(join(dir, "triangle.bin"), join(shared, "hero mesh.bin"));
    writeFileSync(join(dir, "hero mesh.bin"), "wrong sibling");
    for (const cook of [undefined, web]) {
        const pkg = JSON.parse(await collectGamePackage(project, JSON.stringify(scene), { cook }));
        expect(pkg.levels[0].resources[1].path).toEqual("hero mesh.bin");
        expect(pkg.files[1].data).toEqual(readFileSync(join(dir, "triangle.bin")).toString("base64"));
    }
});

test("streamed model PNG and HDR textures resize together and the player loads them without any source files", async () => {
    texture("surface.png");
    writeFileSync(join(dir, "triangle.gltf"), JSON.stringify(model));
    writeFileSync(join(dir, "surface.png"), png().bytes);
    const sky = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 1024\n"),
        Buffer.alloc(2 * 1024 * 4, Buffer.from([128, 0, 64, 130]))]);
    writeFileSync(join(dir, "sky.hdr"), sky);
    scene.document.assets3d.push({ id: "sky", kind: "texture", source: "sky.hdr" });
    scene.document.nodes.triangle.spatial3d.environment = { textureAssetId: "sky", intensity: 1, rotationDegrees: 0 };
    const content = JSON.stringify(scene), report = jest.fn();
    const cached = () => new GameBuildCache(join(dir, "cache"));
    const build = (cook: CookOptions, cache?: GameBuildCache) => collectGamePackage(project, content, { cook, cache, onCook: report });
    const cold = await build(web, cached()), warm = cached();
    expect(await build(web, warm)).toBe(cold);
    expect(await build(web)).toBe(cold);
    expect(warm.stats.misses).toBe(0);
    expect(report.mock.calls[0][0]).toMatch(/2 resized/);
    const other = cached();
    expect(await build({ ...web, maxTextureSize: 0 }, other)).not.toBe(cold);
    expect(other.stats.misses).toBeGreaterThan(0);
    writeFileSync(join(dir, "surface.png"), png(180).bytes);
    const changed = cached();
    expect(await build(web, changed)).not.toBe(cold);
    expect(changed.stats.misses).toBe(1);
    rmSync(join(dir, "surface.png"));
    await expect(build(web, cached())).rejects.toThrow();
    const { serialized, chunks } = externalizePackageStreams(cold);
    rmSync(dir, { recursive: true, force: true });
    const host = createPackageReader(serialized, { async read(id: string) {
        return new Uint8Array(chunks.find(chunk => chunk.id === id)!.bytes);
    } });
    const runtime = new RuntimeProject();
    expect(await runtime.open(host, host.entryKey)).toBe(true);
    const mesh = runtime.meshes.get("triangle-mesh")!;
    const image = fromUri(mesh.materials![0].baseColorTexture!);
    expect([image.width, image.height]).toEqual([512, 3]);
    for (let row = 0; row < 3; row++) {
        const offset = row * (512 * 4 + 1);
        expect([...image.rows.subarray(offset, offset + 5)]).toEqual([0, 220, 0, 0, 128]);
    }
    const cookedSky = runtime.environments.get("sky")!;
    expect([cookedSky.width, cookedSky.height]).toEqual([512, 1]);
    expect(Array.from(cookedSky.rgb.subarray(0, 3))).toEqual([2, 0, 1]);
});

function glb(json: unknown, binary: Buffer) {
    const bytes = Buffer.from(JSON.stringify(json));
    const data = Buffer.alloc((bytes.length + 3) & ~3, 32);
    bytes.copy(data);
    const header = Buffer.alloc(20), tail = Buffer.alloc(8);
    header.write("glTF"); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + data.length + binary.length, 8);
    header.writeUInt32LE(data.length, 12); header.write("JSON", 16);
    tail.writeUInt32LE(binary.length); tail.write("BIN", 4);
    return Buffer.concat([header, data, tail, binary]);
}

test.each(["glb", "gltf", "external"])("%s textures and indices repack without moving the skin or animations", async kind => {
    const image = png().bytes;
    const padded = Buffer.alloc((image.length + 3) & ~3);
    image.copy(padded);
    texture("");
    const bufferView = model.bufferViews.length;
    model.images = [{ bufferView, mimeType: "image/png" }, { uri: pngURI + image.toString("base64") }];
    const indices = Buffer.alloc(12); indices.writeUInt32LE(1, 4); indices.writeUInt32LE(2, 8);
    const attributes = readFileSync(join(dir, "triangle.bin"));
    const bin = Buffer.concat([padded, indices, attributes]);
    for (const view of model.bufferViews) view.byteOffset += padded.length + indices.length;
    model.bufferViews.push({ buffer: 0, byteLength: image.length },
        { buffer: 0, byteOffset: padded.length, byteLength: indices.length });
    model.meshes[0].primitives[0].indices = model.accessors.length;
    model.accessors.push({ bufferView: bufferView + 1, componentType: 5125, count: 3, type: "SCALAR" });
    model.buffers = [{ byteLength: bin.length }];
    if (kind === "gltf") model.buffers[0].uri = "data:application/octet-stream;base64," + bin.toString("base64");
    if (kind === "external") {
        model.buffers[0].uri = "model.bin";
        writeFileSync(join(dir, "model.bin"), bin);
    }
    const source = kind === "glb" ? glb(model, bin) : Buffer.from(JSON.stringify(model));
    const filename = kind === "glb" ? "packed.glb" : "packed.gltf";
    writeFileSync(join(dir, filename), source);
    scene.document.assets3d[0].source = filename;
    for (const target of ["web", "windows"] as const) {
        const onCook = jest.fn();
        const pkg = await collectGamePackage(project, JSON.stringify(scene), { cook: { ...web, target }, onCook });
        expect(onCook.mock.calls[0][0]).toMatch(/2 resized.*1 index/);
        const bytes = Buffer.from(JSON.parse(pkg).files[0].data, "base64");
        const cooked = kind === "glb" ? parseGlb(bytes).json : JSON.parse(bytes.toString());
        expect(cooked.accessors[model.accessors.length - 1].componentType).toBe(target === "web" ? 5121 : 5123);
        expect(cooked.bufferViews[0].byteOffset % 4).toBe(0);
        expect(fromUri(cooked.images[1].uri).width).toBe(512);
        const runtime = new RuntimeProject(), reader = createPackageReader(pkg);
        expect(await runtime.open(reader, reader.entryKey)).toBe(true);
        const mesh = runtime.meshes.get("triangle-mesh")!;
        expect(mesh.motion!.clips.map(clip => clip.name)).toEqual(["Right", "Up"]);
        expect([...mesh.instances[0].primitive.indices]).toEqual([0, 1, 2]);
        expect(fromUri(mesh.materials![0].baseColorTexture!).width).toBe(512);
        expect(readFileSync(join(dir, filename))).toEqual(source);
    }
    if (kind === "external") {
        expect(readFileSync(join(dir, "model.bin")).equals(bin)).toBe(true);
        const cached = () => new GameBuildCache(join(dir, "cached"));
        const build = () => collectGamePackage(project, JSON.stringify(scene), { cook: web, cache: cached() });
        const first = await build();
        expect(await build()).toBe(first);
        // A binary-only change must invalidate the model and its offsets together.
        bin.writeUInt32LE(2, padded.length);
        writeFileSync(join(dir, "model.bin"), bin);
        expect(await build()).not.toBe(first);
        // Another model in a different level can use a conflicting view layout.
        const other = JSON.parse(JSON.stringify(scene));
        scene.document.nodes.triangle.entity = { goal: true, transitionTo: "next.vde" };
        other.document.assets3d[0].source = "other.gltf";
        writeFileSync(join(dir, "next.vde"), JSON.stringify(other));
        writeFileSync(join(dir, "other.gltf"), source);
        const shared = JSON.parse(await build());
        expect(shared.files[1].data).toBe(bin.toString("base64"));
        expect(JSON.parse(Buffer.from(shared.files[0].data, "base64").toString()).accessors[7].componentType).toBe(5125);
    }
});

test("malformed or oversized PNGs fail bounded, and unrelated image formats remain byte-identical", async () => {
    const cook = new GameAssetCook(web);
    await expect(cook.asset("image", png(222, 65535, 65535).bytes.toString("base64"))).rejects.toThrow(/megapixels/);
    const broken = png().bytes;
    broken[45] ^= 1;
    await expect(cook.asset("image", broken.toString("base64"))).rejects.toThrow(/checksum/);
    await expect(cook.asset("image", png(222, 1, 1).bytes.toString("base64"))).rejects.toThrow();
    const gif = Buffer.from("GIF89a").toString("base64");
    expect(await cook.asset("image", gif)).toBe(gif);
    expect(cook.summary()).toMatch(/1 unsupported/);
    expect(() => new GameAssetCook({ ...web, maxTextureSize: 10 as 512 })).toThrow(/texture limit/);
});

test("linear data maps never reuse a colour conversion, even if another level uses the same image for colour", async () => {
    const cache = new GameBuildCache(join(dir, "cache"));
    texture("surface.png");
    writeFileSync(join(dir, "surface.png"), png().bytes);
    writeFileSync(join(dir, "triangle.gltf"), JSON.stringify(model));
    const firstPixel = async () => {
        const manifest = JSON.parse(await collectGamePackage(project, JSON.stringify(scene), { cook: web, cache }));
        const source = manifest.files.find((f: { kind: string }) => f.kind === "image").data;
        return [...fromUri(pngURI + source).rows.subarray(1, 5)];
    };
    expect(await firstPixel()).toEqual([220, 0, 0, 128]);
    const next = JSON.parse(JSON.stringify(scene));
    next.document.assets3d[0].source = "numeric.gltf";
    model.materials = [{ normalTexture: { index: 0 } }];
    writeFileSync(join(dir, "numeric.gltf"), JSON.stringify(model));
    writeFileSync(join(dir, "next.vde"), JSON.stringify(next));
    scene.document.nodes.triangle.entity = { goal: true, transitionTo: "next.vde" };
    expect(await firstPixel()).toEqual([110, 0, 128, 128]);
    // The same numeric rule applies when the bytes are in a data URI.
    model.images = [{ uri: pngURI + png().bytes.toString("base64") }];
    const packed = await new GameAssetCook(web, cache).asset("gltf", Buffer.from(JSON.stringify(model)).toString("base64"));
    const uri = JSON.parse(Buffer.from(packed, "base64").toString()).images[0].uri;
    expect([...fromUri(uri).rows.subarray(1, 5)]).toEqual([110, 0, 128, 128]);
});

test("8-bit indexed textures use palette colours in linear light and preserve keyed alpha", async () => {
    const signature = Buffer.from("89504e470d0a1a0a", "hex");
    const header = Buffer.alloc(13); header.writeUInt32BE(1024); header.writeUInt32BE(1, 4);
    header[8] = 8; header[9] = 3;
    const palette = chunk("PLTE", Buffer.from([0, 0, 0, 255, 255, 255]));
    const pixels = Buffer.concat([Buffer.of(0), Buffer.alloc(1024, Buffer.of(0, 1))]);
    const asset = async (alpha: number) => {
        const png = Buffer.concat([signature, chunk("IHDR", header), palette, chunk("tRNS", Buffer.of(alpha, 255)),
            chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
        const encoded = await new GameAssetCook(web).asset("image", png.toString("base64"));
        return [...fromUri(pngURI + encoded).rows.subarray(1, 5)];
    };
    expect(await asset(255)).toEqual([188, 188, 188, 255]);
    expect(await asset(0)).toEqual([255, 255, 255, 128]);
});
