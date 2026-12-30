/**
 * @module SkeletalLod
 * @description Build smaller joint palettes at import, retaining the original rig for closeups and collisions.
 */
import type { BoneLodOverride, SkeletalLodLevel } from "../document/Spatial3D";
import { multiplyMat4 } from "./Gltf";
import { type GltfMotion, type GltfPose, GPU_SKIN_JOINTS, type Influence, jointBounds, sampleGltfPose, type Skin } from "./GltfMotion";

export interface SkeletalLods {
    /** The same source instances, clips, node hierarchy and morph targets at every level. */
    levels: { pixels: number; motion: GltfMotion }[];
    /** Project one bound per placement, so all material primitives choose the same skeleton. */
    bounds: (pose: GltfPose) => Float32Array;
}

/** Two bones may share a palette transform only if that preserves the imported rest pose.
 * Keep a separate root when an export uses differing bind spaces or omits required binds. */
function sameBind(a: readonly number[], b: readonly number[]) {
    return a.every((x, i) => Math.abs(x - b[i]) <= 1e-5 * Math.max(1, Math.abs(x), Math.abs(b[i])));
}

function inspectSkin(skin: Skin, parents: readonly number[], rest: GltfPose, weights: Float64Array) {
    const slots = new Map(skin.joints.map((id, i) => [id, i]));
    const binds = skin.joints.map((id, i) => multiplyMat4(rest.world(id), skin.inverseBind[i]));
    const parent = skin.joints.map((id, i) => {
        let at = parents[id];
        while (at !== -1 && !slots.has(at)) at = parents[at];
        const p = slots.get(at);
        return p !== undefined && sameBind(binds[i], binds[p]) ? p : -1;
    });
    const active = skin.joints.map((_, i) => i).filter(i => weights[i] > 0);
    // Rank by the total influence of the subtree. A joint guiding a whole arm
    // stays ahead of a finger even if the arm itself has no direct weights.
    const score = new Float64Array(weights.length), depth = new Uint8Array(weights.length);
    for (const i of active) {
        for (let j = i; j !== -1; j = parent[j]) score[j] += weights[i];
    }
    const roots: number[] = [], ranked: number[] = [];
    for (let i = 0; i < score.length; i++) {
        if (!score[i]) continue;
        for (let j = parent[i]; j !== -1; j = parent[j]) depth[i]++;
        (parent[i] === -1 ? roots : ranked).push(i);
    }
    ranked.sort((a, b) => score[b] - score[a] || depth[a] - depth[b] || a - b);
    return { skin, binds, parent, active, roots, ranked };
}

function reduction({ skin, binds, parent, active, roots, ranked }: ReturnType<typeof inspectSkin>,
                   target: number, overrides: Map<number, BoneLodOverride["mode"]>, blocked: Set<number>) {
    const mode = (i: number) => overrides.get(skin.joints[i]);
    for (const i of roots) if (mode(i) === "collapse") blocked.add(skin.joints[i]);
    const collapse = ranked.some(i => mode(i) === "collapse");
    if (skin.joints.length <= target && !collapse) return;
    const pinned = [...roots, ...ranked].filter(i => mode(i) === "keep");
    const fits = new Set([...active, ...pinned]).size <= target;
    const keep = new Set([...roots, ...pinned]);
    for (const i of ranked) {
        if (keep.size >= target) break;
        if (!mode(i)) keep.add(i);
    }
    const nearest = active.map(i => {
        let j = i;
        // With room for every active joint only explicit collapses change weights.
        if (fits) {
            while (parent[j] !== -1 && mode(j) === "collapse") j = parent[j];
        } else while (!keep.has(j)) j = parent[j];
        if (sameBind(binds[i], binds[j])) return j;
        if (mode(i) === "collapse") blocked.add(skin.joints[i]);
        return i;
    });
    // A user can intentionally swap an active joint for its unweighted parent
    // without shrinking the palette. Preserve that choice even at equal sizes.
    const mapped = !collapse && !pinned.length && new Set(nearest).size >= active.length ? active : nearest;
    const retained = [...new Set([...mapped, ...pinned])].sort((a, b) => a - b);
    if (retained.length === skin.joints.length) return;
    const remap = new Uint8Array(skin.joints.length);
    for (const [k, slot] of active.entries()) remap[slot] = retained.indexOf(mapped[k]);
    return { remap, skin: {
        joints: retained.map(i => skin.joints[i]),
        inverseBind: retained.map(i => skin.inverseBind[i])
    } };
}

