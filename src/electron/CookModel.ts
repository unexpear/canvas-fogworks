/**
 * @module CookModel
 * @description Cook embedded model textures and tightly packed mesh indices without changing animation, vertex or material indices.
 */
import type { CookOptions } from "../core/export/ExportPresets";
import { parseGlb, type GltfJson } from "../core/import/Gltf";
import { cookPng, type CookStats } from "./CookTextures";

const PNG_PREFIX = "data:image/png;base64,";
const padded = (n: number) => Math.ceil(n / 4) * 4;

/** The package can share an image between slots. If a numeric map uses it,
 * preserve each channel independently, including any otherwise unused alpha. */
export function linearTextureIds(json: GltfJson) {
    const ids = new Set<number>();
    if (!Array.isArray(json.materials)) return ids;
    for (const material of json.materials) {
        const occlusion = (material as { occlusionTexture?: { index?: number } })?.occlusionTexture;
        for (const map of [material?.normalTexture, material?.pbrMetallicRoughness?.metallicRoughnessTexture, occlusion]) {
            const source = map?.index === undefined ? undefined : json.textures?.[map.index]?.source;
            if (source !== undefined) ids.add(source);
        }
    }
    return ids;
}

function decode(text: string) {
    const bytes = Buffer.from(text, "base64");
    if (!bytes.length || bytes.toString("base64") !== text) throw new Error("Invalid embedded model data.");
    return bytes;
}

/** Never reinterpret a buffer view shared with another accessor, material or
 * extension. Preserve UINT_MAX sentinel values by reserving them at each width. */
function packIndices(json: GltfJson, options: CookOptions, bin: Buffer, changes: Map<number, Buffer>, stats: CookStats) {
    const selected = new Set<number>();
    for (const mesh of json.meshes ?? []) for (const primitive of mesh.primitives) {
        if (primitive.indices !== undefined) selected.add(primitive.indices);
    }
    const users = new Map<number, number>();
    for (const { bufferView } of [...(json.accessors ?? []), ...(json.images ?? [])]) {
        if (bufferView !== undefined) users.set(bufferView, (users.get(bufferView) ?? 0) + 1);
    }
    for (const id of selected) {
        const accessor = json.accessors?.[id], slot = accessor?.bufferView;
        if (!accessor || slot === undefined || users.get(slot) !== 1 || accessor.normalized || accessor.type !== "SCALAR"
            || accessor.byteOffset || !Number.isSafeInteger(accessor.count) || accessor.count <= 0) continue;
        const view = json.bufferViews?.[slot];
        const stride = accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : 0;
        if (!view || !stride || view.byteStride || view.byteLength !== stride * accessor.count) continue;
        const start = view.byteOffset ?? 0;
        let max = 0;
        for (let at = start; at < start + view.byteLength; at += stride) max = Math.max(max, bin.readUIntLE(at, stride));
        const width = max < 255 && options.target !== "windows" ? 1 : max < 65535 ? 2 : 4;
        if (stride <= width) continue;
        const packed = Buffer.alloc(width * accessor.count);
        for (let i = 0; i < accessor.count; i++) packed.writeUIntLE(bin.readUIntLE(start + i * stride, stride), i * width, width);
        accessor.componentType = width === 1 ? 5121 : 5123;
        changes.set(slot, packed);
        stats.indices++;
    }
}

