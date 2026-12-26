/**
 * @module CookModel
 * @description Cook embedded model textures and tightly packed mesh indices without changing animation, vertex or material indices.
 */
import type { CookOptions } from "../core/export/ExportPresets";
import { parseGlb, type GltfJson } from "../core/import/Gltf";
import { GAME_PACKAGE_LIMITS } from "../runtime/GamePackage";
import { packIndices } from "./CookMesh";
import { cookPng, type CookStats } from "./CookTextures";

class OversizedModel extends Error {}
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

/** Rebuild only disjoint views in buffers with known, exclusive ownership. */
function repack(json: GltfJson, bin: Buffer, options: CookOptions, stats: CookStats, pending: Map<number, boolean>) {
    const views = json.bufferViews ?? [];
    const unknown = (e: string) => e !== "KHR_materials_unlit" && e !== "KHR_texture_transform";
    if (!views.length || views.length > 65536 || json.extensionsUsed?.some(unknown) || json.extensionsRequired?.some(unknown)
        || json.accessors?.some(a => a.sparse || a.bufferView === undefined || !Number.isSafeInteger(a.bufferView) || !views[a.bufferView])
        || json.images?.some(i => i.bufferView !== undefined && (!Number.isSafeInteger(i.bufferView) || !views[i.bufferView]))) return;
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
    const appended = packIndices(json, options, bin, changes, stats);
    if (!changes.size && !appended.length) return;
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
    parts.push(bin.subarray(cursor));
    let length = bin.length + shift;
    for (const [i, level] of appended.entries()) {
        const at = padded(length);
        views[ordered.length + i].byteOffset = at;
        parts.push(Buffer.alloc(at - length), level);
        length = at + level.length;
    }
    if (length > GAME_PACKAGE_LIMITS.fileBytes) throw new OversizedModel("Cooked model exceeds the package file limit.");
    return Buffer.concat(parts);
}

type ModelStats = CookStats & { binary?: string };

function compressing(options: CookOptions) {
    return !!options.textureCompression && options.textureCompression !== "none";
}

/** Share the same order and accounting at the file and whole-package limits. */
export function cookFallbacks(options: CookOptions, stats: CookStats, full: CookStats) {
    const variants: CookOptions[] = [];
    const textures = (full.compressed ?? 0) - (stats.compressed ?? 0);
    const levels = (full.lodLevels ?? 0) - (stats.lodLevels ?? 0);
    if (textures) variants.push({ ...options, textureCompression: "none" });
    if (levels) variants.push({ ...options, autoLod: false, lodLevels: undefined });
    if (textures && levels) variants.push({ ...options, textureCompression: "none", autoLod: false, lodLevels: undefined });
    function account(variant: CookOptions, report: CookStats) {
        if (textures && !compressing(variant)) {
            report.compressionSkipped = (full.compressionSkipped ?? 0) + textures;
            report.pixels = Math.max(full.pixels, report.pixels);
            report.skipped = Math.max(full.skipped, report.skipped);
        }
        if (levels && !variant.autoLod) report.lodSkipped = (full.lodSkipped ?? 0) + levels;
    }
    return { variants, account };
}

/** GPU data and additional index sets can exceed the per-file cap. Try each
 * independently before dropping both. Never commit provisional sidecar bytes. */
export function cookModel(input: Buffer, kind: "glb" | "gltf", options: CookOptions, stats: ModelStats, external?: string): Buffer {
    if (!compressing(options) && !options.autoLod) return convert(input, kind, options, stats, external);
    const attempt = (variant: CookOptions, report: ModelStats) => {
        try {
            const result = convert(input, kind, variant, report, external);
            if (result.length <= GAME_PACKAGE_LIMITS.fileBytes) return result;
        } catch (error) {
            if (!(error instanceof OversizedModel)) throw error;
        }
    };
    const full = { ...stats };
    const cooked = attempt(options, full);
    if (cooked) {
        Object.assign(stats, full);
        return cooked;
    }
    const { variants, account } = cookFallbacks(options, stats, full);
    for (const variant of variants) {
        const report = { ...stats };
        const result = attempt(variant, report);
        if (!result) continue;
        account(variant, report);
        Object.assign(stats, report);
        return result;
    }
    throw new OversizedModel("Cooked model exceeds the package file limit.");
}

function convert(input: Buffer, kind: "glb" | "gltf", options: CookOptions, stats: ModelStats, external?: string): Buffer {
    const glb = kind === "glb" ? parseGlb(input) : undefined;
    const json: GltfJson = glb?.json ?? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input));
    if (!json || typeof json !== "object" || Array.isArray(json)
        || json.images && (!Array.isArray(json.images) || json.images.length > 4096)) throw new Error("Invalid model image table.");
    let imageChanged = false;
    const images = options.optimize || options.maxTextureSize || compressing(options) ? json.images : undefined;
    const linear = images ? linearTextureIds(json) : new Set<number>();
    const pending = new Map<number, boolean>();
    for (const [i, image] of (images ?? []).entries()) {
        if (image.bufferView !== undefined) {
            if (image.mimeType !== "image/png") stats.skipped++;
            else pending.set(image.bufferView, linear.has(i) || !!pending.get(image.bufferView));
        }
        if (!image.uri?.startsWith("data:")) continue;
        if (!image.uri.startsWith(PNG_PREFIX)) { stats.skipped++; continue; }
        const source = decode(image.uri.slice(PNG_PREFIX.length));
        const cooked = cookPng(source, options, stats, false, linear.has(i));
        if (cooked !== source) {
            image.uri = PNG_PREFIX + cooked.toString("base64");
            imageChanged = true;
        }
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
    if (!options.optimize && !packed && !imageChanged) return input;
    const text = Buffer.from(JSON.stringify(json));
    if (!tail) return text;
    const header = Buffer.alloc(20 + padded(text.length), 32);
    input.copy(header, 0, 0, 20);
    header.writeUInt32LE(header.length + tail.length, 8);
    header.writeUInt32LE(header.length - 20, 12);
    text.copy(header, 20);
    return Buffer.concat([header, tail]);
}
