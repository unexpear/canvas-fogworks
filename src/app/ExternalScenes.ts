/**
 * @module ExternalScenes
 * @description Confined, read-only scene links with change detection, history-safe refresh and project switch guards.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import type { ConflictChoices } from "../core/actions/ConflictReview";
import type { PrefabSource } from "../core/document/Prefabs";
import type { ElectronAPI } from "./ElectronAPI";
import { ImportSceneAction, SceneConflict, UnlinkSceneAction } from "./SceneTransfer";

type Reader = Pick<ElectronAPI, "pickProjectScene" | "projectSourceStamps" | "readProjectScene">;
type Guard = () => boolean;
interface Observation {
    path: string;
    stamp?: string;
    digest?: string;
    issue?: string;
    pending?: string;
    conflicts?: number;
    structure?: string;
}
interface SceneStatus {
    error: boolean;
    message: string;
    canKeep?: boolean;
    conflicts?: number;
}
type Decision = { digest: string; keep: true } | { digest: string; choices: ConflictChoices };
interface SceneOptions {
    dispatcher: ActionDispatcher;
    path: string | null;
    generation: number;
    enabled: boolean;
    isProjectCurrent?: Guard;
    refresh: () => void;
}
const stale = "The project or scene changed during the read. Try again.";
const reason = (error: unknown) => error instanceof Error ? error.message : "Could not read the linked scene.";

/**
 * One monitor per open project, including Save As. The last observed disk revision
 * lives outside undo history. After an undo the user can explicitly sync again,
 * or wait for the next change to the source. We never write to that file.
 */
export class ExternalSceneMonitor {
    private observations = new Map<string, Observation>();
    private polling = false;
    private manual = false;
    private epoch = 0;

    constructor(
        private dispatcher: ActionDispatcher, private api: Reader, private project: string,
        private current: Guard, private refresh: () => void
    ) {}

    cancelPending() { this.epoch++; }

    status(id: string): SceneStatus | undefined {
        const source = this.source(id), seen = this.observations.get(id);
        if (!source || !seen || seen.path !== source.path) return undefined;
        if (seen.issue) return { error: true, message: seen.issue, ...(seen.pending && { canKeep: true }),
            ...(seen.conflicts && { conflicts: seen.conflicts }) };
        if (source.digest !== seen.digest) {
            return { error: false, message: "Local snapshot retained. Choose Sync now to restore the latest file." };
        }
        return { error: false, message: seen.structure ? `Up to date · ${seen.structure}` : "Up to date" };
    }

    private source(id: string) {
        return this.dispatcher.getDocument().prefabs?.find(prefab => prefab.id === id)?.source;
    }

    private reportIssue(id: string, path: string, error: unknown, stamp?: string, pending?: string): boolean {
        // Keep the last successful digest even if a file briefly disappears
        // during a replace. Recovering the same bytes must still honor Undo.
        const previous = this.observations.get(id), issue = reason(error);
        const digest = previous?.path === path && previous.digest !== pending ? previous.digest : undefined;
        const conflicts = error instanceof SceneConflict ? error.rows.length : undefined;
        this.observations.set(id, { path, stamp, digest, issue, pending, conflicts });
        return previous?.path !== path || previous.issue !== issue || previous.pending !== pending || previous.conflicts !== conflicts;
    }

    private guard(active: Guard): Guard {
        const revision = this.dispatcher.getHistoryCheckpoint(), epoch = this.epoch;
        return () => epoch === this.epoch && active() && this.current()
            && this.dispatcher.getHistoryCheckpoint() === revision;
    }