/** Analyze the imported skin once. The editor can then preview exact palette
 * sizes and binding warnings without allocating new vertex buffers per edit. */
export function analyzeSkeletalLods(source: GltfMotion) {
    const rest = sampleGltfPose(source, 0);
    const totals = new Map<number, Float64Array>();
    for (const { skin, joints, weights } of source.influences.values()) {
        let sum = totals.get(skin);
        if (!sum) totals.set(skin, sum = new Float64Array(source.skins[skin].joints.length));
        for (let i = 0; i < joints.length; i++) sum[joints[i]] += weights[i];
    }
    const bones = new Map<number, { joint: number; name?: string; canCollapse: boolean }>();
    const rigs = Array.from(totals, ([index, weights]) => {
        const rig = inspectSkin(source.skins[index], source.parents, rest, weights);
        for (const i of [...rig.roots, ...rig.ranked]) {
            const joint = rig.skin.joints[i];
            const raw = source.nodes[joint].name;
            const name = typeof raw === "string" ? raw.trim().slice(0, 256).trimEnd() : "";
            bones.set(joint, { joint, ...(name && { name }), canCollapse: rig.parent[i] !== -1 || !!bones.get(joint)?.canCollapse });
        }
        return { index, rig };
    });
    function plan(level: SkeletalLodLevel) {
        const modes = new Map<number, BoneLodOverride["mode"]>();
        const missing = new Set<number>(), blocked = new Set<number>();
        for (const { joint, name, mode } of level.bones ?? []) {
            const bone = bones.get(joint);
            if (!bone || bone.name !== name) missing.add(joint);
            else modes.set(joint, mode);
        }
        const skins = rigs.map(({ index, rig }) => {
            const reduced = reduction(rig, level.joints, modes, blocked);
            const palette = reduced?.skin ?? rig.skin;
            function assignment(joint: number) {
                const slot = rig.skin.joints.indexOf(joint);
                if (palette.joints.includes(joint)) return bones.get(joint);
                if (reduced && rig.active.includes(slot)) return bones.get(palette.joints[reduced.remap[slot]]);
            }
            return { index, original: rig.skin.joints.length, count: palette.joints.length, reduced, assignment };
        });
        const warnings: string[] = [];
        if (missing.size) warnings.push("Ignored missing or renamed joints. Check the saved bone overrides.");
        if (blocked.size) warnings.push("Cannot collapse a root or an incompatible bind pose. Kept the affected joints.");
        if (skins.some(s => s.count > level.joints)) warnings.push("Target exceeded. Protected joints, roots and incompatible binds can require extra slots.");
        return { skins, missing, blocked, warnings };
    }
    return { bones, plan };
}

/** Merge weights that now reference one bone. Unused slots must also use a valid
 * index because the vertex shader can read all four matrices before weighting. */
function compact(data: Influence, remap: Uint8Array): Influence {
    const joints = new Float64Array(data.joints.length), weights = new Float64Array(data.weights.length);
    for (let v = 0; v < weights.length; v += 4) {
        let end = v;
        for (let i = v; i < v + 4; i++) {
            if (!data.weights[i]) continue;
            const id = remap[data.joints[i]];
            let j = v;
            while (j < end && joints[j] !== id) j++;
            if (j === end) end++;
            joints[j] = id;
            weights[j] += data.weights[i];
        }
    }
    return { skin: data.skin, compact: true, joints, weights };
}

