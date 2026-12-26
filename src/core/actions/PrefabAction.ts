/**
 * @module PrefabAction
 * @description Undoable prefab capture, linked placement and atomic updates across ordinary scene nodes.
 */
import { Action } from "./Action";
import { ConflictChoices, ConflictReview, ConflictRow } from "./ConflictReview";
import { ActionPayload, MutationResult, NodeDelta, documentDeltaKey } from "./types";
import { applyMutationsToDocument } from "./applyMutations";
import { ReadonlyDocument } from "../document/Document";
import { Node } from "../document/Node";
import { captureNested, detachPlacement, nestPrefab, placePrefabTree, unlinkNested } from "../document/NestedPrefabs";
import { editBranch, editedBinding, planPrefabUpdate, restoreHierarchy } from "./PrefabStructure";
import { PrefabBinding, ProjectPrefab } from "../document/Prefabs";
import { findPrefabInstance, instanceBase, prefabOverrides, PrefabOverride, retainPlacement, revertPrefabProperty } from "../document/PrefabInstances";
import { actorHierarchyIds, remapActorNode } from "../document/ActorHierarchy";
import { captureActorBehaviors } from "../document/ActorBehaviors";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { validateDocumentIntegrity } from "../document/Integrity";
import { IDENTITY_TRANSFORM_3D, Vec3 } from "../document/Spatial3D";
import { assertProjectSize } from "../document/projectSize";
import { generateUUID } from "../ids/UUID";
import { spawnTemplateError } from "../runtime/SpawnHierarchy";

export type PrefabCommand =
    | { kind: "capture"; rootId: string; name: string }
    | { kind: "place"; id: string; offset: Vec3; parentId?: string | null; spawnTemplate?: boolean }
    | { kind: "nestBranch"; id: string; childId: string; parentId: string }
    | { kind: "moveBranch"; id: string; nodeId: string; parentId: string; index: number }
    | { kind: "removeBranch"; id: string; nodeId: string }
    | { kind: "unlinkNested"; id: string; rootId: string }
    | { kind: "apply" | "detach" | "restoreHierarchy"; id: string; rootId: string }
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
            const prior = old.get(templateId);
            if (prior) retainPlacement(node, prior, root);
            if (root && binding.spawnTemplate) {
                const hidden = old.get(templateId)!.hidden;
                if (hidden === undefined) delete node.hidden;
                else node.hidden = hidden;
            }
        }
        // A plain grouping node must translate its 3D children in world space too.
        if (root && spatial && !node.spatial3d) {
            node.spatial3d = { transform: JSON.parse(JSON.stringify(IDENTITY_TRANSFORM_3D)) };
            if (previous) retainPlacement(node, old.get(templateId)!, true);
        }
        return node;
    });
}

/** Guard dedicated Play roots without trapping projects that had an unrelated invalid placement. */
export function checkSpawnPlacements(before: ReadonlyDocument, after: ReadonlyDocument) {
    for (const prefab of after.prefabs ?? []) for (const binding of prefab.instances) {
        if (!binding.spawnTemplate) continue;
        const id = binding.rootId;
        const problem = spawnTemplateError(after, id, after.nodes.get(id)?.spatial3d ? "3d" : "2d");
        if (!problem) continue;
        const old = before.nodes.get(id);
        if (!old || !spawnTemplateError(before, id, old.spatial3d ? "3d" : "2d")) {
            throw new Error(`Spawn template “${prefab.name}” would be invalid. ${problem}`);
        }
    }
}

export class PrefabAction extends Action {
    private prepared?: MutationResult;
    private error: string | null = null;
    private readonly id: string;
    private readonly ids: string[] = [];
    private createdRootId: string | null = null;
    private review?: ConflictReview;
    constructor(doc: ReadonlyDocument, private readonly command: PrefabCommand, private readonly choices?: ConflictChoices) {
        super(doc);
        this.id = command.kind === "capture" ? generateUUID() : command.id;
    }
    getError() { return this.error; }
    get conflicts(): readonly ConflictRow[] { return this.review?.rows ?? []; }
    getPrefabId() { return this.id; }
    getCreatedRootId() { return this.createdRootId; }

