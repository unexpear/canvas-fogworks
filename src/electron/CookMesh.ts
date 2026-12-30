/**
 * @module CookMesh
 * @description Bounded, border-locked glTF triangle reduction, LOD generation and index packing.
 */
import { GLTF_LOD_MAX_INDICES as MAX_INDICES, GLTF_LOD_MAX_VERTICES as MAX_VERTICES,
    readAccessor, type GltfJson } from "../core/import/Gltf";
import { GLTF_DEFORMED_VERTICES_MAX, MORPH_TARGETS_MAX, validSkinJoints } from "../core/import/GltfMotion";
import { DEFAULT_LOD_LEVELS, type CookOptions } from "../core/export/ExportPresets";
import type { CookStats } from "./CookTextures";

type Primitive = NonNullable<GltfJson["meshes"]>[number]["primitives"][number];
type Owner = { prim: Primitive; jointCount?: number };
type Simplifier = typeof import("meshoptimizer").MeshoptSimplifier;

// Load only the simplifier, and instantiate WebAssembly only on the first request.
function simplifier(): Simplifier { return require("meshoptimizer/meshopt_simplifier.js"); }
export async function prepareMeshCook() {
    const tool = simplifier();
    if (!tool.supported) throw new Error("Mesh simplification requires WebAssembly.");
    await tool.ready;
}

const MAX_ERROR = 0.01;

/** Reducing a shared index accessor could modify another primitive, animation
 * or skin. Sharing the vertex data itself is fine, since it never changes. */
function indexOwners(json: GltfJson) {
    const selected = new Map<number, Owner | null>();
    // The same mesh may be placed with several rigs. Every joint reference
    // must resolve against the smallest palette that can use this primitive.
    const palettes = (json.skins ?? []).map(skin => {
        if (!validSkinJoints(skin.joints, json.nodes)) return 0;
        if (skin.inverseBindMatrices !== undefined) {
            const accessor = json.accessors?.[skin.inverseBindMatrices];
            if (accessor?.type !== "MAT4" || accessor.count !== skin.joints.length || accessor.componentType !== 5126) return 0;
        }
        return skin.joints.length;
    });
    const skinned = new Map<number, number>();
    for (const node of json.nodes ?? []) if (node.skin !== undefined && node.mesh !== undefined) {
        const size = palettes[node.skin] ?? 0;
        skinned.set(node.mesh, Math.min(skinned.get(node.mesh) ?? size, size));
    }
    const reserved = new Set<number>();
    for (const animation of json.animations ?? []) for (const sampler of animation.samplers ?? []) {
        reserved.add(sampler.input);
        reserved.add(sampler.output);
    }
    for (const skin of json.skins ?? []) if (skin.inverseBindMatrices !== undefined) reserved.add(skin.inverseBindMatrices);
    for (const [id, mesh] of (json.meshes ?? []).entries()) for (const prim of mesh.primitives) {
        for (const attr of Object.values(prim.attributes ?? {})) reserved.add(attr);
        for (const target of prim.targets ?? []) for (const attr of Object.values(target)) reserved.add(attr);
        const index = prim.indices;
        if (index === undefined) continue;
        const lods = prim.extras?.canvasFogworksLods;
        if (Array.isArray(lods)) {
            if (lods.length > DEFAULT_LOD_LEVELS.length) return new Map<number, Owner | null>();
            for (const accessor of lods) reserved.add(accessor);
        }
        const jointCount = skinned.get(id);
        const fixed = (prim.mode ?? 4) !== 4 || jointCount === 0
            || (mesh.weights && mesh.weights.length !== prim.targets?.length)
            || lods !== undefined || prim.extras?.canvasFogworksLodPixels !== undefined;
        selected.set(index, fixed || selected.has(index) ? null : { prim, jointCount });
    }
    // JSON keys can otherwise turn a malformed string "0" into an alias
    // of index 0 even though the two values use different Map entries.
    const valid = (index: number) => Number.isSafeInteger(index) && index >= 0 && index < (json.accessors?.length ?? 0);
    for (const index of reserved) {
        if (!valid(index)) return new Map<number, Owner | null>();
        selected.delete(index);
    }
    for (const index of selected.keys()) if (!valid(index)) return new Map<number, Owner | null>();
    return selected;
}

/** Validate that the entire attribute is inside its own view before reading
 * interleaved data. Ignore unsupported layouts instead of guessing semantics. */
