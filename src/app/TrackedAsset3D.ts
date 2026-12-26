/**
 * @module TrackedAsset3D
 * @description Editor-only tracking of external resources read by the shared runtime model decoder.
 */
import { loadAsset3D, rehydrateAssets3D } from "../runtime/Asset3DLoader";

// Follow the decoder's actual reads, including the URI that failed. This covers
// both GLB textures and glTF buffers without another parser or serialized state.
const dependencies = new WeakMap<object, readonly string[]>();
export function assetSidecars(result?: object): readonly string[] {
    return (result && dependencies.get(result)) ?? [];
}

export const loadTrackedAsset3D: typeof loadAsset3D = async (reader, folder, file, settings) => {
    const paths = new Set<string>();
    const result = await loadAsset3D({
        read3DFile: (root, model) => reader.read3DFile(root, model),
        read3DSidecar: (root, model, uri) => {
            paths.add(uri);
            return reader.read3DSidecar(root, model, uri);
        }
    }, folder, file, settings);
    dependencies.set(result.mesh, [...paths]);
    return result;
};

export const rehydrateTrackedAssets3D: typeof rehydrateAssets3D = async (reader, project, assets) => {
    const paths = new Map<string, Set<string>>();
    const result = await rehydrateAssets3D({
        readProject3DFile: (path, model) => reader.readProject3DFile(path, model),
        readProject3DSidecar: (path, model, uri) => {
            if (!paths.has(model)) paths.set(model, new Set());
            paths.get(model)!.add(uri);
            return reader.readProject3DSidecar(path, model, uri);
        }
    }, project, assets);
    for (const { id, source } of assets) {
        const mesh = result.meshes.get(id);
        if (mesh && !dependencies.has(mesh)) dependencies.set(mesh, [...(paths.get(source) ?? [])]);
    }
    for (const { error, source } of result.failures) {
        if (!dependencies.has(error)) dependencies.set(error, [...(paths.get(source) ?? [])]);
    }
    return result;
};