    private prepare(): MutationResult {
        const review = this.review = this.choices && new ConflictReview(this.choices);
        const doc = this.document, command = this.command;
        const library: ProjectPrefab[] = JSON.parse(JSON.stringify(doc.prefabs ?? []));
        const deltas = new Map<string, NodeDelta>(), updated = new Set<string>();
        let index = 0;
        const nextId = () => this.ids[index++] ??= generateUUID();
        const mergePlan = (plan: ReturnType<typeof planPrefabUpdate>) => {
            for (const [key, delta] of plan.deltas) deltas.set(key, delta);
            for (const key of plan.updatedNodeIds) updated.add(key);
        };
        const propagate = (id: string, nodes: Node[], origin?: PrefabBinding) =>
            mergePlan(planPrefabUpdate(doc, library, id, nodes, nextId, origin, review));
        const replace = (node: Node) => {
            if (JSON.stringify(doc.nodes.get(node.id)) === JSON.stringify(node)) return;
            deltas.set(node.id, { kind: "replaceNode", node });
            updated.add(node.id);
        };
        if (command.kind === "capture") {
            const rootId = command.rootId;
            const ids = actorHierarchyIds(doc, rootId);
            const nested = captureNested(doc, library, rootId, new Set(ids));
            const binding = { rootId, nodeIds: ids.map(nodeId => ({ templateId: nodeId, nodeId })) };
            const nodes = snapshotPrefabNodes(doc, binding);
            library.push({ id: this.id, name: command.name.trim(), rootId, nodes, instances: [binding], ...(nested.length && { nested }) });
            // Keep the original instance in sync when a shared graph became local.
            for (const node of instanceBase(doc, library[library.length - 1], binding)) replace(node);
        } else {
            const prefab = library.find(entry => entry.id === this.id);
            if (!prefab) throw new Error("That prefab is no longer available.");
            if (command.kind === "rename") prefab.name = command.name.trim();
            else if (command.kind === "unlinkNested") unlinkNested(library, prefab, command.rootId);
            else if (command.kind === "nestBranch") {
                const child = library.find(p => p.id === command.childId);
                if (!child) throw new Error("Choose an existing child prefab.");
                const branch = nestPrefab(prefab, child, command.parentId, { x: 0, y: 0, z: 0 }, nextId);
                propagate(prefab.id, branch.nodes);
            } else if (command.kind === "moveBranch" || command.kind === "removeBranch") {
                propagate(prefab.id, editBranch(prefab, command.nodeId, command.kind === "moveBranch" ? command : undefined));
            } else if (command.kind === "remove") {
                for (const parent of library) for (const nested of [...(parent.nested ?? [])]) {
                    if (nested.prefabId === prefab.id) unlinkNested(library, parent, nested.rootId);
                }
                for (const binding of [...prefab.instances]) detachPlacement(library, prefab, binding);
                library.splice(library.indexOf(prefab), 1);
            } else if (command.kind === "place") {
                const parent = command.parentId ?? null;
                if (parent !== null && !doc.nodes.has(parent)) throw new Error("Choose an existing parent.");
                if (command.spawnTemplate && parent !== null) throw new Error("Spawn templates must be scene roots.");
                const host = parent ? findPrefabInstance(doc, parent) : null;
                if (host) {
                    const owner = library.find(p => p.id === host.prefab.id)!;
                    const local = host.binding.nodeIds.find(pair => pair.nodeId === parent)!.templateId;
                    const branch = nestPrefab(owner, prefab, local, command.offset, nextId);
                    propagate(owner.id, branch.nodes);
                    const placement = findPrefabInstance({ ...doc, prefabs: library }, parent!);
                    this.createdRootId = placement?.binding.nodeIds.find(p => p.templateId === branch.rootId)?.nodeId ?? null;
                } else {
                    const placement = placePrefabTree(prefab, parent, command.offset, nextId);
                    const { nodes } = placement;
                    this.createdRootId = placement.binding.rootId;
                    if (command.spawnTemplate) nodes[0].hidden = true;
                    prefab.instances.push({ ...placement.binding, ...(command.spawnTemplate && { spawnTemplate: true }) });
                    for (const node of nodes) {
                        if (doc.nodes.has(node.id) || deltas.has(node.id)) throw new Error("Instance ID already in use.");
                        deltas.set(node.id, { kind: "add", node });
                        updated.add(node.id);
                        if (node.parent) updated.add(node.parent);
                    }
                }
            } else {
                const direct = prefab.instances.find(instance => instance.rootId === command.rootId);
                const nested = direct ? null : findPrefabInstance(doc, command.rootId);
                const binding = direct ?? (nested?.prefab.id === prefab.id && nested.binding.rootId === command.rootId
                    ? JSON.parse(JSON.stringify(nested.binding)) as PrefabBinding : undefined);
                if (!binding) throw new Error("That instance is no longer linked.");
                if (command.kind === "detach") {
                    if (!direct) throw new Error("Detach the containing instance or unlink the child on its parent prefab.");
                    detachPlacement(library, prefab, direct);
                } else if (command.kind === "restoreHierarchy") {
                    mergePlan(restoreHierarchy(doc, prefab, binding));
                } else if (command.kind === "revert") {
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
                    if (prefab.source) throw new Error("Unlink the external scene before applying local changes to its definition.");
                    const edited = editedBinding(doc, binding, nextId);
                    const nodes = snapshotPrefabNodes(doc, edited, prefab);
                    propagate(prefab.id, nodes, edited);
                } else throw new Error("Unknown prefab command.");
            }
        }
        review?.requireResolved();
        if (command.kind !== "revert" && command.kind !== "restoreHierarchy") {
            deltas.set(documentDeltaKey("prefabs"), { kind: "prefabs", prefabs: library.length ? library : undefined });
        }
        if (!deltas.size) throw new Error("This instance already matches its prefab.");
        // Check the final combined edit before exposing any changed node to the dispatcher.
        const staged = deserializeDocument(serializeDocument(doc));
        applyMutationsToDocument(staged, deltas);
        validateDocumentIntegrity(staged);
        if (updated.size) {
            checkSpawnPlacements(doc, staged);
        }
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
