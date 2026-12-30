/**
 * @module Asset3DImportWorkflow
 * @description Builds undoable editor Actions for imported 3D assets and environments.
 * Read-only hydration is shared with players through runtime/Asset3DLoader.
 */

import { ReadonlyDocument } from "../core/document/Document";
import { ASSET_3D_ID_MAX, Asset3D, AssetImportSettings, Collider3D, IDENTITY_TRANSFORM_3D } from "../core/document/Spatial3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import type { MeshInstance } from "../core/import/MeshData";
import type { GltfMotion } from "../core/import/GltfMotion";
import { meshImportTransform3D } from "../runtime/Asset3DLoader";
import { copySpatial3D } from "../renderer/Gizmo3D";
import { Action } from "../core/actions/Action";
import { SetAssets3DAction } from "../core/actions/SetAssets3DAction";
import { AddNodeAction } from "../core/actions/AddNodeAction";
import { SetSpatial3DAction } from "../core/actions/SetSpatial3DAction";

// Compatibility exports keep existing editor callers on the same loader implementation.
export { loadAsset3D, loadEnvironment3D, rehydrateAssets3D, rehydrateEnvironments3D } from "../runtime/Asset3DLoader";
export type { LoadedAsset3D, RehydratedAssets3D, RehydratedEnvironments3D } from "../runtime/Asset3DLoader";
export type { Asset3DReader, ProjectAsset3DReader, Environment3DReader, ProjectEnvironment3DReader } from "../runtime/ProjectReadHost";

export interface Asset3DImportPlan {
    actions: Action[];
    assetId: string;
    materialIds: string[];
    modelId: string;
    cameraId: string | null;
    importSettings?: AssetImportSettings;
}

export interface Environment3DImportPlan { actions: Action[]; assetId: string; nodeId: string; importSettings?: AssetImportSettings }

/** Repeated folder imports share the project's source settings, including after relinking. */
function sourceRecord(doc: ReadonlyDocument, id: string, kind: "mesh" | "texture", source: string, name: string): Asset3D {
    const settings = doc.assets3d?.find(asset => asset.kind === kind && asset.source === source)?.importSettings;
    return { id, kind, source, name, ...(settings && { importSettings: { ...settings } }) };
}

export function environment3DImportActions(doc: ReadonlyDocument, relative: string, name: string,
                                           newId: () => string): Environment3DImportPlan {
    const assetId = newId();
    const existing = [...doc.nodes.values()].find(node => node.spatial3d?.environment);
    const nodeId = existing?.id ?? newId();
    const asset = sourceRecord(doc, assetId, "texture", relative, name);
    // Changing the environment must preserve every other component on the same node.
    const spatial = copySpatial3D(existing?.spatial3d ?? { transform: IDENTITY_TRANSFORM_3D });
    spatial.environment = { intensity: 1, rotationDegrees: 0, ...spatial.environment, textureAssetId: assetId };
    const actions: Action[] = [new SetAssets3DAction(doc, [...(doc.assets3d ?? []) as Asset3D[], asset])];
    if (!existing) actions.push(new AddNodeAction(doc, "core.rectangle", 0, 0, 1, 1, "none", nodeId));
    actions.push(new SetSpatial3DAction(doc, nodeId, spatial));
    return { actions, assetId, nodeId, importSettings: asset.importSettings };
}


export function materialAssetSource(meshSource: string, slot: number): string {
    return `${meshSource}#material-${slot}`;
}

export function asset3DImportActions(
    doc: ReadonlyDocument, relative: string, name: string, newId: () => string,
    materials: readonly { name: string }[] = [],
    collision?: { kind: Collider3D["kind"]; sourceInstances: readonly MeshInstance[]; motion?: GltfMotion }
): Asset3DImportPlan {
    const assetId = newId(), modelId = newId();
    const asset = sourceRecord(doc, assetId, "mesh", relative, name);
    const materialAssets: Asset3D[] = materials.map((material, slot) => ({
        id: newId(), kind: "material", source: materialAssetSource(relative, slot),
        name: (material.name.trim() || `Material ${slot + 1}`).slice(0, ASSET_3D_ID_MAX)
    }));
    const materialIds = materialAssets.map(material => material.id);
    // The folder picker decodes source units before the project-relative path
    // and its saved import settings are known. Apply those settings exactly once.
    const collider = collision && fitMeshCollider3D(collision.sourceInstances, collision.kind, 0,
        meshImportTransform3D(asset.importSettings), undefined, collision.motion);
    const placed = placeModelActions(doc, assetId, materialIds, modelId, newId, collider);
    return {
        ...placed, assetId, materialIds, importSettings: asset.importSettings,
        actions: [new SetAssets3DAction(doc, [...(doc.assets3d ?? []), asset, ...materialAssets]), ...placed.actions]
    };
}

/** Both an import and another placement of a known mesh need a camera in an empty scene. */
export function placeModelActions(doc: ReadonlyDocument, assetId: string, materialIds: string[],
                                  modelId: string, newId: () => string, collider?: Collider3D) {
    const actions: Action[] = [
        new AddNodeAction(doc, "core.rectangle", 0, 0, 1, 1, "none", modelId),
        new SetSpatial3DAction(doc, modelId, {
            transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, scale: { x: 1, y: 1, z: 1 } },
            renderable: { meshAssetId: assetId, ...(materialIds.length ? { materialAssetIds: materialIds } : {}) },
            ...(collider && { collider })
        })
    ];
    let cameraId: string | null = null;
    if (![...doc.nodes.values()].some(n => n.spatial3d?.camera)) {
        cameraId = newId();
        actions.push(new AddNodeAction(doc, "core.rectangle", 0, 0, 1, 1, "none", cameraId));
        actions.push(new SetSpatial3DAction(doc, cameraId, {
            transform: { position: { x: 0, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, scale: { x: 1, y: 1, z: 1 } },
            camera: { kind: "perspective", near: 0.1, far: 1000, verticalFovDegrees: 60 }
        }));
    }
    return { actions, modelId, cameraId };
}
