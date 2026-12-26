/**
 * @module AssetReimport
 * @description Desktop polling and stale-read protection for the editor's transient project asset cache.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { importSettingsKey } from "../core/document/Spatial3D";
import { probe, signature, sourceStamps, SOURCE_BATCH } from "./AssetSourceStamps";
import type { ElectronAPI } from "./ElectronAPI";
import type { ProjectAssetCache } from "./ProjectAssetCache";
import { prepareAssetReload } from "./ProjectAssetIndex";

type Reader = Pick<ElectronAPI, "projectSourceStamps" | "project3DSource" | "projectEnvironmentSource"
    | "readProject3DFile" | "readProject3DSidecar" | "readProjectEnvironmentFile">;
interface Options {
    dispatcher: ActionDispatcher;
    cache: ProjectAssetCache;
    project: string | null;
    generation: number;
    playing: boolean;
    refresh: () => void;
    isCurrent: () => boolean;
}

type Key = NonNullable<ReturnType<ProjectAssetCache["observation"]>>;
interface Group { source: string; ids: string[]; keys: Key[] }
interface Observation { signature: string; retry: boolean }
const INTERVAL_MS = 2000;

function sources({ dispatcher, cache, project }: Options): Group[] {
    const groups = new Map<string, Group>();
    for (const { id, kind, source, importSettings } of dispatcher.getDocument().assets3d ?? []) {
        if (kind !== "mesh" && !(kind === "texture" && /\.hdr$/i.test(source))) continue;
        const group = groups.get(source) ?? { source, ids: [], keys: [] };
        group.ids.push(id);
        const key = cache.observation(id);
        if (key && key.path === project && key.source === source && key.kind === kind &&
            key.settings === importSettingsKey(importSettings)) group.keys.push(key);
        groups.set(source, group);
    }
    // An initial load or relink for any alias takes priority over polling.
    return [...groups.values()].filter(group => group.ids.length === group.keys.length);
}

/** One monitor per opened project. Observations disappear with the cache entries they describe. */
export class AssetMonitor {
    private observations = new WeakMap<Key, Observation>();
    private polling = false;
    private manual = 0;
    private epoch = 0;
    private cursor = 0;

    beginManual() {
        this.epoch++;
        this.manual++;
        return () => { this.manual--; };
    }

    async check(options: Options, api: Reader, explicit = false): Promise<string | undefined> {
        const { dispatcher, project } = options;
        if (!project || this.polling || this.manual || options.playing || !options.isCurrent()) return;
        const epoch = this.epoch;
        const revision = dispatcher.getHistoryCheckpoint();
        const current = () => options.isCurrent() && epoch === this.epoch && revision === dispatcher.getHistoryCheckpoint();
        const list = sources(options);
        // Round-robin very large libraries. An explicit check scans every batch.
        if (explicit || this.cursor >= list.length) this.cursor = 0;
        const end = Math.min(list.length, this.cursor + (explicit ? list.length : SOURCE_BATCH));
        let loaded = 0, failed = 0;
        this.polling = true;
        try {
            while (this.cursor < end) {
                const batch = list.slice(this.cursor, Math.min(end, this.cursor + SOURCE_BATCH));
                const roots = await probe(api, project, batch.map(group => group.source));
                for (const [i, group] of batch.entries()) {
                    if (!current()) return;
                    const result = await this.update(options, api, group, roots[i], explicit, current);
                    if (result === "loaded") loaded++;
                    if (result === "failed") failed++;
                    this.cursor++;
                }
            }
        } finally {
            this.polling = false;
            if ((loaded || failed) && options.isCurrent()) options.refresh();
        }
        if (failed || loaded) return `Reimported ${loaded} ${loaded === 1 ? "source" : "sources"}. ${failed} failed.`;
        if (explicit) return "No source changes detected.";
    }