    private async read(path: string, id: string | undefined, active: Guard, stamp?: string, decision?: Decision): Promise<string> {
        const current = this.guard(active);
        const previous = id ? this.source(id) : undefined;
        if (id && !previous || !current()) throw new Error(stale);
        let pending: string | undefined;
        try {
            const file = await this.api.readProjectScene(this.project, path);
            if (!current()) throw new Error(stale);
            if (decision && decision.digest !== file.digest) {
                throw new Error("The file changed after review. Sync again to check its latest version.");
            }
            pending = file.digest;
            stamp ??= file.stamp;
            const seen = id ? this.observations.get(id) : undefined;
            const observation = { path, stamp: file.stamp, digest: file.digest };
            // A metadata-only touch after Undo must not silently replay the revision.
            if (id && previous?.path === path && (decision && "keep" in decision || previous.digest === file.digest ||
                !this.manual && seen?.path === path && seen.digest === file.digest)) {
                this.observations.set(id, { ...observation, structure: seen?.digest === file.digest ? seen.structure : undefined });
                if (!seen || seen.issue || seen.digest !== file.digest) this.refresh();
                return id;
            }
            const source: PrefabSource = { path, digest: file.digest };
            const action = new ImportSceneAction(this.dispatcher.getDocument(), file.content, {
                source, ...(previous && id && { replace: { prefabId: id, previous } })
            }, decision && "choices" in decision ? decision.choices : {});
            if (!this.dispatcher.dispatchAction(action).success) {
                const message = action.error ?? "Scene update failed.";
                if (!action.conflicts.length) throw new Error(message);
                // Automatic checks retain only a count and digest. A manual review
                // re-reads the source and binds choices to this history revision.
                throw new SceneConflict(message, action.conflicts, async choices => {
                    if (!current()) throw new Error("The project changed after review. Review the scene again.");
                    return this.exclusive(() => this.read(path, id, active, undefined, { digest: source.digest, choices }));
                });
            }
            this.observations.set(action.prefabId, { ...observation, structure: action.structureSummary });
            this.refresh();
            return action.prefabId;
        } catch (error) {
            // A failed replacement picker must leave the original file's health intact.
            if (id && previous?.path === path && current() && this.reportIssue(id, path, error, stamp, pending)) this.refresh();
            throw error;
        }
    }

    /** Choose a file for a new linked prefab or replace an existing link. */
    async link(active: Guard, id?: string) {
        return this.exclusive(async () => {
            const current = this.guard(active);
            const path = await this.api.pickProjectScene(this.project);
            if (!path) return null;
            if (!current()) throw new Error(stale);
            return this.read(path, id, active);
        });
    }

    /** A manual sync retries a failed read or reapplies a deliberately undone update. */
    async sync(id: string, active: Guard) {
        return this.exclusive(async () => {
            const source = this.source(id);
            if (!source) throw new Error("Select a prefab linked to a file.");
            return this.read(source.path, id, active);
        });
    }

    /** Dismiss exactly this revision for this session. Manual Sync now can still apply it. */
    async keep(id: string, active: Guard) {
        return this.exclusive(async () => {
            const source = this.source(id), seen = this.observations.get(id);
            if (!source || !seen?.pending || source.path !== seen.path) throw new Error(stale);
            return this.read(source.path, id, active, undefined, { digest: seen.pending, keep: true });
        });
    }

    private async exclusive<T>(task: () => Promise<T>): Promise<T> {
        if (this.manual || !this.current()) throw new Error(stale);
        this.manual = true;
        this.cancelPending();
        try { return await task(); }
        finally { this.manual = false; }
    }

    async poll(idle: Guard = () => true) {
        if (!idle() || !this.current() || this.polling || this.manual) return;
        const links = (this.dispatcher.getDocument().prefabs ?? []).flatMap(({ id, source }) =>
            source ? [{ id, path: source.path }] : []);
        const retained = new Set(links.map(link => link.id));
        for (const id of this.observations.keys()) if (!retained.has(id)) this.observations.delete(id);
        if (!links.length) return;
        this.polling = true;
        try {
            const epoch = this.epoch;
            const active = () => epoch === this.epoch && idle() && this.current();
            const current = this.guard(active);
            let stamps: string[];
            try {
                stamps = await this.api.projectSourceStamps(this.project, links.map(link => link.path));
                if (stamps.length !== links.length) throw new Error("Incomplete scene file check.");
            } catch (error) {
                if (current()) {
                    let changed = false;
                    for (const { id, path } of links) changed = this.reportIssue(id, path, error) || changed;
                    if (changed) this.refresh();
                }
                return;
            }
            if (!current()) return;
            // Metadata checks cover the whole bounded table. Limit expensive parsing
            // and history writes per interval after reopening many changed scenes.
            let reads = 0;
            for (const [i, { id, path }] of links.entries()) {
                const seen = this.observations.get(id);
                if (seen?.path === path && seen.stamp === stamps[i]) continue;
                if (!active() || reads >= 4) break;
                if (this.source(id)?.path !== path) continue;
                reads++;
                const beforeRead = this.guard(active);
                try { await this.read(path, id, active, stamps[i]); }
                catch {
                    // Another file may still sync after a bad read. If the user edited
                    // or undid anything, the whole batch is stale, including later links.
                    if (!beforeRead()) break;
                }
            }
        } finally { this.polling = false; }
    }
}

