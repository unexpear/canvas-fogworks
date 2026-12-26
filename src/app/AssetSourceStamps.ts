/**
 * @module AssetSourceStamps
 * @description Bounded metadata snapshots shared by initial project hydration and automatic reimport.
 */
import type { ProjectAsset3DReader, ProjectEnvironment3DReader } from "../runtime/ProjectReadHost";
import type { ElectronAPI } from "./ElectronAPI";

export const SOURCE_BATCH = 128;
type Probe = Pick<ElectronAPI, "projectSourceStamps">;
export type CacheReader = ProjectAsset3DReader & ProjectEnvironment3DReader & Partial<Probe>;

export async function probe(api: Probe, project: string, paths: string[], model?: string) {
    const result = await api.projectSourceStamps(project, paths, model);
    if (result.length !== paths.length) throw new Error("Incomplete asset file check.");
    return result;
}

export async function sourceStamps(api: Probe, project: string, paths: readonly string[], model?: string) {
    const stamps = new Map<string, string>();
    for (let i = 0; i < paths.length; i += SOURCE_BATCH) {
        const batch = paths.slice(i, i + SOURCE_BATCH);
        const result = await probe(api, project, batch, model);
        batch.forEach((uri, index) => stamps.set(uri, result[index]));
    }
    return stamps;
}

export function signature(root: string, stamps: Map<string, string>) {
    return JSON.stringify([root, ...stamps]);
}

/** A file edited after a warm-up read but before the first poll must still be reimported. */
export async function sampleHydration(reader: CacheReader, project: string, paths: string[]) {
    const { projectSourceStamps } = reader;
    if (!projectSourceStamps) return;
    const api = { projectSourceStamps };
    // Lack of metadata never blocks an otherwise valid project read.
    const roots = await sourceStamps(api, project, [...new Set(paths)]).catch(() => undefined);
    if (!roots) return;
    const dependencies = new Map<string, Map<string, string>>();
    const baseline = (source: string) => {
        const root = roots.get(source);
        return root && signature(root, dependencies.get(source) ?? new Map());
    };
    return {
        reader: {
            readProject3DFile: (path, model) => reader.readProject3DFile(path, model),
            readProjectEnvironmentFile: (path, hdr) => reader.readProjectEnvironmentFile(path, hdr),
            async readProject3DSidecar(path, model, uri) {
                const stamps = dependencies.get(model) ?? new Map<string, string>();
                dependencies.set(model, stamps);
                if (!stamps.has(uri)) {
                    try { stamps.set(uri, (await probe(api, path, [uri], model))[0]); }
                    catch { roots.delete(model); }
                }
                return reader.readProject3DSidecar(path, model, uri);
            }
        } satisfies CacheReader,
        baseline,
        async verify(source: string) {
            const before = baseline(source);
            if (!before) return;
            const sidecars = await sourceStamps(api, project, [...(dependencies.get(source)?.keys() ?? [])], source);
            const [stamp] = await probe(api, project, [source]);
            if (before !== signature(stamp, sidecars)) throw new Error("Source changed during import. Try again.");
            return before;
        }
    };
}