export function prepareSkeletalLods(source: GltfMotion, levels: readonly SkeletalLodLevel[], notes?: string[]): SkeletalLods | undefined {
    if (!source.influences.size || !levels.length) return;
    const analysis = analyzeSkeletalLods(source);
    const variantsByPalette = new Map<string, GltfMotion>();
    const variants = levels.map((level, i) => {
        // Each level starts from the full rig. Different levels can retain
        // different joints even if their final palette sizes coincide.
        const { skins: choices, warnings } = analysis.plan(level);
        for (const warning of warnings) notes?.push(`Skeletal LOD ${i + 1}. ${warning}`);
        // If two levels have the exact same remapping, share large weight buffers.
        const key = choices.map(({ reduced }) => reduced ? reduced.skin.joints + "/" + reduced.remap : "").join("|");
        const cached = variantsByPalette.get(key);
        if (cached) return { pixels: level.pixels, motion: cached };
        const skins = [...source.skins], influences = new Map(source.influences);
        const changed = new Map<number, Uint8Array>();
        for (const { index, reduced } of choices) {
            if (!reduced) continue;
            skins[index] = reduced.skin;
            changed.set(index, reduced.remap);
        }
        if (!changed.size) return { pixels: level.pixels, motion: source };
        for (const [instance, original] of source.influences) {
            const remap = changed.get(original.skin);
            if (!remap) continue;
            const data = compact(original, remap);
            if (!source.morphs.has(instance) && skins[original.skin].joints.length <= GPU_SKIN_JOINTS) {
                data.jointBounds = jointBounds(instance.primitive.positions, data);
            }
            influences.set(instance, data);
        }
        const motion = { ...source, skins, influences };
        variantsByPalette.set(key, motion);
        return { pixels: level.pixels, motion };
    });
    if (variants.every(v => v.motion === source)) return;
    return { levels: variants, bounds: prepareBounds(variants[variants.length - 1].motion) };
}

function emptyBox() {
    return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}
function extend(box: number[], values: ArrayLike<number>, offset: number) {
    for (let k = 0; k < 3; k++) {
        box[k] = Math.min(box[k], values[offset + k]);
        box[k + 3] = Math.max(box[k + 3], values[offset + k]);
    }
}

/** Estimate screen size from the coarsest animated skeleton. The same estimate is
 * used at all distances. It follows root motion and morphs without evaluating the
 * full rig or skinning every vertex just to decide which rig to draw. */
function prepareBounds(coarse: GltfMotion) {
    const groups = [...coarse.influences].map(([instance, data]) => {
        const boxes = new Map<number, number[]>();
        for (let i = 0; i < data.weights.length; i++) {
            if (!data.weights[i]) continue;
            const id = data.joints[i];
            let box = boxes.get(id);
            if (!box) boxes.set(id, box = emptyBox());
            extend(box, instance.primitive.positions, Math.floor(i / 4) * 3);
        }
        const morph = coarse.morphs.get(instance);
        const deltas = morph?.targets.map(({ positions }) => {
            const box = emptyBox();
            for (let i = 0; i < positions.length; i += 3) extend(box, positions, i);
            return box;
        });
        return { boxes, skin: coarse.skins[data.skin], morph, deltas };
    });
    return (pose: GltfPose) => {
        const bounds = emptyBox();
        for (const { boxes, skin, morph, deltas } of groups) {
            const offset = [0,0,0,0,0,0];
            if (morph && deltas) {
                const weights = pose.weightsFor(morph);
                for (const [i, delta] of deltas.entries()) for (let k = 0; k < 3; k++) {
                    const a = delta[k] * weights[i], b = delta[k + 3] * weights[i];
                    offset[k] += Math.min(a, b);
                    offset[k + 3] += Math.max(a, b);
                }
            }
            for (const [id, box] of boxes) {
                const matrix = multiplyMat4(pose.world(skin.joints[id]), skin.inverseBind[id]);
                // Transform a box by accumulating each axis's signed extent.
                for (let k = 0; k < 3; k++) {
                    let low = matrix[12 + k], high = low;
                    for (let a = 0; a < 3; a++) {
                        const m = matrix[4 * a + k];
                        const left = m * (box[a] + offset[a]), right = m * (box[a + 3] + offset[a + 3]);
                        low += Math.min(left, right);
                        high += Math.max(left, right);
                    }
                    bounds[k] = Math.min(bounds[k], low);
                    bounds[k + 3] = Math.max(bounds[k + 3], high);
                }
            }
        }
        return Float32Array.from(bounds);
    };
}
