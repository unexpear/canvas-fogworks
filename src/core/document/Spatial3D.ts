/**
 * @module Spatial3D
 * @description Persisted 3D authoring contracts: transforms and typed scene components,
 * plus stable records for imported mesh, material and texture assets (schema 74) and authored
 * environment references (schema 75) and explicit 2D-in-3D composition (schema 76). Fog, particle
 * emitters and light strings (schema 91) are defined and validated in Effects3D.
 *
 * These types deliberately do not reuse Node.transform or Node.mesh. Those are 2D
 * authoring concepts; changing their meaning would corrupt existing documents. Asset ids
 * are authored identity, while source paths are relocatable project metadata.
 */

import {BlockoutShape,blockoutError} from "../geometry/Blockout3D";
import { ConvexMesh3D, convexMeshError } from "../geometry/ConvexCollider3D";
import { CompoundMesh3D, compoundMeshError } from "../geometry/ConvexDecomposition3D";
import { BoneCollider3D, boneColliderError } from "../geometry/BoneCollision3D";
import {SolidTree3D,solidTreeError} from "../geometry/SolidTree3D";
import { Fog3D, fog3DError, LightString3D, lightString3DError, ParticleEmitter3D, particles3DError } from "./Effects3D";
import type { ReadonlyNode } from "./SceneGraph";
import type { ReadonlyDocument } from "./Document";
import { MAX_LOD_PIXELS, MESH_RATIOS, type MeshLodLevel, parseLodLevels } from "../export/ExportPresets";

export interface Vec3 { x: number; y: number; z: number }
/** Quaternion component order matches glTF: x, y, z, w. */
export interface Quaternion { x: number; y: number; z: number; w: number }

export interface Transform3D {
    position: Vec3;
    rotation: Quaternion;
    scale: Vec3;
}

export type Camera3D =
    | { kind: "perspective"; near: number; far: number; verticalFovDegrees: number }
    | { kind: "orthographic"; near: number; far: number; verticalSize: number };

export type Light3D =
    | { kind: "directional"; color: Vec3; intensity: number }
    | { kind: "point"; color: Vec3; intensity: number; range: number };

export interface Environment3D {
    textureAssetId: string;
    intensity: number;
    /** Horizontal equirectangular rotation in degrees. */
    rotationDegrees: number;
}

/** Explicitly projects this node's ordinary 2D visual as a 3D surface. */
export interface Composition2DIn3D {
    /** Plane follows Transform3D rotation; billboard faces the active camera. */
    mode: "plane" | "billboard";
    /** Conversion from the node's authored 2D pixels to one 3D world unit. */
    pixelsPerUnit: number;
    /** Lit surfaces join PBR lighting; false preserves authored 2D color. */
    lit: boolean;
}

export interface Renderable3D {
    meshAssetId: string;
    /** Material ids correspond to the imported mesh's primitive slots. */
    materialAssetIds?: string[];
}

/** Optional center is in node-local units. Older colliders remain centered at the pivot. */
export type Collider3D =
    | BoneCollider3D
    | { kind: "box"; halfExtents: Vec3; center?: Vec3 }
    | { kind: "sphere"; radius: number; center?: Vec3 }
    | ({ kind: "convex"; center?: Vec3 } & ConvexMesh3D)
    | ({ kind: "compound"; center?: Vec3 } & CompoundMesh3D);

export interface Spatial3D {
    /** Editable procedural solid; buffers are derived, never stored. Schema 86. */
    blockout?: BlockoutShape;
    /** Non-destructive generated-solid operands and operations. Schema 88. */
    solidTree?: SolidTree3D;
    /** Explicit solid opt-in. Absent/false preserves visual-only schema-86 scenes. */
    blockoutCollision?: boolean;
    animation?: { clip: number; secondaryClip?: number; blend?: number; speed?: number; loop?: boolean; fade?: number };
    transform: Transform3D;
    camera?: Camera3D;
    light?: Light3D;
    renderable?: Renderable3D;
    collider?: Collider3D;
    environment?: Environment3D;
    composition2d?: Composition2DIn3D;
    /** Scene fog; the first node carrying it wins. Schema 91. */
    fog?: Fog3D;
    /** Particle emitter at this node's world transform. Schema 91. */
    particles?: ParticleEmitter3D;
    /** Wire, clips, bulbs and one point light per bulb along local points. Schema 91. */
    lightString?: LightString3D;
}

export type Asset3DKind = "mesh" | "material" | "texture";

