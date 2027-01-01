/**
 * @module ProjectAssetIndex
 * @description Index scene and prefab dependencies, plan new placements and verify source changes before committing.
 */

import { DeepReadonly, ReadonlyDocument } from "../core/document/Document";
import type { Node } from "../core/document/Node";
import {
    Asset3D, AssetImportSettings, animationImportError, assets3DError, compactImportSettings, importSettingsError, MATERIAL_SLOTS_MAX
} from "../core/document/Spatial3D";
import type { HdrEnvironmentImage } from "../renderer/HdrEnvironment";
import type { MeshAsset3D } from "../renderer/Scene3D";
import { rehydrateTrackedAssets3D } from "./TrackedAsset3D";
import { CacheReader, sampleHydration } from "./AssetSourceStamps";
import { materialAssetSource, placeModelActions, rehydrateEnvironments3D } from "./Asset3DImportWorkflow";
import type { ElectronAPI } from "./ElectronAPI";

export type AssetReload = { importSettings?: AssetImportSettings; baseline?: string } & (
    | { kind: "mesh"; ids: string[]; source: string; mesh: MeshAsset3D }
    | { kind: "texture"; ids: string[]; source: string; image: HdrEnvironmentImage });

interface Owner { label: string; nodeId?: string }

export interface ProjectAsset {
    id: string;
    kind: Asset3D["kind"] | "image";
    name: string;
    source: string;
    importSettings?: AssetImportSettings;
    owners: Owner[];
    /** A dangling reference has owners but no editable record of the requested kind. */
    brokenReference?: boolean;
    error?: string;
    cached?: boolean;
    /** Material data is stored in the decoded source model. */
    donorId?: string;
}

function* projectNodes(doc: ReadonlyDocument) {
    for (const node of doc.nodes.values()) yield { node, prefab: undefined };
    for (const prefab of doc.prefabs ?? []) {
        for (const node of prefab.nodes) yield { node, prefab };
    }
}

const MATERIAL_SLOT = /#material-(\d+)$/;

/** Index direct users as well as meshes needed solely for a material assigned to another model. */
export function projectAssetIndex(doc: ReadonlyDocument, failures?: ReadonlyMap<string, string>,
                                  loaded?: ReadonlySet<string>): ProjectAsset[] {
    const records = doc.assets3d ?? [];
    const byId = new Map(records.map(record => [record.id, record]));
    const meshes = new Map<string, string[]>();
    const owners = new Map<string, Set<Owner>>();
    const images = new Map<string, Set<Owner>>();
    const donors = new Map<string, string[]>();
    const broken = new Map<string, ProjectAsset>();
    for (const asset of records) {
        owners.set(asset.id, new Set());
        if (asset.kind !== "mesh") continue;
        const group = meshes.get(asset.source) ?? [];
        group.push(asset.id);
        meshes.set(asset.source, group);
    }
    for (const asset of records) {
        if (asset.kind === "material") donors.set(asset.id, meshes.get(asset.source.replace(MATERIAL_SLOT, "")) ?? []);
    }

    function image(src: string | null | undefined, owner: Owner) {
        if (!src) return;
        const users = images.get(src) ?? new Set();
        users.add(owner);
        images.set(src, users);
    }
    function use(id: string, kind: Asset3D["kind"], owner: Owner) {
        // Preserve a mismatched record until the author repairs the binding.
        owners.get(id)?.add(owner);
        const record = byId.get(id);
        if (record?.kind === kind) return;
        const key = `${kind}/${id}`;
        const row: ProjectAsset = broken.get(key) ?? {
            id, kind, name: id, source: "", owners: [], brokenReference: true,
            error: record ? `Expected a ${kind} record but this ID belongs to a ${record.kind}.`
                : `Missing ${kind} record. Check the binding on the listed owners.`
        };
        if (row.owners[row.owners.length - 1] !== owner) row.owners.push(owner);
        broken.set(key, row);
    }
    for (const { node, prefab } of projectNodes(doc)) {
        const name = node.name || node.id;
        const owner = prefab ? { label: `Prefab · ${prefab.name} / ${name}` } : { label: name, nodeId: node.id };
        const { renderable, environment } = node.spatial3d ?? {};
        if (environment) use(environment.textureAssetId, "texture", owner);
        if (renderable) {
            use(renderable.meshAssetId, "mesh", owner);
            for (const id of renderable.materialAssetIds ?? []) {
                use(id, "material", owner);
                for (const donor of donors.get(id) ?? []) owners.get(donor)?.add(owner);
            }
        }
        image(node.src, owner);
        for (const state of Object.values(node.states ?? {})) image(state.src, owner);
        for (const override of Object.values(node.overrides ?? {})) image(override.src, owner);
        for (const frame of node.track ?? []) image(frame.values.src, owner);
        for (const track of Object.values(node.channels ?? {})) {
            for (const frame of track) image(frame.values.src, owner);
        }
    }
    for (const set of doc.tilesets ?? []) {
        const owner = { label: `Tileset · ${set.name}` };
        image(set.src, owner);
        for (const tile of set.tiles) image(tile.src, owner);
    }
    const rows = records.map((asset): ProjectAsset => {
        const group = donors.get(asset.id);
        const donorId = group?.find(id => loaded?.has(id)) ?? group?.[0];
        const cacheId = donorId ?? asset.id;
        return {
            ...asset, name: asset.name ?? asset.source.split(/[\\/]/).pop()!,
            owners: [...owners.get(asset.id)!], donorId, cached: loaded?.has(cacheId),
            error: group && !donorId ? "Missing source model for this material." : failures?.get(cacheId)
        };
    });
    for (const item of broken.values()) rows.push(item);
    let number = 0;
    for (const [source, users] of images) {
        const owners = [...users];
        rows.push({ id: String(++number), kind: "image", name: owners[0].label, source, owners });
    }
    return rows;
}