/** Rebuild only disjoint views in buffers with known, exclusive ownership. */
function repack(json: GltfJson, bin: Buffer, options: CookOptions, stats: CookStats, pending: Map<number, boolean>) {
    const views = json.bufferViews ?? [];
    const unknown = (e: string) => e !== "KHR_materials_unlit" && e !== "KHR_texture_transform";
    if (!views.length || views.length > 65536 || json.extensionsUsed?.some(unknown) || json.extensionsRequired?.some(unknown)
        || json.accessors?.some(a => a.sparse)) return;
    const ordered = views.map((view, id) => ({ view, id, at: view.byteOffset ?? 0 })).sort((a, b) => a.at - b.at);
    let previous = 0;
    for (const { view, at } of ordered) {
        if (view.buffer !== 0 || !Number.isSafeInteger(at) || !Number.isSafeInteger(view.byteLength)
            || view.byteLength <= 0 || at < previous || at + view.byteLength > bin.length) return;
        previous = at + view.byteLength;
    }
    const changes = new Map<number, Buffer>();
    const attributes = new Set(json.accessors?.map(a => a.bufferView));
    for (const [bufferView, linearMap] of pending) {
        const view = views[bufferView];
        if (!view || attributes.has(bufferView) || view.byteStride) continue;
        pending.delete(bufferView);
        const at = view.byteOffset ?? 0;
        const bytes = bin.subarray(at, at + view.byteLength);
        const image = cookPng(bytes, options, stats, false, linearMap);
        if (image !== bytes) changes.set(bufferView, image);
    }
    if (options.optimize) packIndices(json, options, bin, changes, stats);
    if (!changes.size) return;
    // Preserve every gap, including trailing bytes. Change lengths by multiples
    // of four so following views retain their alignment even for byte indices.
    const parts: Buffer[] = [];
    let shift = 0, cursor = 0;
    for (const { view, id, at } of ordered) {
        if (shift) view.byteOffset = at + shift;
        const cooked = changes.get(id);
        if (!cooked) continue;
        const padding = (view.byteLength - cooked.length) & 3;
        parts.push(bin.subarray(cursor, at), cooked, Buffer.alloc(padding));
        cursor = at + view.byteLength;
        shift += cooked.length + padding - view.byteLength;
        view.byteLength = cooked.length;
    }
    if (bin.length + shift > 16 * 1024 * 1024) throw new Error("Cooked model exceeds the package file limit.");
    parts.push(bin.subarray(cursor));
    return Buffer.concat(parts);
}

export function cookModel(input: Buffer, kind: "glb" | "gltf", options: CookOptions,
                          stats: CookStats & { binary?: string }, external?: string): Buffer {
    const glb = kind === "glb" ? parseGlb(input) : undefined;
    const json: GltfJson = glb?.json ?? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input));
    if (!json || typeof json !== "object" || Array.isArray(json)
        || json.images && (!Array.isArray(json.images) || json.images.length > 4096)) throw new Error("Invalid model image table.");
    const initial = stats.resized;
    const linear = linearTextureIds(json);
    const pending = new Map<number, boolean>();
    for (const [i, image] of (json.images ?? []).entries()) {
        if (image.bufferView !== undefined) {
            if (image.mimeType !== "image/png") stats.skipped++;
            else pending.set(image.bufferView, linear.has(i) || !!pending.get(image.bufferView));
        }
        if (!image.uri?.startsWith("data:")) continue;
        if (!image.uri.startsWith(PNG_PREFIX)) { stats.skipped++; continue; }
        const source = decode(image.uri.slice(PNG_PREFIX.length));
        const cooked = cookPng(source, options, stats, false, linear.has(i));
        if (cooked !== source) image.uri = PNG_PREFIX + cooked.toString("base64");
    }

    const buffer = json.buffers?.[0];
    let tail = glb ? input.subarray(20 + input.readUInt32LE(12)) : undefined;
    let packed: Buffer | undefined;
    const embedded = buffer?.uri?.match(/^data:application\/(octet-stream|gltf-buffer);base64,/);
    if (buffer && json.buffers!.length === 1) {
        if (glb?.bin && tail && !buffer.uri && tail.length === glb.bin.length + 8 && buffer.byteLength &&
            padded(buffer.byteLength) === glb.bin.length) {
            packed = repack(json, tail.subarray(8, 8 + buffer.byteLength), options, stats, pending);
            if (packed) {
                tail = Buffer.alloc(8 + padded(packed.length));
                tail.writeUInt32LE(tail.length - 8);
                tail.writeUInt32LE(0x004e4942, 4);
                packed.copy(tail, 8);
            }
        } else if (!glb && embedded && buffer.uri) {
            const binary = decode(buffer.uri.slice(embedded[0].length));
            if (binary.length === buffer.byteLength) packed = repack(json, binary, options, stats, pending);
            if (packed) buffer.uri = embedded[0] + packed.toString("base64");
        } else if (!glb && external && buffer.uri && !buffer.uri.startsWith("data:")) {
            const binary = decode(external);
            if (binary.length === buffer.byteLength) packed = repack(json, binary, options, stats, pending);
            if (packed) stats.binary = packed.toString("base64");
        }
        if (packed) buffer.byteLength = packed.length;
    }
    stats.skipped += pending.size;
    if (!options.optimize && initial === stats.resized) return input;
    const text = Buffer.from(JSON.stringify(json));
    if (!tail) return text;
    const header = Buffer.alloc(20 + padded(text.length), 32);
    input.copy(header, 0, 0, 20);
    header.writeUInt32LE(header.length + tail.length, 8);
    header.writeUInt32LE(header.length - 20, 12);
    text.copy(header, 20);
    return Buffer.concat([header, tail]);
}