/** Use glTF node ids rather than palette slots, which can differ between skins. */
export interface BoneLodOverride {
    joint: number;
    name?: string;
    mode: "keep" | "collapse";
}
export const MAX_BONE_LOD_OVERRIDES = 128;
/** Joint budget per skin, selected independently of any cooked triangle levels. */
export interface SkeletalLodLevel { pixels: number; joints: number; bones?: readonly BoneLodOverride[] }
export const DEFAULT_SKELETAL_LODS = [{ pixels: 160, joints: 16 }, { pixels: 64, joints: 8 }] as const;

export function skeletalLodError(levels: readonly SkeletalLodLevel[]): string | null {
    if (!Array.isArray(levels) || !levels.length || levels.length > DEFAULT_SKELETAL_LODS.length) {
        return "Choose one or two skeletal LOD levels.";
    }
    let last: SkeletalLodLevel | undefined;
    for (const level of levels) {
        if (!level || typeof level !== "object" || Array.isArray(level) ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(level)) ||
            Object.keys(level).some(key => key !== "pixels" && key !== "joints" && key !== "bones")) return "Invalid skeletal LOD level.";
        if (!Number.isInteger(level.joints) || level.joints < 1 || level.joints > 128) {
            return "Skeletal LOD joints must be a whole number from 1 to 128.";
        }
        if (!Number.isInteger(level.pixels) || level.pixels < 1 || level.pixels > MAX_LOD_PIXELS) {
            return "Skeletal LOD diameter must be a whole number from 1 to " + MAX_LOD_PIXELS + " pixels.";
        }
        if (last && (last.joints <= level.joints || last.pixels <= level.pixels)) {
            return "The second skeletal LOD needs fewer joints and a smaller diameter.";
        }
        if (level.bones !== undefined) {
            if (!Array.isArray(level.bones) || !level.bones.length || level.bones.length > MAX_BONE_LOD_OVERRIDES)
                return "Choose 1–128 bone overrides per skeletal LOD.";
            const seen = new Set<number>();
            for (const bone of level.bones) {
                if (!bone || typeof bone !== "object" || Array.isArray(bone) ||
                    ![Object.prototype, null].includes(Object.getPrototypeOf(bone)) ||
                    Object.keys(bone).some(key => key !== "joint" && key !== "name" && key !== "mode") ||
                    !Number.isInteger(bone.joint) || bone.joint < 0 || bone.joint >= 4096 || seen.has(bone.joint) ||
                    (bone.mode !== "keep" && bone.mode !== "collapse") ||
                    (bone.name !== undefined && (typeof bone.name !== "string" || !bone.name.length ||
                        bone.name.length > 256 || bone.name.trim() !== bone.name))) {
                    return "Invalid or duplicate skeletal LOD bone override.";
                }
                seen.add(bone.joint);
            }
        }
        last = level;
    }
    return null;
}

/** Recipes belong to a model or HDR source, independent of its placements. */
export interface AssetImportSettings {
    unitScale?: number;
    upAxis?: "Y" | "Z";
    animations?: boolean;
    /** Optional cooking overrides (schema 95). Omitted fields inherit the export preset. */
    meshRatio?: typeof MESH_RATIOS[number];
    /** False suppresses new LOD generation. A list enables it even when the preset has it off. */
    lodLevels?: false | readonly MeshLodLevel[];
    /** Schema 97. Omit to use every joint at all distances. */
    skeletalLods?: readonly SkeletalLodLevel[];
    exposureEV?: number;
    flipHorizontal?: boolean;
}

export interface Asset3D {
    /** Stable authored identity. Reimporting or moving the source keeps this id. */
    id: string;
    kind: Asset3DKind;
    /** Project-relative source path. Never used as identity. */
    source: string;
    name?: string;
    importSettings?: AssetImportSettings;
}