/** Unused records can be removed in a single table edit. Source files stay on disk. */
export function unusedAssetIds(rows: ProjectAsset[]): Set<string> {
    return new Set(rows.filter(row => row.kind !== "image" && !row.owners.length).map(row => row.id));
}

export function meshPlacementActions(doc: ReadonlyDocument, id: string, newId: () => string) {
    const asset = doc.assets3d?.find(record => record.id === id && record.kind === "mesh");
    if (!asset) throw new Error("Choose an existing mesh to place.");
    const slots = new Map(doc.assets3d!.filter(record => record.kind === "material").map(record => [record.source, record.id]));
    const materialIds: string[] = [];
    // A sparse catalog after cleanup must never shift later slots. The renderer uses the
    // model's own materials for unassigned slots.
    for (let slot = 0; slot < MATERIAL_SLOTS_MAX; slot++) {
        const material = slots.get(materialAssetSource(asset.source, slot));
        if (!material) break;
        materialIds.push(material);
    }
    return placeModelActions(doc, id, materialIds, newId(), newId);
}

function checkPlayback(node: DeepReadonly<Node>, mesh: MeshAsset3D): void {
    const { animation, renderable, collider } = node.spatial3d!;
    const clips = mesh.motion?.clips.length ?? 0;
    if (animation && (animation.clip >= clips || (animation.secondaryClip ?? 0) >= clips)) {
        throw new Error(`The model lacks an animation clip used by ${node.name || node.id}.`);
    }
    const recovery = collider?.kind === "bones" && collider.ragdoll?.getUp;
    if (recovery && recovery.clip !== undefined && (recovery.clip >= clips || (recovery.faceDownClip ?? 0) >= clips)) {
        throw new Error(`The model lacks a get-up clip used by ${node.name || node.id}.`);
    }
    if ((renderable?.materialAssetIds?.length ?? 0) > (mesh.materials?.length ?? 0)) {
        throw new Error(`The model lacks a material slot used by ${node.name || node.id}.`);
    }
}

type AssetReader = Pick<ElectronAPI, "project3DSource" | "projectEnvironmentSource"> & CacheReader;