export interface ExternalSceneControls {
    available: boolean;
    automatic: boolean;
    setAutomatic: (value: boolean) => void;
    problems: number;
    status: (id: string) => SceneStatus | undefined;
    link?: (active: Guard, id?: string) => Promise<string | null>;
    sync?: (id: string, active: Guard) => Promise<string>;
    keep?: (id: string, active: Guard) => Promise<string>;
    unlink: (id: string) => void;
}

export function useExternalScenes(options: SceneOptions): ExternalSceneControls {
    const { dispatcher, path, generation, enabled } = options;
    const [automatic, setAutomatic] = useState(true);
    const latest = useRef(options);
    latest.current = options;
    const mounted = useRef(false);
    const api = window.electronAPI;
    const available = !!api?.readProjectScene && !!api.pickProjectScene && !!api.projectSourceStamps;
    const monitor = useMemo(() => {
        if (!api || !available || !path) return undefined;
        return new ExternalSceneMonitor(dispatcher, api, path,
            () => mounted.current && latest.current.path === path && latest.current.generation === generation
                && latest.current.enabled && (latest.current.isProjectCurrent?.() ?? true),
            () => latest.current.refresh());
    }, [api, available, dispatcher, path, generation]);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; monitor?.cancelPending(); };
    }, [monitor]);
    useEffect(() => {
        if (!monitor) return;
        if (!enabled || !automatic) {
            monitor.cancelPending();
            return;
        }
        // A drag or a text draft can precede the first history revision. Defer
        // polling and recheck these conditions after each asynchronous read so
        // a refresh cannot interrupt a coalesced edit or reset a focused field.
        const pointers = new Set<number>();
        const press = (event: PointerEvent) => pointers.add(event.pointerId);
        const release = (event: PointerEvent) => pointers.delete(event.pointerId);
        const clear = () => pointers.clear();
        const idle = () => !pointers.size && !document.querySelector("[data-conflict-review]") && !document.activeElement?.closest(
            'textarea,[contenteditable="true"],input:not([type="checkbox"],[type="radio"],[type="range"],[type="button"])'
        );
        const poll = () => void monitor.poll(idle);
        window.addEventListener("pointerdown", press, true);
        window.addEventListener("pointerup", release, true);
        window.addEventListener("pointercancel", release, true);
        window.addEventListener("blur", clear);
        poll();
        const timer = window.setInterval(poll, 2500);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("pointerdown", press, true);
            window.removeEventListener("pointerup", release, true);
            window.removeEventListener("pointercancel", release, true);
            window.removeEventListener("blur", clear);
            monitor.cancelPending();
        };
    }, [monitor, enabled, automatic]);

    return {
        available, automatic, setAutomatic,
        problems: (dispatcher.getDocument().prefabs ?? []).filter(p => p.source && monitor?.status(p.id)?.error).length,
        status: id => monitor?.status(id),
        link: monitor && enabled ? (active, id) => monitor.link(active, id) : undefined,
        sync: monitor && enabled ? (id, active) => monitor.sync(id, active) : undefined,
        keep: monitor && enabled ? (id, active) => monitor.keep(id, active) : undefined,
        unlink: id => {
            if (!enabled || !(latest.current.isProjectCurrent?.() ?? true) ||
                !dispatcher.dispatchAction(new UnlinkSceneAction(dispatcher.getDocument(), id)).success) {
                throw new Error("Unable to unlink this source. Select a linked scene and try again.");
            }
            options.refresh();
        }
    };
}