/** Strip defaults in a fixed field order for storage and cache comparisons. */
export function compactImportSettings(settings?: AssetImportSettings): AssetImportSettings | undefined {
    if (!settings) return undefined;
    const result: AssetImportSettings = {};
    if (settings.unitScale !== undefined && settings.unitScale !== 1) result.unitScale = settings.unitScale;
    if (settings.upAxis === "Z") result.upAxis = "Z";
    if (settings.animations === false) result.animations = false;
    if (settings.meshRatio !== undefined) result.meshRatio = settings.meshRatio;
    if (settings.lodLevels !== undefined) result.lodLevels = settings.lodLevels === false ? false
        : settings.lodLevels.map(({ ratio, error, pixels }) => ({ ratio, error, pixels }));
    if (settings.skeletalLods) result.skeletalLods = settings.skeletalLods.map(({ pixels, joints, bones }) => ({
        pixels, joints,
        ...(bones && { bones: bones.map(({ joint, name, mode }) => ({ joint, ...(name && { name }), mode }))
            .sort((a, b) => a.joint - b.joint) })
    }));
    if (settings.exposureEV !== undefined && settings.exposureEV !== 0) result.exposureEV = settings.exposureEV;
    if (settings.flipHorizontal) result.flipHorizontal = true;
    return Object.keys(result).length ? result : undefined;
}

export function importSettingsKey(settings?: AssetImportSettings): string {
    const compact = compactImportSettings(settings);
    return compact ? JSON.stringify(compact) : "";
}

export function importSettingsError(kind: Asset3DKind, source: string, settings?: AssetImportSettings): string | null {
    if (settings === undefined) return null;
    if (!settings || typeof settings !== "object" || Array.isArray(settings) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(settings))) return "Import settings must be an object.";
    if (kind === "mesh" && /\.gl(tf|b)$/i.test(source)) {
        if (Object.keys(settings).some(k => !["unitScale", "upAxis", "animations", "meshRatio", "lodLevels", "skeletalLods"].includes(k))) {
            return "Unknown model import setting.";
        }
        const { unitScale, upAxis, animations } = settings;
        if (unitScale !== undefined && (!Number.isFinite(unitScale) || unitScale < 0.0001 || unitScale > 10000)) {
            return "Model unit scale must be between 0.0001 and 10000.";
        }
        if (upAxis !== undefined && upAxis !== "Y" && upAxis !== "Z") return "Source up axis must be Y or Z.";
        if (animations !== undefined && typeof animations !== "boolean") return "Import animations must be a boolean.";
        if (settings.meshRatio !== undefined && !MESH_RATIOS.includes(settings.meshRatio)) {
            return "Choose a near mesh percentage of 100, 75, 50 or 25.";
        }
        if (settings.lodLevels !== undefined && settings.lodLevels !== false) {
            try { parseLodLevels(settings.lodLevels); }
            catch (error) { return error instanceof Error ? error.message : "Invalid mesh LOD settings."; }
        }
        if (settings.skeletalLods !== undefined) return skeletalLodError(settings.skeletalLods);
    } else if (kind === "texture" && /\.hdr$/i.test(source)) {
        if (Object.keys(settings).some(k => !["exposureEV", "flipHorizontal"].includes(k))) {
            return "Unknown HDR import setting.";
        }
        const { exposureEV, flipHorizontal } = settings;
        if (exposureEV !== undefined && (!Number.isFinite(exposureEV) || exposureEV < -16 || exposureEV > 16)) {
            return "HDR exposure must be between −16 and 16 EV.";
        }
        if (flipHorizontal !== undefined && typeof flipHorizontal !== "boolean") return "Flip HDR horizontally must be a boolean.";
    } else return "Only glTF, GLB and HDR sources support import settings.";
    return null;
}

export function usesAnimationClips(spatial: ReadonlyNode["spatial3d"]): boolean {
    return !!spatial?.animation ||
        (spatial?.collider?.kind === "bones" && spatial.collider.ragdoll?.getUp?.clip !== undefined);
}

/** A clip may stay on a temporarily unresolved mesh, but not on a deliberately clipless import. */
export function animationImportError(doc: ReadonlyDocument, assets: ReadonlyDocument["assets3d"]): string | null {
    const disabled = new Set(assets?.filter(a => a.kind === "mesh" && a.importSettings?.animations === false).map(a => a.id));
    if (!disabled.size) return null;
    const check = (node: ReadonlyNode) => {
        const s = node.spatial3d;
        if (s?.renderable && disabled.has(s.renderable.meshAssetId) && usesAnimationClips(s)) {
            const actions = [];
            if (s.animation) actions.push("choose Bind pose");
            if (s.collider?.kind === "bones" && s.collider.ragdoll?.getUp?.clip !== undefined) actions.push("clear the get-up clip");
            return `Keep Import animations enabled or ${actions.join(" and ")} on ${node.name || node.id} first.`;
        }
        return null;
    };
    for (const node of doc.nodes.values()) {
        const error = check(node);
        if (error) return error;
    }
    for (const prefab of doc.prefabs ?? []) for (const node of prefab.nodes) {
        const error = check(node);
        if (error) return `Prefab “${prefab.name}”. ${error}`;
    }
    return null;
}

