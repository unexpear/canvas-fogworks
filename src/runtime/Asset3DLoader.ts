/**
 * @module Asset3DLoader
 * @description Host-independent read-only glTF/GLB, material texture and HDR hydration.
 * Decoded data is transient; readers own path confinement and byte limits.
 */

import { gltfMaterials, GltfImageSource, GltfJson, GltfTextureBinding, parseGlb, parseGltf } from "../core/import/Gltf";
import type { Material3D, MeshAsset3D } from "../renderer/Scene3D";
import { readGltfMotion } from "../core/import/GltfMotion";
import type { Asset3D } from "../core/document/Spatial3D";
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

export async function loadEnvironment3D(reader: Environment3DReader, folder: string,
                                        filePath: string): Promise<HdrEnvironmentImage> {
    return decodeRadianceHdr(bytes(await reader.readEnvironmentFile(folder, filePath)));
}

/**
 * Resolve each exact source once in this project load. Rendering reads the decoded
 * values without mutating them, so distinct authored ids can share the same buffers.
 * Keeping failures here too gives every affected id a diagnostic in document order.
 */
async function hydrateSources<T>(assets: readonly Asset3D[], load: (source: string) => Promise<T>) {
    const bySource = new Map<string, Promise<T>>();
    const decoded = new Map<string, T>();
    const failures: AssetFailure[] = [];
    for (const { id, source } of assets) {
        try {
            // Await each read before starting the next to bound peak decoding memory.
            let pending = bySource.get(source);
            if (!pending) {
                pending = load(source);
                bySource.set(source, pending);
            }
            decoded.set(id, await pending);
        } catch (cause) {
            failures.push({ assetId: id, source, error: cause instanceof Error ? cause : new Error(String(cause)) });
        }
    }
    return { decoded, failures };
}

export async function rehydrateEnvironments3D(reader: ProjectEnvironment3DReader, projectFilePath: string,
                                              assets: readonly Asset3D[]): Promise<RehydratedEnvironments3D> {
    const sources = assets.filter(asset => asset.kind === "texture" && /\.hdr$/i.test(asset.source));
    const { decoded: environments, failures } = await hydrateSources(sources, async source =>
        decodeRadianceHdr(bytes(await reader.readProjectEnvironmentFile(projectFilePath, source))));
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

export async function loadAsset3D(reader: Asset3DReader, folder: string, filePath: string): Promise<LoadedAsset3D> {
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
    const result = parseGltf(json, buffer);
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
            motion: readGltfMotion(json, buffer, result.instances),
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
    const { decoded: meshes, failures } = await hydrateSources(sources, async source =>
        (await loadAsset3D(projectReader, projectFilePath, source)).mesh);
    return { meshes, failures };
}