    private async update(options: Options, api: Reader, { source, ids, keys }: Group, root: string,
                         explicit: boolean, current: () => boolean) {
        const { cache, project, dispatcher } = options;
        const valid = () => current() && ids.every((id, index) => cache.observation(id) === keys[index]);
        if (!project || !valid()) return;
        const previous = this.observations.get(keys[0]);
        const stamps = await sourceStamps(api, project, keys[0].sidecars ?? [], source);
        if (!valid()) return;
        const observed = signature(root, stamps);
        const missing = root === "unavailable" || [...stamps.values()].includes("unavailable");
        const broken = ids.some(id => cache.failures.has(id));
        // A missing dependency, or a source restored before the first sample,
        // must be reconciled even though project hydration already tried to read it.
        if (!(explicit && broken)) {
            const unchanged = !keys[0].baseline || keys[0].baseline === observed;
            if (!previous && unchanged && missing === broken) {
                for (const key of keys) this.observations.set(key, { signature: observed, retry: false });
                return;
            }
            if (previous?.signature === observed && !previous.retry) return;
        }

        let payload, failure;
        try {
            if (root === "unavailable") throw new Error("Source unavailable. Restore it or relink the asset.");
            const reader: Reader = {
                ...api,
                // Include newly introduced dependencies in the stability check too.
                async readProject3DSidecar(path, model, uri) {
                    if (!stamps.has(uri)) stamps.set(uri, (await probe(api, path, [uri], model))[0]);
                    return api.readProject3DSidecar(path, model, uri);
                }
            };
            payload = (await prepareAssetReload(dispatcher.getDocument(), ids[0], reader, project)).reload;
        } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
        }
        if (!valid()) return;
        const after = await sourceStamps(api, project, [...stamps.keys()], source);
        const [latest] = await probe(api, project, [source]);
        if (!valid() || signature(latest, after) !== signature(root, stamps)) return;
        if (payload) cache.install(project, payload);
        else if (failure) cache.recordFailure(ids, failure);

        // Retire dependencies dropped by the latest model. Retry a stable decode
        // failure once in case the exporter was interrupted between two writes.
        const dependencies = cache.observation(ids[0])?.sidecars ?? [];
        const kept = new Map(dependencies.map(uri => [uri, after.get(uri)!]));
        const snapshot = signature(latest, kept);
        const retry = !!failure && !missing && previous?.signature !== snapshot;
        for (const id of ids) this.observations.set(cache.observation(id)!, { signature: snapshot, retry });
        return payload ? "loaded" : "failed";
    }
}

export interface AssetReimportControls {
    enabled: boolean;
    setEnabled: (enabled: boolean) => void;
    check: () => void;
    beginManual: () => () => void;
    status?: string;
}

export function useAssetReimport(options: Options): AssetReimportControls | undefined {
    const { project, generation, playing, cache } = options;
    const monitor = useMemo(() => new AssetMonitor(), [project, generation]);
    const latest = useRef(options);
    latest.current = options;
    const [enabled, setEnabled] = useState(true);
    const [last, setLast] = useState<{ monitor: AssetMonitor; status: string }>();
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    const available = project && api?.projectSourceStamps;
    const check = useRef<() => void>(() => {});
    // Establish a baseline promptly after asynchronous hydration or the first import.
    const ready = cache.meshes.size + cache.environments.size + cache.failures.size;
    useEffect(() => {
        if (!available || !api || playing) return;
        let cancelled = false, timer: ReturnType<typeof setTimeout>;
        const current = () => !cancelled && latest.current.project === project &&
            latest.current.generation === generation && latest.current.isCurrent();
        const poll = async (explicit = false) => {
            try {
                const status = await monitor.check({ ...latest.current, isCurrent: current }, api, explicit);
                if (status && current()) setLast({ monitor, status });
            } catch (error) {
                if (current()) setLast({ monitor, status: error instanceof Error ? error.message : String(error) });
            }
        };
        const repeat = async () => {
            await poll();
            if (!cancelled) timer = setTimeout(repeat, INTERVAL_MS);
        };
        check.current = () => { void poll(true); };
        if (enabled) void repeat();
        return () => {
            cancelled = true;
            clearTimeout(timer);
            check.current = () => {};
        };
    }, [monitor, project, generation, api, available, enabled, playing, ready]);
    if (!available) return;
    return { enabled, setEnabled, check: () => check.current(), beginManual: () => monitor.beginManual(),
        status: last?.monitor === monitor ? last.status : undefined };
}