function vector(json: GltfJson, bin: Buffer, id: number, count: number, size: number, format: "float" | "normalized" | "joints") {
    const a = json.accessors?.[id];
    if (!a || a.bufferView === undefined || a.count !== count || a.type !== "VEC" + size) return;
    const view = json.bufferViews?.[a.bufferView];
    let width = 0;
    if (format !== "joints" && a.componentType === 5126 && !a.normalized) width = 4;
    else if ((format === "normalized" && a.normalized) || (format === "joints" && !a.normalized)) {
        width = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : 0;
    }
    if (!view || !width) return;
    const at = a.byteOffset ?? 0, stride = view.byteStride ?? size * width;
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(stride) || stride < size * width
        || stride > 252 || stride % width || ((view.byteOffset ?? 0) + at) % width
        || at + (count - 1) * stride + size * width > view.byteLength) return;
    const data = readAccessor(json, id, bin);
    // Keep extreme or nonfinite values out of the float32 error metric.
    if (!data || data.some(v => !Number.isFinite(v) || Math.abs(v) > 1e9)) return;
    return Float32Array.from(data);
}

// meshoptimizer accepts at most 32 scalar error channels. When a rig has
// more influences, lock the transitions and still reduce its rigid regions.
const MAX_CHANNELS = 32;

/** The four slots of two vertices can name completely different joints.
 * Compare normalized weights per joint, never the numeric joint IDs. */
function skinMetric(joints: Float32Array, weights: Float32Array, jointCount: number,
                    indices: Uint32Array, locks: Uint8Array, available: number) {
    const active = new Set<number>();
    for (let v = 0; v < weights.length; v += 4) {
        let sum = 0;
        for (let k = v; k < v + 4; k++) {
            if (joints[k] >= jointCount || weights[k] < 0) return;
            if (weights[k]) active.add(joints[k]);
            sum += weights[k];
        }
        if (!(sum > 0)) return;
        for (let k = v; k < v + 4; k++) weights[k] /= sum;
    }
    const size = active.size <= available ? active.size : 0;
    const data = new Float32Array(locks.length * size);
    const slots = new Map([...active].sort((a, b) => a - b).map((joint, i) => [joint, i]));
    if (size) {
        for (let i = 0; i < weights.length; i++) if (weights[i]) {
            data[(i >> 2) * size + slots.get(joints[i])!] += weights[i];
        }
    } else {
        // Canonicalize the four slots in our private copies. Equal weights
        // can arrive in different orders on either side of a rigid edge.
        for (let v = 0; v < weights.length; v += 4) for (let i = v; i < v + 4; i++) {
            const joint = weights[i] ? joints[i] : jointCount, weight = weights[i];
            let j = i;
            while (j > v && joints[j - 1] > joint) {
                joints[j] = joints[j - 1];
                weights[j] = weights[j - 1];
                j--;
            }
            joints[j] = joint;
            weights[j] = weight;
        }
    }
    // Preserve creases where adjacent vertices move with unrelated bones,
    // even if a high user tolerance would permit collapsing the entire bend.
    for (let i = 0; i < indices.length; i++) {
        const a = indices[i], b = indices[i % 3 === 2 ? i - 2 : i + 1];
        if (locks[a] && locks[b]) continue;
        let shared = false;
        if (size) {
            for (let u = a * 4; !shared && u < a * 4 + 4; u++) {
                if (weights[u] && data[b * size + slots.get(joints[u])!]) shared = true;
            }
        } else {
            shared = true;
            for (let j = 0; j < 4; j++) {
                const u = a * 4 + j, v = b * 4 + j;
                if (weights[u] !== weights[v] || joints[u] !== joints[v]) shared = false;
            }
        }
        if (!shared) locks[a] = locks[b] = 1;
    }
    return { size, data };
}

