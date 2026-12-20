/**
 * @module PrefabAction
 * @description Undoable prefab capture, linked placement and atomic updates across ordinary scene nodes.
 */
import { Action } from "./Action";
import { ActionPayload, MutationResult, NodeDelta, documentDeltaKey } from "./types";
import { applyMutationsToDocument } from "./applyMutations";
import { ReadonlyDocument } from "../document/Document";
import { Node } from "../document/Node";
import { PrefabBinding, ProjectPrefab } from "../document/Prefabs";
import { findPrefabInstance, instanceBase, positionPrefabRoot, mergePrefabNode, prefabOverrides, PrefabOverride, retainPlacement, revertPrefabProperty } from "../document/PrefabInstances";
import { actorHierarchyIds, remapActorNode } from "../document/ActorHierarchy";
import { captureActorBehaviors } from "../document/ActorBehaviors";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { validateDocumentIntegrity } from "../document/Integrity";
import { IDENTITY_TRANSFORM_3D, Vec3 } from "../document/Spatial3D";
import { assertProjectSize } from "../document/projectSize";
import { generateUUID } from "../ids/UUID";

export type PrefabCommand =
    | { kind: "capture"; rootId: string; name: string }
    | { kind: "place"; id: string; offset: Vec3; parentId?: string | null }
    | { kind: "apply" | "detach"; id: string; rootId: string }
    | { kind: "revert"; id: string; rootId: string; field?: PrefabOverride }
    | { kind: "rename"; id: string; name: string }
    | { kind: "remove"; id: string };

export function snapshotPrefabNodes(doc: ReadonlyDocument, binding: PrefabBinding, previous?: ProjectPrefab): Node[] {
    const ids = new Map(binding.nodeIds.map(pair => [pair.nodeId, pair.templateId]));
    const reverse = new Map(binding.nodeIds.map(pair => [pair.templateId, pair.nodeId]));
    const spatial = binding.nodeIds.some(pair => doc.nodes.get(pair.nodeId)?.spatial3d);
    const old = new Map(previous?.nodes.map(node => [node.id, node]));
    const { graphs, functions } = captureActorBehaviors(doc, binding.rootId);
    for (const fn of functions) {
        if (fn.nodes.some(n => n.kind === "action" && n.action.kind === "spawn" && ids.has(n.action.templateId))) {
            throw new Error(`Function “${fn.name}” spawns a child of this prefab. Move that spawn to the actor’s graph or use an independent copy.`);
        }
    }
    return binding.nodeIds.map(({ nodeId, templateId }) => {
        const live = doc.nodes.get(nodeId)!;
        const root = nodeId === binding.rootId;
        const graph = graphs.get(nodeId);
        // A shared graph with an internal spawn cannot remain global. Bind its local
        // targets in the snapshot. Unrelated shared graphs keep their project IDs.
        let source = live;
        if (live.entity?.behaviorAssetId && graph?.nodes.some(n => n.kind === "action" &&
            n.action.kind === "spawn" && ids.has(n.action.templateId))) {
            const entity = { ...live.entity, behavior: graph };
            delete entity.behaviorAssetId;
            source = { ...live, entity };
        }
        const node = remapActorNode(source, ids, root ? null : ids.get(live.parent!)!);
        if (previous) {
            // An external target can spell the same ID as an internal template node.
            // Reject a lossy mapping before it can silently redirect a live reference.
            const back = remapActorNode(node, reverse, live.parent ?? null);
            if (live.parent === undefined) delete back.parent;
            if (JSON.stringify(back) !== JSON.stringify(source)) {
                throw new Error("An external reference conflicts with an internal prefab ID. Change that target or detach the instance.");
            }
            retainPlacement(node, old.get(templateId)!, root);
        }
        // A plain grouping node must translate its 3D children in world space too.
        if (root && spatial && !node.spatial3d) {
            node.spatial3d = { transform: JSON.parse(JSON.stringify(IDENTITY_TRANSFORM_3D)) };
            if (previous) retainPlacement(node, old.get(templateId)!, true);
        }
        return node;
    });
}

export class PrefabAction extends Action {
    private prepared?: MutationResult;
    private error: string | null = null;
    private readonly id: string;
    private readonly ids = new Map<string, string>();
    private createdRootId: string | null = null;
    constructor(doc: ReadonlyDocument, private readonly command: PrefabCommand) {
        super(doc);
        this.id = command.kind === "capture" ? generateUUID() : command.id;
    }
    getError() { return this.error; }
    getPrefabId() { return this.id; }
    getCreatedRootId() { return this.createdRootId; }

