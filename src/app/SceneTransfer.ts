/**
 * @module SceneTransfer
 * @description Moves one self-contained hierarchy between a project's prefab library and a normal .vde file.
 */
import { Action } from "../core/actions/Action";
import { checkSpawnPlacements, snapshotPrefabNodes } from "../core/actions/PrefabAction";
import { planPrefabUpdate } from "../core/actions/PrefabStructure";
import { applyMutationsToDocument } from "../core/actions/applyMutations";
import { ActionPayload, documentDeltaKey, MutationResult, NodeDelta } from "../core/actions/types";
import { captureActorBehaviors } from "../core/document/ActorBehaviors";
import { FunctionSource } from "../core/document/BehaviorFunctions";
import { createEmptyDocument, DeepReadonly, ProjectDocument, ReadonlyDocument } from "../core/document/Document";
import { validateDocumentIntegrity } from "../core/document/Integrity";
import { StateDefinition } from "../core/document/Node";
import { PREFAB_NAME_LIMIT, PrefabSource, ProjectPrefab } from "../core/document/Prefabs";
import { assertProjectSize } from "../core/document/projectSize";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import type { Asset3D } from "../core/document/Spatial3D";
import { isTokenRef } from "../core/document/Variables";
import { gameAssetOwners } from "../core/export/GameAssets3D";
import { generateUUID } from "../core/ids/UUID";

function embeddedImage(src?: string | null): void {
    if (src && !/^data:image\//i.test(src)) {
        throw new Error("Scene transfer needs embedded 2D images. Open the source project in the desktop editor and save it with images embedded.");
    }
}

/** Check image and slot bindings at every authored state, then follow both modes of token aliases. */
function stateDependencies(doc: ReadonlyDocument, reference: (id: string) => void): ReadonlyDocument["variables"] {
    const pending = new Set<string>();
    const visit = (value: unknown) => {
        if (isTokenRef(value)) pending.add(value.slice(1));
        else if (value && typeof value === "object") Object.values(value).forEach(visit);
    };
    const state = (value: DeepReadonly<StateDefinition>) => {
        visit(value.style);
        embeddedImage(value.src);
        Object.values(value.slotContent ?? {}).forEach(reference);
    };
    for (const node of doc.nodes.values()) {
        state(node);
        Object.values(node.states ?? {}).forEach(state);
        Object.values(node.overrides ?? {}).forEach(state);
        node.track?.forEach(frame => state(frame.values));
        for (const channel of Object.values(node.channels ?? {})) channel.forEach(frame => state(frame.values));
    }
    // Set iteration visits aliases added during traversal and naturally terminates cycles.
    for (const key of pending) {
        if (!Object.prototype.hasOwnProperty.call(doc.variables, key)) throw new Error(`Missing design token "$${key}".`);
        visit(doc.variables[key]);
    }
    return Object.fromEntries([...pending].map(key => [key, doc.variables[key]]));
}