function reducer(json: GltfJson, { prim, jointCount }: Owner, bin: Buffer, count: number, base: Uint32Array) {
    const attributes = prim.attributes;
    const positions = vector(json, bin, attributes.POSITION, count, 3, "float");
    if (!positions) return;
    const channels: { data: Float32Array; size: number }[] = [];
    const weights: number[] = [];
    for (const [name, id] of Object.entries(attributes)) {
        let size: number;
        switch (name) {
            case "POSITION": continue;
            case "NORMAL": size = 3; break;
            case "TANGENT": size = 4; break;
            case "TEXCOORD_0": case "TEXCOORD_1": size = 2; break;
            case "COLOR_0": size = json.accessors?.[id]?.type === "VEC4" ? 4 : 3; break;
            case "JOINTS_0": case "WEIGHTS_0": if (!jointCount) return; continue;
            default: return;
        }
        const data = vector(json, bin, id, count, size, size === 2 || name === "COLOR_0" ? "normalized" : "float");
        if (!data) return;
        channels.push({ data, size });
        for (let c = 0; c < size; c++) weights.push(name === "NORMAL" || name === "TANGENT" ? 0.5 : 1);
    }
    const tool = simplifier();
    const locks = jointCount || prim.targets ? new Uint8Array(count) : null;
    if (prim.targets) {
        if (!Array.isArray(prim.targets) || !prim.targets.length || prim.targets.length > MORPH_TARGETS_MAX) return;
        const span = tool.getScale(positions, 3);
        if (!(span > 0)) return;
        // Include every shape, even ones whose weight is zero at rest.
        for (const target of prim.targets) {
            if (target.POSITION === undefined) return;
            for (const [semantic, id] of Object.entries(target)) {
                if (!["POSITION", "NORMAL", "TANGENT"].includes(semantic)) return;
                const data = vector(json, bin, id, count, 3, "float");
                if (!data) return;
                if (weights.length + 3 <= MAX_CHANNELS) {
                    if (semantic === "POSITION") {
                        for (let i = 0; i < data.length; i++) data[i] /= span;
                        if (data.some(value => Math.abs(value) > 1e9)) return;
                    }
                    channels.push({ data, size: 3 });
                    const weight = semantic === "POSITION" ? 1 : 0.5;
                    weights.push(weight, weight, weight);
                } else {
                    // Preserve affected vertices if the error metric is full.
                    for (let i = 0; i < data.length; i++) if (data[i]) locks![Math.floor(i / 3)] = 1;
                }
            }
        }
    }
    if (jointCount) {
        const joints = vector(json, bin, attributes.JOINTS_0, count, 4, "joints");
        const influence = vector(json, bin, attributes.WEIGHTS_0, count, 4, "normalized");
        if (!joints || !influence) return;
        const skin = skinMetric(joints, influence, jointCount, base, locks!, MAX_CHANNELS - weights.length);
        if (!skin) return;
        if (skin.size) channels.push(skin);
        for (let i = 0; i < skin.size; i++) weights.push(1);
    }
    const packed = new Float32Array(count * weights.length);
    let at = 0;
    for (let v = 0; v < count; v++) for (const { data, size } of channels) {
        for (let c = 0; c < size; c++) packed[at++] = data[v * size + c];
    }
    // Reuse the attribute metric across levels. Each reduction locks material boundaries.
    return (indices: Uint32Array, ratio: number, error = MAX_ERROR) => {
        const target = Math.ceil((indices.length / 3) * ratio / 100) * 3;
        const [result, actual] = weights.length || locks
            ? tool.simplifyWithAttributes(indices, positions, 3, packed, weights.length, weights, locks, target, error, ["LockBorder"])
            : tool.simplify(indices, positions, 3, target, error, ["LockBorder"]);
        if (actual <= error && result.length && result.length < indices.length) return result;
    };
}

function bestWidth(max: number, options: CookOptions) {
    // Reserve the all-ones restart index at each width.
    return max < 255 && options.target !== "windows" ? 1 : max < 65535 ? 2 : 4;
}

/** Additional levels share every vertex attribute. Ordinary glTF clients
 * ignore the extras and draw the base primitive exactly once. */
function appendLods(json: GltfJson, prim: Primitive, base: Uint32Array, reduce: NonNullable<ReturnType<typeof reducer>>,
                    options: CookOptions, appended: Buffer[], stats: CookStats) {
    if (prim.extras !== undefined && (!prim.extras || typeof prim.extras !== "object" || Array.isArray(prim.extras))) return;
    const lods: number[] = [], pixels: number[] = [];
    let previous = base.length;
    for (const level of options.lodLevels ?? DEFAULT_LOD_LEVELS) {
        if (previous <= 3 || json.bufferViews!.length >= 65536) break;
        const indices = reduce(base, level.ratio, level.error);
        if (!indices || indices.length >= previous) {
            // Keep legacy recipes byte-compatible. With a custom recipe the
            // next tolerance may still produce a usable level on its own.
            if (!options.lodLevels) break;
            continue;
        }
        previous = indices.length;
        const width = bestWidth(indices.reduce((a, b) => Math.max(a, b), 0), options);
        const packed = Buffer.alloc(indices.length * width);
        for (let i = 0; i < indices.length; i++) packed.writeUIntLE(indices[i], i * width, width);
        appended.push(packed);
        lods.push(json.accessors!.length);
        pixels.push(level.pixels);
        json.accessors!.push({ type: "SCALAR", count: indices.length, bufferView: json.bufferViews!.length,
            componentType: width === 1 ? 5121 : width === 2 ? 5123 : 5125 });
        json.bufferViews!.push({ buffer: 0, byteLength: packed.length });
    }
    if (lods.length) {
        prim.extras = { ...prim.extras, canvasFogworksLods: lods };
        // Only thresholds with a corresponding index set travel to the player.
        if (pixels.some((px, i) => px !== DEFAULT_LOD_LEVELS[i].pixels)) prim.extras.canvasFogworksLodPixels = pixels;
        stats.lodLevels = (stats.lodLevels ?? 0) + lods.length;
    }
}

