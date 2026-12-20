/**
 * @module ProjectAssetCache
 * @description Keeps transient mesh and environment data aligned with the current project and asset table across history edits.
 */
import type { Asset3D } from "../core/document/Spatial3D";
import type { MeshAsset3D } from "../renderer/Scene3D";
import type { HdrEnvironmentImage } from "../renderer/HdrEnvironment";
import { rehydrateAssets3D, rehydrateEnvironments3D } from "../runtime/Asset3DLoader";
import type { ProjectAsset3DReader, ProjectEnvironment3DReader } from "../runtime/ProjectReadHost";
import type { AssetReload } from "./ProjectAssetIndex";

type ReadKey = Pick<Asset3D, "kind" | "source"> & { path: string };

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

    install(path: string, payload: AssetReload) {
        for (const id of payload.ids) {
            this.drop(id);
            this.keys.set(id, { path, kind: payload.kind, source: payload.source });
            if (payload.kind === "mesh") this.meshes.set(id, payload.mesh);
            else this.environments.set(id, payload.image);
        }
    }

    async sync(reader: ProjectAsset3DReader & ProjectEnvironment3DReader, path: string,
               assets: readonly Asset3D[], refresh: () => void) {
        const wanted = new Map(assets.filter(a => a.kind === "mesh" ||
            (a.kind === "texture" && /\.hdr$/i.test(a.source))).map(a => [a.id, a]));
        let changed = false;
        for (const [id, key] of this.keys) {
            const asset = wanted.get(id);
            if (!asset || path !== key.path || key.kind !== asset.kind || key.source !== asset.source) {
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
        for (const { id, kind, source } of pending) {
            const key = { path, kind, source };
            this.keys.set(id, key);
            reads.set(id, key);
        }
        const current = (id: string) => this.keys.get(id) === reads.get(id);
        const finish = <T>(values: Map<string, T>, target: Map<string, T>, failures: { assetId: string; error: Error }[]) => {
            let installed = false;
            for (const [id, value] of values) if (current(id)) { target.set(id, value); installed = true; }
            for (const { assetId, error } of failures) if (current(assetId)) {
                this.failures.set(assetId, error.message);
                installed = true;
            }
            if (installed) refresh();
        };
        await Promise.all([
            rehydrateAssets3D(reader, path, pending).then(({ meshes, failures }) => finish(meshes, this.meshes, failures)),
            rehydrateEnvironments3D(reader, path, pending).then(({ environments, failures }) =>
                finish(environments, this.environments, failures))
        ]);
    }
}