    private prepare(): MutationResult {
        const doc = this.document, command = this.command;
        const library: ProjectPrefab[] = JSON.parse(JSON.stringify(doc.prefabs ?? []));
        const deltas = new Map<string, NodeDelta>(), updated = new Set<string>();
        const replace = (node: Node) => {
            if (JSON.stringify(doc.nodes.get(node.id)) === JSON.stringify(node)) return;
            deltas.set(node.id, { kind: "replaceNode", node });
            updated.add(node.id);
        };
        if (command.kind === "capture") {
            const rootId = command.rootId;
            const ids = actorHierarchyIds(doc, rootId);
            const owned = new Set(ids);
            if (library.some(p => p.instances.some(i => i.nodeIds.some(pair => owned.has(pair.nodeId))))) {
                throw new Error("This hierarchy already contains a linked instance. Detach it before capturing.");
            }
            const binding = { rootId, nodeIds: ids.map(nodeId => ({ templateId: nodeId, nodeId })) };
            const nodes = snapshotPrefabNodes(doc, binding);
            library.push({ id: this.id, name: command.name.trim(), rootId, nodes, instances: [binding] });
            // Keep the original instance in sync when a shared graph became local.
            for (const node of instanceBase(doc, library[library.length - 1], binding)) replace(node);
        } else {
            const prefab = library.find(entry => entry.id === this.id);
            if (!prefab) throw new Error("That prefab is no longer available.");
            if (command.kind === "rename") prefab.name = command.name.trim();
            else if (command.kind === "remove") library.splice(library.indexOf(prefab), 1);
            else if (command.kind === "place") {
                const parent = command.parentId ?? null;
                if (parent !== null && !doc.nodes.has(parent)) throw new Error("Choose an existing parent.");
                if (parent && findPrefabInstance(doc, parent)) throw new Error("Detach the parent before nesting another prefab.");
                const { x, y, z } = command.offset;
                if ([x, y, z].some(n => !Number.isFinite(n) || Math.abs(n) > 10000)) throw new Error("Use offsets within ±10000.");
                const templates = new Map(prefab.nodes.map(node => [node.id, node]));
                const order = actorHierarchyIds({ nodes: templates }, prefab.rootId);
                for (const id of order) {
                    if (!this.ids.has(id)) this.ids.set(id, generateUUID());
                    if (doc.nodes.has(this.ids.get(id)!)) throw new Error("Instance ID already in use.");
                }
                this.createdRootId = this.ids.get(prefab.rootId)!;
                for (const id of order) {
                    const template = templates.get(id)!;
                    const root = id === prefab.rootId;
                    const node = remapActorNode(template, this.ids, root ? parent : this.ids.get(template.parent!)!);
                    if (node.entity?.player) node.entity.player = false;
                    if (root) {
                        if (node.spatial3d) {
                            const p = node.spatial3d.transform.position;
                            node.spatial3d.transform.position = { x: p.x + x, y: p.y + y, z: p.z + z };
                        } else {
                            if (z !== 0) throw new Error("2D placement requires a zero Z offset.");
                            positionPrefabRoot(node, node.geometry.x + x, node.geometry.y + y);
                        }
                    }
                    deltas.set(node.id, { kind: "add", node });
                    updated.add(node.id);
                }
                if (parent) updated.add(parent);
                prefab.instances.push({ rootId: this.createdRootId,
                    nodeIds: order.map(templateId => ({ templateId, nodeId: this.ids.get(templateId)! })) });
            } else {
                const binding = prefab.instances.find(instance => instance.rootId === command.rootId);
                if (!binding) throw new Error("That instance is no longer linked.");
                if (command.kind === "detach") prefab.instances.splice(prefab.instances.indexOf(binding), 1);
                else if (command.kind === "revert") {
                    const field = command.field;
                    if (field && !prefabOverrides(doc, prefab, binding).some(change =>
                        change.nodeId === field.nodeId && JSON.stringify(change.path) === JSON.stringify(field.path))) {
                        throw new Error("This override no longer exists.");
                    }
                    for (const base of instanceBase(doc, prefab, binding)) {
                        if (!field) replace(base);
                        else if (base.id === field.nodeId) replace(revertPrefabProperty(base, doc.nodes.get(base.id)!, field.path));
                    }
                } else if (command.kind === "apply") {
                    instanceBase(doc, prefab, binding);
                    const next = { ...prefab, nodes: snapshotPrefabNodes(doc, binding, prefab) };
                    for (const instance of prefab.instances) {
                        const reverse = new Map(binding.nodeIds.map(pair => [pair.templateId, pair.nodeId]));
    const spatial = binding.nodeIds.some(pair => doc.nodes.get(pair.nodeId)?.spatial3d);
    const old = new Map(instanceBase(doc, prefab, instance).map(node => [node.id, node]));
                        for (const node of instanceBase(doc, next, instance)) {
                            replace(instance === binding ? node : mergePrefabNode(old.get(node.id)!, doc.nodes.get(node.id)!, node));
                        }
                    }
                    prefab.nodes = next.nodes;
                } else throw new Error("Unknown prefab command.");
            }
        }
        if (command.kind !== "revert") {
            deltas.set(documentDeltaKey("prefabs"), { kind: "prefabs", prefabs: library.length ? library : undefined });
        }
        if (!deltas.size) throw new Error("This instance already matches its prefab.");
        // Check the final combined edit before exposing any changed node to the dispatcher.
        const staged = deserializeDocument(serializeDocument(doc));
        applyMutationsToDocument(staged, deltas);
        validateDocumentIntegrity(staged);
        assertProjectSize(serializeDocument(staged));
        return { success: true, updatedNodeIds: updated, propertyDeltas: deltas };
    }
    validate(): boolean {
        this.prepared = undefined;
        try { this.prepared = this.prepare(); this.error = null; return true; }
        catch (error) { this.error = error instanceof Error ? error.message : "Prefab edit failed."; return false; }
    }
    rebind(doc: ReadonlyDocument) {
        super.rebind(doc);
        this.prepared = undefined;
    }
    execute(): MutationResult {
        const result = this.prepared ?? this.prepare();
        this.prepared = undefined;
        return result;
    }
    serialize(): ActionPayload {
        return { actionId: "PrefabAction", timestamp: Date.now(), payload: { ...this.command, id: this.id, rootId: this.createdRootId ?? ("rootId" in this.command ? this.command.rootId : undefined) } };
    }
}