export const ASSETS_3D_MAX = 4096;
export const ASSET_3D_ID_MAX = 200;
export const ASSET_3D_SOURCE_MAX = 4096;
export const MATERIAL_SLOTS_MAX = 64;
export const SPATIAL_3D_VALUE_MAX = 1_000_000_000;
export const QUATERNION_UNIT_EPSILON = 0.001;

export const IDENTITY_TRANSFORM_3D: Transform3D = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: { x: 1, y: 1, z: 1 }
};

const RESERVED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const ASSET_KINDS = new Set<Asset3DKind>(["mesh", "material", "texture"]);

function finite(name: string, value: unknown, min = -SPATIAL_3D_VALUE_MAX): string | null {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > SPATIAL_3D_VALUE_MAX) {
        return `${name} must be a finite number from ${min} to ${SPATIAL_3D_VALUE_MAX}`;
    }
    return null;
}

function vec3Error(name: string, value: unknown, min = -SPATIAL_3D_VALUE_MAX): string | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${name} must be {x, y, z}`;
    const v = value as Partial<Vec3>;
    return finite(`${name}.x`, v.x, min) ?? finite(`${name}.y`, v.y, min) ?? finite(`${name}.z`, v.z, min);
}

export function asset3DIdError(id: unknown): string | null {
    if (typeof id !== "string" || id.trim() === "") return "3D asset id must be a non-empty string";
    if (id.length > ASSET_3D_ID_MAX) return `3D asset id exceeds ${ASSET_3D_ID_MAX} characters`;
    if (RESERVED_KEYS.has(id)) return `3D asset id "${id}" is reserved`;
    return null;
}

export function asset3DSourceError(source: unknown): string | null {
    if (typeof source !== "string" || source.trim() === "") return "3D asset source must be a non-empty project-relative path";
    if (source.length > ASSET_3D_SOURCE_MAX) return `3D asset source exceeds ${ASSET_3D_SOURCE_MAX} characters`;
    const path = source.replace(/\\/g, "/");
    if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
        return "3D asset source must be project-relative";
    }
    if (path.split("/").some(part => part === "" || part === "." || part === "..")) {
        return "3D asset source must be a normalized project-relative path";
    }
    return null;
}

export function assets3DError(assets: unknown): string | null {
    if (assets === undefined) return null;
    if (!Array.isArray(assets)) return "assets3d must be an array or absent";
    if (assets.length > ASSETS_3D_MAX) return `assets3d exceeds ${ASSETS_3D_MAX} records`;
    const ids = new Set<string>();
    const recipes = new Map<string, string>();
    for (let i = 0; i < assets.length; i++) {
        const asset = assets[i] as Partial<Asset3D> | null;
        if (!asset || typeof asset !== "object" || Array.isArray(asset)) return `assets3d[${i}] must be an object`;
        const idErr = asset3DIdError(asset.id);
        if (idErr) return `assets3d[${i}] ${idErr}`;
        if (ids.has(asset.id!)) return `assets3d contains duplicate id "${asset.id}"`;
        ids.add(asset.id!);
        if (!ASSET_KINDS.has(asset.kind as Asset3DKind)) return `assets3d[${i}].kind must be mesh, material or texture`;
        const sourceErr = asset3DSourceError(asset.source);
        if (sourceErr) return `assets3d[${i}] ${sourceErr}`;
        const recipeError = importSettingsError(asset.kind!, asset.source!, asset.importSettings);
        if (recipeError) return `assets3d[${i}] ${recipeError}`;
        if (asset.kind !== "material") {
            const key = asset.kind + "/" + asset.source;
            const settings = importSettingsKey(asset.importSettings);
            if (recipes.has(key) && recipes.get(key) !== settings) {
                return `Use the same import settings for all records sharing ${asset.source}.`;
            }
            recipes.set(key, settings);
        }
        if (asset.name !== undefined && (typeof asset.name !== "string" || asset.name.trim() === "" || asset.name.length > ASSET_3D_ID_MAX)) {
            return `assets3d[${i}].name must be a non-empty string up to ${ASSET_3D_ID_MAX} characters or absent`;
        }
    }
    return null;
}

export function spatial3DError(spatial: unknown): string | null {
    if (spatial === undefined) return null;
    if (!spatial || typeof spatial !== "object" || Array.isArray(spatial)) return "spatial3d must be an object or absent";
    const s = spatial as Partial<Spatial3D>;
    if(s.blockoutCollision!==undefined&&(typeof s.blockoutCollision!=="boolean"||(!s.blockout&&!s.solidTree)))return "blockoutCollision requires a blockout or solid tree and a boolean value.";
    if(s.solidTree!==undefined){
        if(s.blockout||s.renderable||s.composition2d||s.collider)return "Solid tree, blockout, imported mesh, composition and explicit collider are mutually exclusive.";
        const error=solidTreeError(s.solidTree);if(error)return error;
    }
    if(s.blockout!==undefined){
        const error=blockoutError(s.blockout);if(error)return error;
        if(s.renderable||s.composition2d)return "Blockout, imported mesh and 2D composition are mutually exclusive.";
        if(s.collider)return "Blockout collision must be derived from its solid geometry.";
    }
    if (s.animation !== undefined) {
        const a = s.animation;
        if (!a || !Number.isInteger(a.clip) || a.clip < 0 || a.clip >= 256
            || (a.secondaryClip !== undefined && (!Number.isInteger(a.secondaryClip) || a.secondaryClip < 0 || a.secondaryClip >= 256))
            || (a.blend !== undefined && (!Number.isFinite(a.blend) || a.blend < 0 || a.blend > 1))
            || (a.speed !== undefined && (!Number.isFinite(a.speed) || a.speed <= 0 || a.speed > 10))
            || (a.fade !== undefined && (!Number.isFinite(a.fade) || a.fade <= 0 || a.fade > 1))
            || (a.loop !== undefined && typeof a.loop !== "boolean")) return "invalid 3D animation playback settings";
        if (!s.renderable) return "3D animation playback needs a mesh renderable";
    }
    if (!s.transform || typeof s.transform !== "object" || Array.isArray(s.transform)) return "spatial3d.transform must be an object";
    const transform = s.transform as Partial<Transform3D>;
    const positionErr = vec3Error("spatial3d.transform.position", transform.position);
    if (positionErr) return positionErr;
    const scaleErr = vec3Error("spatial3d.transform.scale", transform.scale);
    if (scaleErr) return scaleErr;
    const scale = transform.scale!;
    if (scale.x === 0 || scale.y === 0 || scale.z === 0) return "spatial3d.transform.scale components must be non-zero";
    const q = transform.rotation as Partial<Quaternion> | undefined;
    if (!q || typeof q !== "object" || Array.isArray(q)) return "spatial3d.transform.rotation must be {x, y, z, w}";
    const qErr = finite("spatial3d.transform.rotation.x", q.x) ?? finite("spatial3d.transform.rotation.y", q.y) ??
        finite("spatial3d.transform.rotation.z", q.z) ?? finite("spatial3d.transform.rotation.w", q.w);
    if (qErr) return qErr;
    const norm = Math.hypot(q.x!, q.y!, q.z!, q.w!);
    if (Math.abs(norm - 1) > QUATERNION_UNIT_EPSILON) return "spatial3d.transform.rotation must be a unit quaternion";

    if (s.camera !== undefined) {
        const c = s.camera as Partial<Camera3D>;
        if (!c || typeof c !== "object" || (c.kind !== "perspective" && c.kind !== "orthographic")) return "spatial3d.camera.kind must be perspective or orthographic";
        const nearErr = finite("spatial3d.camera.near", c.near, Number.MIN_VALUE);
        const farErr = finite("spatial3d.camera.far", c.far, Number.MIN_VALUE);
        if (nearErr ?? farErr) return nearErr ?? farErr;
        if (c.far! <= c.near!) return "spatial3d.camera.far must be greater than near";
        if (c.kind === "perspective") {
            if (typeof c.verticalFovDegrees !== "number" || !Number.isFinite(c.verticalFovDegrees) || c.verticalFovDegrees <= 0 || c.verticalFovDegrees >= 180) return "spatial3d.camera.verticalFovDegrees must be between 0 and 180";
        } else if (finite("spatial3d.camera.verticalSize", (c as { verticalSize?: unknown }).verticalSize, Number.MIN_VALUE)) {
            return "spatial3d.camera.verticalSize must be a positive finite number";
        }
    }

    if (s.light !== undefined) {
        const light = s.light as Partial<Light3D>;
        if (!light || typeof light !== "object" || (light.kind !== "directional" && light.kind !== "point")) return "spatial3d.light.kind must be directional or point";
        const colorErr = vec3Error("spatial3d.light.color", light.color, 0);
        if (colorErr) return colorErr;
        const intensityErr = finite("spatial3d.light.intensity", light.intensity, 0);
        if (intensityErr) return intensityErr;
        if (light.kind === "point" && finite("spatial3d.light.range", light.range, Number.MIN_VALUE)) return "spatial3d.light.range must be a positive finite number";
    }

    if (s.environment !== undefined) {
        const environment = s.environment as Partial<Environment3D>;
        if (!environment || typeof environment !== "object") return "spatial3d.environment must be an object";
        const assetErr = asset3DIdError(environment.textureAssetId);
        if (assetErr) return `spatial3d.environment ${assetErr}`;
        const intensityErr = finite("spatial3d.environment.intensity", environment.intensity, 0);
        if (intensityErr) return intensityErr;
        const rotationErr = finite("spatial3d.environment.rotationDegrees", environment.rotationDegrees);
        if (rotationErr) return rotationErr;
    }

    if (s.composition2d !== undefined) {
        const composition = s.composition2d as Partial<Composition2DIn3D>;
        if (!composition || typeof composition !== "object"
            || (composition.mode !== "plane" && composition.mode !== "billboard")) {
            return "spatial3d.composition2d.mode must be plane or billboard";
        }
        const scaleErr = finite("spatial3d.composition2d.pixelsPerUnit", composition.pixelsPerUnit,
            Number.MIN_VALUE);
        if (scaleErr) return scaleErr;
        if (typeof composition.lit !== "boolean") return "spatial3d.composition2d.lit must be a boolean";
        if (s.renderable !== undefined) return "spatial3d.composition2d and renderable are mutually exclusive";
    }

    if (s.renderable !== undefined) {
        const renderable = s.renderable as Partial<Renderable3D>;
        if (!renderable || typeof renderable !== "object") return "spatial3d.renderable must be an object";
        const meshErr = asset3DIdError(renderable.meshAssetId);
        if (meshErr) return `spatial3d.renderable ${meshErr}`;
        if (renderable.materialAssetIds !== undefined) {
            if (!Array.isArray(renderable.materialAssetIds) || renderable.materialAssetIds.length > MATERIAL_SLOTS_MAX) return `spatial3d.renderable.materialAssetIds must contain at most ${MATERIAL_SLOTS_MAX} ids`;
            for (const id of renderable.materialAssetIds) {
                const idErr = asset3DIdError(id);
                if (idErr) return `spatial3d.renderable material ${idErr}`;
            }
        }
    }

    if (s.fog !== undefined) { const err = fog3DError(s.fog); if (err) return err; }
    if (s.particles !== undefined) { const err = particles3DError(s.particles); if (err) return err; }
    if (s.lightString !== undefined) { const err = lightString3DError(s.lightString); if (err) return err; }

    if (s.collider !== undefined) {
        const collider = s.collider as Partial<Collider3D>;
        if (!collider || typeof collider !== "object" ||
            (collider.kind !== "box" && collider.kind !== "sphere" && collider.kind !== "convex" && collider.kind !== "compound" && collider.kind !== "bones"))
            return "spatial3d.collider.kind must be box, sphere, convex, compound or bones";
        if (collider.center !== undefined) {
            const centerErr = vec3Error("spatial3d.collider.center", collider.center);
            if (centerErr) return centerErr;
        }
        if (collider.kind === "bones") {
            if (!s.renderable) return "Per-bone collision requires an imported mesh.";
            const err = boneColliderError(collider, SPATIAL_3D_VALUE_MAX);
            if (err) return "spatial3d.collider " + err;
        } else if (collider.kind === "compound") {
            const partsErr = compoundMeshError(collider, SPATIAL_3D_VALUE_MAX);
            if (partsErr) return "spatial3d.collider " + partsErr;
        } else if (collider.kind === "convex") {
            const hullErr = convexMeshError(collider, SPATIAL_3D_VALUE_MAX);
            if (hullErr) return "spatial3d.collider " + hullErr;
        } else if (collider.kind === "box") {
            const extentsErr = vec3Error("spatial3d.collider.halfExtents", collider.halfExtents, Number.MIN_VALUE);
            if (extentsErr) return extentsErr;
        } else if (finite("spatial3d.collider.radius", (collider as { radius?: unknown }).radius, Number.MIN_VALUE)) {
            return "spatial3d.collider.radius must be a positive finite number";
        }
    }
    return null;
}