/** Build a fresh document so unrelated project tables, level settings and instance links never travel. */
function portableScene(doc: ReadonlyDocument, name: string): ReadonlyDocument {
    if (doc.rootNodeUuids.length !== 1) throw new Error("Choose a .vde scene with exactly one root. Group the scene under one parent first.");
    const rootId = doc.rootNodeUuids[0];
    const actor = captureActorBehaviors(doc, rootId);
    if (actor.nodeIds.length !== doc.nodes.size) throw new Error("All scene nodes must belong to its root.");
    // Apply the same spawn binding rules as capturing a live hierarchy. In particular,
    // a shared graph spawning a child must be local before it enters the destination.
    const templates = snapshotPrefabNodes(doc, {
        rootId, nodeIds: actor.nodeIds.map(nodeId => ({ nodeId, templateId: nodeId }))
    });
    const reference = (id: string | undefined) => {
        if (id !== undefined && !doc.nodes.has(id)) throw new Error(`Scene references external node "${id}". Include it under the same root before transferring.`);
    };
    const behaviors = new Set<string>(), tilesets = new Set<string>(), clips = new Set<string>();
    let animated = false;
    for (const node of templates) {
        reference(node.componentId);
        reference(node.animation?.driver);
        reference(node.entity?.respawnAt);
        reference(node.entity?.warpsTo);
        reference(node.userData?.["vde.warpsTo"]?.value.trim() || undefined);
        for (const point of node.mesh?.points ?? []) point.bones?.forEach(bone => reference(bone.node));
        for (const key of Object.keys(node.overrides ?? {})) key.split("::").forEach(reference);
        for (const interaction of node.interactions ?? []) interaction.target?.split("::").forEach(reference);
        if (node.entity?.transitionTo) throw new Error("A scene cannot include a transition to another level file. Remove the transition before transferring.");
        for (const { action } of node.entity?.rules ?? []) if (action.kind === "spawn") reference(action.templateId);
        if (node.entity?.behaviorAssetId) behaviors.add(node.entity.behaviorAssetId);
        if (node.tilemap) tilesets.add(node.tilemap.tilesetId);
        for (const state of node.animation?.states ?? []) clips.add(state.clip);
        if (node.track?.length || node.animation || Object.keys(node.channels ?? {}).length) animated = true;
    }
    const variables = new Set<string>();
    const source = (value: FunctionSource) => {
        if (value.kind === "variable") variables.add(`${value.scope}/${value.id}`);
    };
    for (const graph of [...actor.graphs.values(), ...actor.functions]) {
        for (const node of graph.nodes) {
            if (node.kind === "action" && node.action.kind === "spawn") reference(node.action.templateId);
            if (node.kind === "assign") variables.add(`${node.scope}/${node.variable}`);
            if (node.kind === "assign" || node.kind === "local") source(node.value);
            if (node.kind === "compare") { source(node.left); source(node.right); }
            if (node.kind === "call") {
                node.inputs.forEach(input => source(input.value));
                node.outputs.forEach(output => source(output.target));
            }
            if (node.kind === "return") node.values.forEach(output => source(output.value));
        }
    }
    const owners = gameAssetOwners(doc);
    const assets3d = doc.assets3d?.filter(asset => owners.has(asset.id));
    const models = new Set(assets3d?.filter(asset => asset.kind === "mesh").map(asset => asset.source));
    for (const asset of assets3d ?? []) {
        if (asset.kind === "material" && !models.has(asset.source.replace(/#material-\d+$/, ""))) {
            throw new Error(`Material "${asset.id}" needs its source model in the scene's asset table.`);
        }
    }
    const usedTilesets = doc.tilesets?.filter(set => tilesets.has(set.id));
    if ((usedTilesets?.length ?? 0) !== tilesets.size) throw new Error("A scene tilemap needs a missing tileset.");
    for (const set of usedTilesets ?? []) {
        embeddedImage(set.src);
        set.tiles.forEach(tile => embeddedImage(tile.src));
    }
    const usedClips = doc.clips?.filter(clip => clips.has(clip.name));
    if ((usedClips?.length ?? 0) !== clips.size) throw new Error("A scene animation references a missing clip.");
    const scene = createEmptyDocument();
    scene.metadata.project_name = name;
    const result: ReadonlyDocument = {
        ...scene, nodes: new Map(templates.map(node => [node.id, node])), rootNodeUuids: [rootId],
        variables: stateDependencies(doc, reference), activeTheme: doc.activeTheme,
        ...(animated && doc.timeline && { timeline: doc.timeline }),
        ...(usedClips?.length && { clips: usedClips }),
        ...(usedTilesets?.length && { tilesets: usedTilesets }),
        ...(assets3d?.length && { assets3d }),
        ...(behaviors.size && { behaviorAssets: doc.behaviorAssets?.filter(asset => behaviors.has(asset.id)) }),
        ...(variables.size && { gameplayVariables: doc.gameplayVariables?.filter(v => variables.has(`${v.scope}/${v.id}`)) }),
        ...(actor.functions.length && { behaviorFunctions: actor.functions })
    };
    validateDocumentIntegrity(result);
    return result;
}

export function exportPrefabScene(doc: ReadonlyDocument, prefabId: string): string {
    const prefab = doc.prefabs?.find(item => item.id === prefabId);
    if (!prefab) throw new Error("Select an existing prefab to export.");
    const scene = portableScene({
        ...doc, nodes: new Map(prefab.nodes.map(node => [node.id, node])),
        rootNodeUuids: [prefab.rootId], prefabs: undefined
    }, prefab.name);
    const content = serializeDocument(scene);
    assertProjectSize(content);
    return content;
}

// Object property order can change in hand-edited files. Array order remains meaningful.
function canonical(value: unknown): string {
    return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function merge<T>(label: string, existing: readonly T[] = [], incoming: readonly T[] = [], key: (item: T) => string): T[] | undefined {
    const records = new Map(existing.map(item => [key(item), item]));
    for (const item of incoming) {
        const id = key(item);
        if (!records.has(id)) records.set(id, item);
        else if (canonical(records.get(id)) !== canonical(item)) {
            throw new Error(`Conflicting ${label} "${id}". Rename it in the source scene or match the project definition before importing.`);
        }
    }
    return records.size === existing.length ? undefined : [...records.values()];
}

/** An import recipe belongs to the host's source, including newly introduced aliases.
 * A new source brings its own recipe. Other dependency conflicts remain explicit. */
function mergeSceneAssets(existing: Asset3D[] = [], incoming: Asset3D[] = []) {
    const key = (asset: Asset3D) => `${asset.kind}/${asset.source}`;
    const sources = new Map(existing.map(asset => [key(asset), asset]));
    const assets = incoming.map(asset => {
        const match = sources.get(key(asset));
        if (!match || asset.kind === "material") return asset;
        const result = { ...asset };
        if (match.importSettings) result.importSettings = { ...match.importSettings };
        else delete result.importSettings;
        return result;
    });
    return merge("3D asset", existing, assets, asset => asset.id);
}

function uniqueName(doc: ReadonlyDocument, name: string): string {
    const names = new Set(doc.prefabs?.map(item => item.name));
    const base = name.trim().slice(0, PREFAB_NAME_LIMIT) || "Imported scene";
    let candidate = base;
    for (let i = 2; names.has(candidate); i++) {
        const suffix = ` (${i})`;
        candidate = base.slice(0, PREFAB_NAME_LIMIT - suffix.length) + suffix;
    }
    return candidate;
}

interface SceneLink {
    source: PrefabSource;
    /** Match the previous source before updating or changing its path. */
    replace?: { prefabId: string; previous: PrefabSource };
}

/** Count changes in the source once, regardless of how many copies a project contains. */
function describeStructure(previous: ProjectPrefab, scene: ProjectDocument): string {
    if (previous.rootId !== scene.rootNodeUuids[0]) {
        throw new Error(`The linked scene needs its original root “${previous.rootId}”. Restore that ID or import the new scene separately.`);
    }
    let removed = 0, moved = 0, reordered = 0;
    for (const old of previous.nodes) {
        const node = scene.nodes.get(old.id);
        if (!node) { removed++; continue; }
        if (node.type !== old.type) {
            throw new Error(`Node “${old.id}” changed type. Restore its original type or import the new scene separately.`);
        }
        if (node.id === previous.rootId && !!old.spatial3d !== !!node.spatial3d) {
            throw new Error("The linked scene root changed between 2D and 3D. Import it as a new prefab to keep existing placements.");
        }
        if ((old.parent ?? null) !== (node.parent ?? null)) moved++;
        // Inserting, removing or reparenting a sibling alone leaves the order of survivors intact.
        const retained = old.children.filter(id => scene.nodes.get(id)?.parent === node.id);
        const survivors = new Set(retained);
        if (node.children.filter(id => survivors.has(id)).some((id, i) => id !== retained[i])) reordered++;
    }
    const added = scene.nodes.size - previous.nodes.length + removed;
    return [added && `${added} added`, removed && `${removed} removed`, moved && `${moved} reparented`,
        reordered && `${reordered} child list${reordered === 1 ? "" : "s"} reordered`].filter(Boolean).join(" · ");
}

/** Stages the full merge before dispatch. A conflict or a size limit leaves all tables and history intact. */
export class ImportSceneAction extends Action {
    readonly prefabId: string;
    private readonly link?: SceneLink;
    private readonly scene: ProjectDocument;
    private readonly ids: string[] = [];
    private prepared?: MutationResult;
    private structure = "";
    error?: string;

    constructor(doc: ReadonlyDocument, content: string, link?: SceneLink) {
        super(doc);
        this.prefabId = link?.replace?.prefabId ?? generateUUID();
        if (link) this.link = { source: { ...link.source }, ...(link.replace && {
            replace: { prefabId: link.replace.prefabId, previous: { ...link.replace.previous } }
        }) };
        assertProjectSize(content);
        const file = deserializeDocument(content);
        const scene = portableScene(file, file.metadata.project_name || file.nodes.get(file.rootNodeUuids[0])?.name || "Imported scene");
        this.scene = deserializeDocument(serializeDocument(scene));
        if (link && this.scene.assets3d) {
            // A linked source can live below the host project's directory. Keep
            // material selectors and mesh paths in the same rebased namespace.
            const folder = link.source.path.slice(0, link.source.path.lastIndexOf("/") + 1);
            for (const asset of this.scene.assets3d) asset.source = folder + asset.source.replace(/\\/g, "/");
        }
    }

    get hasRelativeAssets(): boolean { return !!this.scene.assets3d?.length; }
    get structureSummary(): string { return this.structure; }

    private plan(): MutationResult {
        const host = deserializeDocument(serializeDocument(this.document));
        const scene = this.scene;
        const library = host.prefabs ?? [];
        const source = this.link?.source;
        if (source && library.some(item => item.id !== this.prefabId && item.source?.path === source.path)) {
            throw new Error("This file is already linked. Select its prefab to sync or place another instance.");
        }
        const previous = this.link?.replace?.previous;
        const target = library.find(item => item.id === this.prefabId);
        if (previous) {
            if (!target?.source || target.source.path !== previous.path || target.source.digest !== previous.digest) {
                throw new Error("The scene link changed during the read. Try again.");
            }
            this.structure = describeStructure(target, scene);
        }
        const deltas = new Map<string, NodeDelta>();
        const set = (delta: NodeDelta) => deltas.set(documentDeltaKey(delta.kind), delta);
        const byId = (item: { id: string }) => item.id;
        const assets3d = mergeSceneAssets(host.assets3d, scene.assets3d);
        const tilesets = merge("tileset", host.tilesets, scene.tilesets, byId);
        const behaviorAssets = merge("behavior asset", host.behaviorAssets, scene.behaviorAssets, byId);
        const behaviorFunctions = merge("behavior function", host.behaviorFunctions, scene.behaviorFunctions, byId);
        const gameplayVariables = merge("gameplay variable", host.gameplayVariables, scene.gameplayVariables, v => `${v.scope}/${v.id}`);
        const clips = merge("animation clip", host.clips, scene.clips, clip => clip.name);
        const tokens = merge("design token", Object.entries(host.variables), Object.entries(scene.variables), pair => pair[0]);
        if (assets3d) set({ kind: "assets3d", assets3d });
        if (tilesets) set({ kind: "tilesets", tilesets });
        if (behaviorAssets) set({ kind: "behaviorAssets", behaviorAssets });
        if (behaviorFunctions) set({ kind: "behaviorFunctions", behaviorFunctions });
        if (gameplayVariables) set({ kind: "gameplayVariables", gameplayVariables });
        if (clips) set({ kind: "clips", clips });
        if (tokens) set({ kind: "variables", variables: Object.fromEntries(tokens), activeTheme: host.activeTheme });
        if (scene.timeline) {
            if (!host.timeline) set({ kind: "timeline", timeline: scene.timeline });
            else if (scene.timeline.fps !== host.timeline.fps || scene.timeline.frames > host.timeline.frames) {
                throw new Error("The project timeline must match the scene FPS and cover its frame range.");
            }
        }
        const updatedNodeIds = new Set<string>();
        const nodes = [...scene.nodes.values()];
        if (previous && target && source) {
            let index = 0;
            const nextId = () => this.ids[index++] ??= generateUUID();
            const update = planPrefabUpdate(this.document, library, target.id, nodes, nextId);
            for (const [id, delta] of update.deltas) deltas.set(id, delta);
            for (const id of update.updatedNodeIds) updatedNodeIds.add(id);
            library.find(item => item.id === target.id)!.source = { ...source };
        } else {
            library.push({
                id: this.prefabId, name: uniqueName(host, scene.metadata.project_name), rootId: scene.rootNodeUuids[0],
                nodes, instances: [], ...(source && { source: { ...source } })
            });
        }
        set({ kind: "prefabs", prefabs: library });
        applyMutationsToDocument(host, deltas);
        validateDocumentIntegrity(host);
        if (previous) checkSpawnPlacements(this.document, host);
        assertProjectSize(serializeDocument(host));
        return { success: true, propertyDeltas: deltas, updatedNodeIds };
    }

    validate(): boolean {
        this.prepared = undefined;
        this.error = undefined;
        try {
            this.prepared = this.plan();
            return true;
        } catch (error) {
            this.error = error instanceof Error ? error.message : "Could not import scene.";
            return false;
        }
    }

    execute(): MutationResult {
        const result = this.prepared ?? this.plan();
        this.prepared = undefined;
        return result;
    }

    rebind(doc: ReadonlyDocument) {
        super.rebind(doc);
        this.prepared = undefined;
    }

    serialize(): ActionPayload {
        return { actionId: this.link?.replace ? "SyncSceneAction" : "ImportSceneAction",
            payload: { prefabId: this.prefabId, name: this.scene.metadata.project_name }, timestamp: Date.now() };
    }
}

/** Keep the latest snapshot and all instance bindings, dropping only the file link. */
export class UnlinkSceneAction extends Action {
    constructor(doc: ReadonlyDocument, private id: string) { super(doc); }
    validate() { return !!this.document.prefabs?.find(item => item.id === this.id)?.source; }
    execute(): MutationResult {
        if (!this.validate()) throw new Error("The prefab is no longer linked to a file.");
        const prefabs: ProjectPrefab[] = JSON.parse(JSON.stringify(this.document.prefabs));
        delete prefabs.find(item => item.id === this.id)!.source;
        return { success: true, propertyDeltas: new Map([[documentDeltaKey("prefabs"), { kind: "prefabs", prefabs }]]),
            updatedNodeIds: new Set() };
    }
    serialize(): ActionPayload {
        return { actionId: "UnlinkSceneAction", payload: { prefabId: this.id }, timestamp: Date.now() };
    }
}
