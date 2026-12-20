/**
 * @module GameAssets3D
 * @description Traces authored mesh, material and environment dependencies for a playable level.
 */
import type { ReadonlyDocument } from "../document/Document";
import type { Asset3DKind } from "../document/Spatial3D";

/** Include hidden and spawn-only nodes. Remember one owner for useful missing-file diagnostics. */
export function gameAssetOwners(doc: ReadonlyDocument): Map<string, string> {
    const records = new Map((doc.assets3d ?? []).map(asset => [asset.id, asset]));
    const owners = new Map<string, string>(), materialSources = new Map<string, string>();
    function use(id: string, kind: Asset3DKind, owner: string) {
        const asset = records.get(id);
        if (asset?.kind !== kind) throw new Error(`Node "${owner}" needs a ${kind} asset named "${id}".`);
        owners.set(id, owner);
        if (asset.kind === "material") materialSources.set(asset.source.replace(/#material-\d+$/, ""), owner);
    }
    for (const node of doc.nodes.values()) {
        const { renderable, environment } = node.spatial3d ?? {};
        if (renderable) {
            use(renderable.meshAssetId, "mesh", node.id);
            for (const id of renderable.materialAssetIds ?? []) use(id, "material", node.id);
        }
        if (environment) use(environment.textureAssetId, "texture", node.id);
    }
    // The renderer resolves a material slot via the model that originally supplied it.
    for (const asset of records.values()) {
        const owner = materialSources.get(asset.source);
        if (owner !== undefined && asset.kind === "mesh" && !owners.has(asset.id)) owners.set(asset.id, owner);
    }
    return owners;
}
