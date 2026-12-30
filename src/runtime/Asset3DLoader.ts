/**
 * @module Asset3DLoader
 * @description Host-independent read-only glTF/GLB, material texture and HDR hydration.
 * Decoded data is transient; readers own path confinement and byte limits.
 */

import { gltfMaterials, GltfImageSource, GltfJson, GltfTextureBinding, multiplyMat4, parseGlb, parseGltf } from "../core/import/Gltf";
import type { Material3D, MeshAsset3D } from "../renderer/Scene3D";
import { readGltfMotion } from "../core/import/GltfMotion";
import { prepareSkeletalLods } from "../core/import/SkeletalLod";
import { Asset3D, AssetImportSettings, importSettingsError, importSettingsKey } from "../core/document/Spatial3D";
import { decodeRadianceHdr, HdrEnvironmentImage } from "../renderer/HdrEnvironment";
import type { Asset3DReader, ProjectAsset3DReader, Environment3DReader, ProjectEnvironment3DReader } from "./ProjectReadHost";

export interface LoadedAsset3D {
    mesh: MeshAsset3D;
    materials: readonly { name: string }[];
    notes: string[];
}

type AssetFailure = { assetId: string; source: string; error: Error };

export interface RehydratedAssets3D {
    meshes: Map<string, MeshAsset3D>;
    failures: AssetFailure[];
}

export interface RehydratedEnvironments3D {
    environments: Map<string, HdrEnvironmentImage>;
    failures: AssetFailure[];
}

/** Each decode owns these linear pixels. Adjust them before the IBL cache sees the image. */
function environmentImage(payload: string, settings?: AssetImportSettings): HdrEnvironmentImage {
    const image = decodeRadianceHdr(bytes(payload));
    const { width, height, rgb } = image;
    if (settings?.exposureEV) {
        const gain = 2 ** settings.exposureEV;
        for (let i = 0; i < rgb.length; i++) {
            rgb[i] *= gain;
            if (!Number.isFinite(rgb[i])) throw new Error("HDR exposure exceeds the supported brightness. Reduce exposure.");
        }
    }
    if (settings?.flipHorizontal) {
        for (let y = 0; y < height; y++) for (let x = 0; x < Math.floor(width / 2); x++) {
            const left = (y * width + x) * 3, right = (y * width + width - 1 - x) * 3;
            for (let c = 0; c < 3; c++) {
                const value = rgb[left + c];
                rgb[left + c] = rgb[right + c];
                rgb[right + c] = value;
            }
        }
    }
    return image;
}

export async function loadEnvironment3D(reader: Environment3DReader, folder: string,
                                        filePath: string, settings?: AssetImportSettings): Promise<HdrEnvironmentImage> {
    const error = importSettingsError("texture", filePath, settings);
    if (error) throw new Error(error);
    return environmentImage(await reader.readEnvironmentFile(folder, filePath), settings);
}

/**
 * Resolve each exact source once in this project load. Rendering reads the decoded
 * values without mutating them, so distinct authored ids can share the same buffers.
 * Keeping failures here too gives every affected id a diagnostic in document order.
 */
async function hydrateSources<T>(assets: readonly Asset3D[], load: (source: string, settings?: AssetImportSettings) => Promise<T>) {
    const bySource = new Map<string, { key: string; pending: Promise<T> }>();
    const decoded = new Map<string, T>();
    const failures: AssetFailure[] = [];
    for (const { id, kind, source, importSettings } of assets) {
        try {
            const error = importSettingsError(kind, source, importSettings);
            if (error) throw new Error(error);
            const key = importSettingsKey(importSettings);
            // Await each read before starting the next to bound peak decoding memory.
            let entry = bySource.get(source);
            if (!entry) {
                entry = { key, pending: load(source, importSettings) };
                bySource.set(source, entry);
            } else if (entry.key !== key) throw new Error(`Conflicting import settings for ${source}.`);
            decoded.set(id, await entry.pending);
        } catch (cause) {
            failures.push({ assetId: id, source, error: cause instanceof Error ? cause : new Error(String(cause)) });
        }
    }
    return { decoded, failures };
}

