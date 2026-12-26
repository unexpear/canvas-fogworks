/**
 * @module ProjectAssetCache
 * @description Keeps transient mesh and environment data aligned with the current project and asset table across history edits.
 */
import { Asset3D, importSettingsKey } from "../core/document/Spatial3D";
import type { MeshAsset3D } from "../renderer/Scene3D";
import type { HdrEnvironmentImage } from "../renderer/HdrEnvironment";
import { assetSidecars, rehydrateTrackedAssets3D } from "./TrackedAsset3D";
import { rehydrateEnvironments3D } from "./Asset3DImportWorkflow";
import { CacheReader, sampleHydration } from "./AssetSourceStamps";
import type { AssetReload } from "./ProjectAssetIndex";

type ReadKey = Pick<Asset3D, "kind" | "source"> & { path: string; settings: string; sidecars?: readonly string[]; baseline?: string };

export class ProjectAssetCache {
    readonly meshes = new Map<string, MeshAsset3D>();
    readonly environments = new Map<string, HdrEnvironmentImage>();
    readonly failures = new Map<string, string>();
    private readonly keys = new Map<string, ReadKey>();

    constructor(private invalidate: (sourceOrId: string) => void) {}

    private drop(id: string) {
        const key = this.keys.get(id);
        if (key) this.invalidate(key.kind === "mesh" ? key.source : id);
        this.keys.delete(id);
        this.meshes.delete(id);
        this.environments.delete(id);
        this.failures.delete(id);
    }
    clear() {
        for (const id of this.keys.keys()) this.drop(id);
    }

    /** A stable identity for a completed read, including failures. Invalidated by every replacement. */
    observation(id: string) {
        const key = this.keys.get(id);
        return key?.sidecars ? key : undefined;
    }

    recordFailure(ids: string[], error: Error) {
        const attempted = assetSidecars(error);
        for (const id of ids) {
            const key = this.keys.get(id);
            if (key) key.sidecars = attempted.length ? attempted : key.sidecars ?? [];
            this.failures.set(id, error.message);
        }
    }

    install(path: string, payload: AssetReload) {
        for (const id of payload.ids) {
            this.drop(id);
            const sidecars = payload.kind === "mesh" ? assetSidecars(payload.mesh) : [];
            this.keys.set(id, { path, kind: payload.kind, source: payload.source, sidecars,
                settings: importSettingsKey(payload.importSettings), baseline: payload.baseline });
            if (payload.kind === "mesh") this.meshes.set(id, payload.mesh);
            else this.environments.set(id, payload.image);
        }
    }

    async sync(reader: CacheReader, path: string,
               assets: readonly Asset3D[], refresh: () => void) {
        const wanted = new Map(assets.filter(a => a.kind === "mesh" ||
            (a.kind === "texture" && /\.hdr$/i.test(a.source))).map(a => [a.id, a]));
        let changed = false;
        for (const [id, key] of this.keys) {
            const asset = wanted.get(id);
            if (!asset || path !== key.path || key.kind !== asset.kind || key.source !== asset.source ||
                key.settings !== importSettingsKey(asset.importSettings)) {
                this.drop(id);
                changed = true;
            }
        }
        if (changed) refresh();
        const pending = [...wanted.values()].filter(asset => !this.keys.has(asset.id));
        if (!pending.length) return;
        // Object identity distinguishes two successive reads even across A → B → A
        // relinks, explicit reimports, undo and reopening the same project path.
        const reads = new Map<string, ReadKey>();
        for (const { id, kind, source, importSettings } of pending) {
            const key = { path, kind, source, settings: importSettingsKey(importSettings) };
            this.keys.set(id, key);
            reads.set(id, key);
        }
        const current = (id: string) => this.keys.get(id) === reads.get(id);
        const sample = reader.projectSourceStamps
            ? await sampleHydration(reader, path, pending.map(asset => asset.source)) : undefined;
        if (!pending.some(asset => current(asset.id))) return;
        const input = sample?.reader ?? reader;
        const saveBaseline = (id: string) => {
            const key = reads.get(id)!;
            key.baseline = sample?.baseline(key.source);
        };
        const finish = <T extends object>(values: Map<string, T>, target: Map<string, T>, failures: { assetId: string; error: Error }[]) => {
            let installed = false;
            for (const [id, value] of values) if (current(id)) {
                saveBaseline(id);
                reads.get(id)!.sidecars = assetSidecars(value);
                target.set(id, value);
                installed = true;
            }
            for (const { assetId, error } of failures) if (current(assetId)) {
                saveBaseline(assetId);
                this.recordFailure([assetId], error);
                installed = true;
            }
            if (installed) refresh();
        };
        await Promise.all([
            rehydrateTrackedAssets3D(input, path, pending).then(({ meshes, failures }) => finish(meshes, this.meshes, failures)),
            rehydrateEnvironments3D(input, path, pending).then(({ environments, failures }) =>
                finish(environments, this.environments, failures))
        ]);
    }
}