/** The caller has ruled out overlapping views, sparse indices and unsupported
 * extensions. Never reinterpret a view shared with another accessor or image. */
export function packIndices(json: GltfJson, options: CookOptions, bin: Buffer, changes: Map<number, Buffer>, stats: CookStats) {
    const ratio = options.meshRatio ?? 100;
    const appended: Buffer[] = [];
    if (ratio === 100 && !options.optimize && !options.autoLod) return appended;
    const users = new Map<number, number>();
    for (const { bufferView } of [...(json.accessors ?? []), ...(json.images ?? [])]) {
        if (bufferView !== undefined) users.set(bufferView, (users.get(bufferView) ?? 0) + 1);
    }
    // Several primitives can refer to the same large position array. Account
    // for repeated work as well as peak memory for a single primitive.
    let verticesLeft = 4 * MAX_VERTICES, indicesLeft = 4 * MAX_INDICES;
    for (const [id, owner] of indexOwners(json)) {
        const prim = owner?.prim;
        const a = json.accessors?.[id], slot = a?.bufferView;
        if (!a || slot === undefined || users.get(slot) !== 1 || a.normalized || a.type !== "SCALAR"
            || a.byteOffset || !Number.isSafeInteger(a.count) || a.count <= 0) continue;
        const view = json.bufferViews?.[slot];
        const stride = a.componentType === 5125 ? 4 : a.componentType === 5123 ? 2 : a.componentType === 5121 ? 1 : 0;
        if (!view || !stride || view.byteStride || view.byteLength !== stride * a.count) continue;
        const start = view.byteOffset ?? 0;
        let reduced: Uint32Array | undefined;
        const count = json.accessors?.[prim?.attributes?.POSITION ?? -1]?.count;
        // Always keep an animated primitive's original topology for closeups.
        const animated = owner?.jointCount !== undefined || !!prim?.targets;
        if (((ratio < 100 && !animated) || options.autoLod) && owner && prim && count && Number.isSafeInteger(count)
            && count >= 4 && count <= Math.min(animated ? GLTF_DEFORMED_VERTICES_MAX : MAX_VERTICES, verticesLeft) && start % stride === 0
            && a.count % 3 === 0 && a.count >= 6 && a.count <= Math.min(MAX_INDICES, indicesLeft)) {
            verticesLeft -= count;
            indicesLeft -= a.count;
            const indices = new Uint32Array(a.count);
            for (let i = 0; i < a.count; i++) indices[i] = bin.readUIntLE(start + i * stride, stride);
            const limit = Math.min(count, 2 ** (8 * stride) - 1);
            if (indices.some(index => index >= limit)) continue;
            const reduce = reducer(json, owner, bin, count, indices);
            if (reduce && ratio < 100 && !animated) reduced = reduce(indices, ratio);
            if (reduced) {
                stats.trianglesRemoved = (stats.trianglesRemoved ?? 0) + (a.count - reduced.length) / 3;
                a.count = reduced.length;
            }
            if (reduce && options.autoLod) {
                const startLevel = appended.length;
                appendLods(json, prim, reduced ?? indices, reduce, options, appended, stats);
                if (animated && appended.length > startLevel) {
                    stats.animatedLods = (stats.animatedLods ?? 0) + appended.length - startLevel;
                }
            }
        }
        if (!reduced && (!options.optimize || stride === 1)) continue;
        const read = (i: number) => reduced ? reduced[i] : bin.readUIntLE(start + i * stride, stride);
        let min = Infinity, max = 0;
        for (let i = 0; i < a.count; i++) {
            const value = read(i);
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
        if (reduced && "min" in a) a.min = [min];
        if (reduced && "max" in a) a.max = [max];
        const width = options.optimize ? Math.min(bestWidth(max, options), stride) : stride;
        if (!reduced && stride === width) continue;
        const packed = Buffer.alloc(width * a.count);
        for (let i = 0; i < a.count; i++) packed.writeUIntLE(read(i), i * width, width);
        if (width < stride) {
            a.componentType = width === 1 ? 5121 : 5123;
            stats.indices++;
        }
        changes.set(slot, packed);
    }
    return appended;
}