export async function rehydrateEnvironments3D(reader: ProjectEnvironment3DReader, projectFilePath: string,
                                              assets: readonly Asset3D[]): Promise<RehydratedEnvironments3D> {
    const sources = assets.filter(asset => asset.kind === "texture" && /\.hdr$/i.test(asset.source));
    const { decoded: environments, failures } = await hydrateSources(sources, async (source, settings) =>
        environmentImage(await reader.readProjectEnvironmentFile(projectFilePath, source), settings));
    return { environments, failures };
}

function bytes(base64: string): Uint8Array {
    const native = Uint8Array as typeof Uint8Array & { fromBase64?(text: string): Uint8Array };
    if (native.fromBase64) return native.fromBase64(base64);
    const binary = atob(base64);
    const result = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) result[i] = binary.charCodeAt(i);
    return result;
}

function dataUri(uri: string): Uint8Array | null {
    const match = uri.match(/^data:[^,]*;base64,(.*)$/s);
    return match ? bytes(match[1]) : null;
}

function base64(data: Uint8Array): string {
    const native = data as Uint8Array & { toBase64?(): string };
    if (native.toBase64) return native.toBase64();
    let binary = "";
    for (let offset = 0; offset < data.length; offset += 0x8000) {
        binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function imageMime(source: GltfImageSource, data?: Uint8Array): string {
    if (source.mimeType?.startsWith("image/")) return source.mimeType;
    if (data && data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e
        && data[3] === 0x47 && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
        return "image/png";
    }
    if (data && data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
    if (source.kind === "uri") {
        if (/\.jpe?g(?:$|[?#])/i.test(source.uri)) return "image/jpeg";
        if (/\.webp(?:$|[?#])/i.test(source.uri)) return "image/webp";
    }
    return "image/png";
}

async function imageDataUrl(
    source: GltfImageSource, reader: Asset3DReader, folder: string, filePath: string,
    buffer: Uint8Array
): Promise<string | null> {
    if (source.kind === "buffer") {
        const end = source.offset + source.length;
        if (source.offset < 0 || end > buffer.length) return null;
        const image = buffer.subarray(source.offset, end);
        return `data:${imageMime(source, image)};base64,${base64(image)}`;
    }
    const payload = await reader.read3DSidecar(folder, filePath, source.uri);
    return `data:${imageMime(source)};base64,${payload}`;
}

/** Shared by normal hydration and collision fitting during a repeated folder import.
 * Right-handed Z-up to Y-up maps (x, y, z) to (x, z, -y). The scale acts on
 * the source hierarchy and leaves the authored placement unchanged. */
export function meshImportTransform3D(settings?: AssetImportSettings): number[] | undefined {
    const scale = settings?.unitScale ?? 1;
    return settings?.upAxis === "Z"
        ? [scale,0,0,0, 0,0,-scale,0, 0,scale,0,0, 0,0,0,1]
        : scale !== 1 ? [scale,0,0,0, 0,scale,0,0, 0,0,scale,0, 0,0,0,1] : undefined;
}

export async function loadAsset3D(reader: Asset3DReader, folder: string, filePath: string,
                                  settings?: AssetImportSettings): Promise<LoadedAsset3D> {
    const error = importSettingsError("mesh", filePath, settings);
    if (error) throw new Error(error);
    const source = bytes(await reader.read3DFile(folder, filePath));
    let json: GltfJson, buffer: Uint8Array;
    if (/\.glb$/i.test(filePath)) {
        const glb = parseGlb(source);
        json = glb.json; buffer = glb.bin ?? new Uint8Array();
    } else {
        let parsed: unknown;
        try { parsed = JSON.parse(new TextDecoder().decode(source)); }
        catch (error) { throw new Error(`Invalid glTF JSON: ${String(error)}`); }
        json = parsed as GltfJson;
        const uri = json.buffers?.[0]?.uri;
        if (!uri) buffer = new Uint8Array();
        else buffer = dataUri(uri) ?? bytes(await reader.read3DSidecar(folder, filePath, uri));
    }
    if (settings?.animations === false) json = { ...json, animations: [] };
    const result = parseGltf(json, buffer);
    const importTransform = meshImportTransform3D(settings);
    if (importTransform) for (const instance of result.instances) {
        instance.matrix = multiplyMat4(importTransform, instance.matrix);
        if (!instance.matrix.every(Number.isFinite)) throw new Error("Model import transform is not finite.");
    }
    const motion = readGltfMotion(json, buffer, result.instances);
    if (motion && importTransform) motion.importTransform = importTransform;
    const skeletalLods = motion && settings?.skeletalLods ? prepareSkeletalLods(motion, settings.skeletalLods, result.notes) : undefined;
    if (settings?.skeletalLods && !skeletalLods) result.notes.push("No skin could be reduced within the requested skeletal LOD settings.");
    const materials = gltfMaterials(json);
    const resolvedMaterials: Material3D[] = [];
    const imageCache = new Map<string, Promise<string | null>>();
    const resolveImage = (source: GltfImageSource | null): Promise<string | null> => {
        if (!source) return Promise.resolve(null);
        // Inline textures already are data URLs. Serializing one for every sampler
        // would copy the entire image just to look up the original string.
        if (source.kind === "uri" && /^data:/i.test(source.uri)) return Promise.resolve(source.uri);
        const key = JSON.stringify(source);
        let pending = imageCache.get(key);
        if (!pending) {
            pending = imageDataUrl(source, reader, folder, filePath, buffer);
            imageCache.set(key, pending);
        }
        return pending;
    };
    const resolveTexture = async (binding: GltfTextureBinding | null) => ({
        source: await resolveImage(binding?.image ?? null),
        info: binding ? { texCoord: binding.texCoord, sampler: binding.sampler, transform: binding.transform } : null
    });
    // Sequential avoids an unbounded image-read burst for material-heavy models.
    for (const material of materials) {
        const baseColor = await resolveTexture(material.baseColorTexture);
        const metallicRoughness = await resolveTexture(material.metallicRoughnessTexture);
        const normal = await resolveTexture(material.normalTexture);
        const emissive = await resolveTexture(material.emissiveTexture);
        resolvedMaterials.push({
            baseColor: material.baseColor,
            baseColorTexture: baseColor.source,
            baseColorTextureInfo: baseColor.info,
            metallicRoughnessTexture: metallicRoughness.source,
            metallicRoughnessTextureInfo: metallicRoughness.info,
            normalTexture: normal.source,
            normalTextureInfo: normal.info,
            normalScale: material.normalScale,
            emissiveTexture: emissive.source,
            emissiveTextureInfo: emissive.info,
            metallic: material.metallic,
            roughness: material.roughness,
            emissive: material.emissive,
            unlit: material.unlit,
            doubleSided: material.doubleSided,
            alphaMode: material.alphaMode === "MASK" || material.alphaMode === "BLEND" ? material.alphaMode : "OPAQUE",
            alphaCutoff: material.alphaCutoff
        });
    }
    return {
        mesh: {
            instances: result.instances,
            motion,
            ...(skeletalLods && { skeletalLods }),
            materialColors: materials.map(m => m.baseColor),
            materialUnlit: materials.map(m => m.unlit),
            materials: resolvedMaterials
        },
        materials: materials.map((material, slot) => ({ name: material.name?.trim() || `Material ${slot + 1}` })),
        notes: result.notes
    };
}

/** Reload persisted project-relative mesh sources without putting decoded arrays in the document. */
export async function rehydrateAssets3D(
    reader: ProjectAsset3DReader, projectFilePath: string, assets: readonly Asset3D[]
): Promise<RehydratedAssets3D> {
    const projectReader: Asset3DReader = {
        read3DFile: (_folder, source) => reader.readProject3DFile(projectFilePath, source),
        read3DSidecar: (_folder, modelSource, relative) =>
            reader.readProject3DSidecar(projectFilePath, modelSource, relative)
    };
    const sources = assets.filter(asset => asset.kind === "mesh");
    const { decoded: meshes, failures } = await hydrateSources(sources, async (source, settings) =>
        (await loadAsset3D(projectReader, projectFilePath, source, settings)).mesh);
    return { meshes, failures };
}