export function sourceAssetIds(doc: ReadonlyDocument, asset: Pick<ProjectAsset, "kind" | "source">): string[] {
    return (doc.assets3d ?? []).filter(record => record.kind === asset.kind && record.source === asset.source)
        .map(record => record.id);
}

/**
 * Resolve the replacement through the same project-relative reader used on reopen, including
 * sidecars. All IDs sharing an exact source move together, including material slot records.
 * A plain reload updates the cache without creating an undo entry.
 */
export async function prepareAssetReload(
    doc: ReadonlyDocument, id: string, api: AssetReader, project: string, file?: string, settings?: AssetImportSettings
): Promise<{ reload: AssetReload; assets?: Asset3D[] }> {
    const records = doc.assets3d ?? [];
    const asset = records.find(record => record.id === id);
    if (!asset || asset.kind === "material") throw new Error("Choose a model or HDR environment.");
    const source = !file ? asset.source : asset.kind === "mesh"
        ? await api.project3DSource(project, file) : await api.projectEnvironmentSource(project, file);
    const ids = sourceAssetIds(doc, asset);
    const members = new Set(ids);
    const materials = asset.kind === "mesh" ? records.filter(record => record.kind === "material"
        && MATERIAL_SLOT.test(record.source) && record.source.replace(MATERIAL_SLOT, "") === asset.source) : [];
    const slots = new Map(materials.map(record => [record.id, record.source.slice(asset.source.length)]));
    let assets: Asset3D[] | undefined;
    if (source !== asset.source) {
        if (records.some(record => record.kind === asset.kind && record.source === source)) {
            throw new Error("That file belongs to a different asset group. Choose another source.");
        }
        assets = records.map(record => members.has(record.id) || slots.has(record.id)
            ? { ...record, source: source + (slots.get(record.id) ?? "") } : record);
        const error = assets3DError(assets);
        if (error) throw new Error(error);
    }
    if (settings !== undefined) {
        const invalid = importSettingsError(asset.kind, source, settings);
        if (invalid) throw new Error(invalid);
        const compact = compactImportSettings(settings);
        assets = (assets ?? records).map(record => {
            if (!members.has(record.id)) return record;
            const copy = { ...record };
            if (compact) copy.importSettings = { ...compact };
            else delete copy.importSettings;
            return copy;
        });
        const error = assets3DError(assets) ?? animationImportError(doc, assets);
        if (error) throw new Error(error);
    }
    const target = [assets?.find(record => record.id === id) ?? asset];
    // The automatic monitor samples separately. Verify manual changes before committing them.
    const sample = settings !== undefined || file ? await sampleHydration(api, project, [source]) : undefined;
    const reader = sample?.reader ?? api;
    const metadata = async () => {
        const recipe = target[0].importSettings ? { importSettings: target[0].importSettings } : {};
        const baseline = await sample?.verify(source);
        return baseline ? { ...recipe, baseline } : recipe;
    };
    if (asset.kind === "texture") {
        const result = await rehydrateEnvironments3D(reader, project, target);
        const image = result.environments.get(id);
        if (!image) throw result.failures[0]?.error ?? new Error("Choose a Radiance HDR file.");
        return { assets, reload: { kind: "texture", source, ids, image, ...await metadata() } };
    }
    const result = await rehydrateTrackedAssets3D(reader, project, target);
    const mesh = result.meshes.get(id);
    if (!mesh) throw result.failures[0]?.error ?? new Error("Unable to load model.");
    for (const record of materials) {
        if (Number(record.source.match(MATERIAL_SLOT)![1]) >= (mesh.materials?.length ?? 0)) {
            throw new Error(`The model lacks the material slot for ${record.name || record.source}.`);
        }
    }
    for (const { node } of projectNodes(doc)) {
        const meshId = node.spatial3d?.renderable?.meshAssetId;
        if (meshId && members.has(meshId)) checkPlayback(node, mesh);
    }
    return { assets, reload: { kind: "mesh", source, ids, mesh, ...await metadata() } };
}
