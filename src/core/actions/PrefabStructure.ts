/**
 * @module PrefabStructure
 * @description Reconcile changed template trees through nested definitions and live placements before a single edit.
 */
import { actorHierarchyIds, remapActorNode } from "../document/ActorHierarchy";
import type { DeepReadonly, ReadonlyDocument } from "../document/Document";
import type { Node } from "../document/Node";
import { hasPrefabOverride, instanceBase, instanceMap, mergePrefabNode, prefabInstancePath, retainPlacement } from "../document/PrefabInstances";
import { PrefabBinding, ProjectPrefab, prefabOrder, PREFAB_NODE_LIMIT, PREFAB_TOTAL_NODE_LIMIT } from "../document/Prefabs";
import { MAX_PROJECT_CHARS } from "../document/projectSize";
import type { NodeDelta } from "./types";
import type { ConflictReview } from "./ConflictReview";
import { bindingReview, outsideReferences } from "./PrefabConflicts";

type Nodes = ReadonlyDocument["nodes"];
type Tree = DeepReadonly<ProjectPrefab>;
type Binding = DeepReadonly<PrefabBinding>;

/** Include new descendants, but never capture an unrelated placement or steal another linked node. */
export function editedBinding(doc: ReadonlyDocument, binding: Binding, newId: () => string): PrefabBinding {
    const order = actorHierarchyIds(doc, binding.rootId);
    const old = new Map(binding.nodeIds.map(pair => [pair.nodeId, pair.templateId]));
    const linked = new Set(doc.prefabs?.flatMap(p => p.instances.flatMap(i => i.nodeIds.map(pair => pair.nodeId))));
    if (binding.nodeIds.some(pair => !order.includes(pair.nodeId))) {
        throw new Error("A linked child left this hierarchy. Restore it or detach the containing instance first.");
    }
    const nodeIds = order.map(nodeId => {
        if (!old.has(nodeId) && linked.has(nodeId)) throw new Error("Cannot adopt a child from another linked hierarchy. Use Nest in instead.");
        return { nodeId, templateId: old.get(nodeId) ?? newId() };
    });
    return { ...binding, nodeIds };
}

/** An inner definition owns all its children. Its parent may move or remove that branch as a unit. */
export function editBranch(prefab: ProjectPrefab, nodeId: string, move?: { parentId: string; index: number }): Node[] {
    if (prefab.source) throw new Error("Change the linked scene or unlink it before editing its hierarchy.");
    const nodes = new Map(prefab.nodes.map(n => [n.id, { ...n, children: [...n.children] }]));
    const node = nodes.get(nodeId);
    if (!node?.parent) throw new Error("Choose a child of the prefab root.");
    const subtree = new Set(actorHierarchyIds({ nodes }, nodeId));
    for (const slot of prefab.nested ?? []) {
        if (slot.nodeIds.some(p => (p.nodeId === nodeId && slot.rootId !== nodeId) || p.nodeId === move?.parentId)) {
            throw new Error("Edit the nested definition to change its own children.");
        }
    }
    const siblings = nodes.get(node.parent)!.children;
    const oldIndex = siblings.indexOf(nodeId);
    siblings.splice(oldIndex, 1);
    if (move) {
        const parent = nodes.get(move.parentId);
        if (!parent || subtree.has(move.parentId)) throw new Error("Choose a parent outside this branch to avoid a cycle.");
        if (!Number.isInteger(move.index) || move.index < 0 || move.index > parent.children.length) {
            throw new Error("Choose a valid position among the destination children.");
        }
        if (node.parent === parent.id && oldIndex === move.index) throw new Error("The branch is already in this position.");
        node.parent = parent.id;
        parent.children.splice(move.index, 0, nodeId);
    } else {
        for (const id of subtree) nodes.delete(id);
        if (prefab.nested) {
            prefab.nested = prefab.nested.filter(slot => !subtree.has(slot.rootId));
            if (!prefab.nested.length) delete prefab.nested;
        }
    }
    return [...nodes.values()];
}

function indexTree(tree: Tree) {
    const nodes = new Map(tree.nodes.map(n => [n.id, n]));
    const order = actorHierarchyIds({ nodes }, tree.rootId);
    if (nodes.size !== tree.nodes.length || order.length !== nodes.size || nodes.get(tree.rootId)!.parent) {
        throw new Error("A prefab must retain one connected hierarchy and its original root.");
    }
    return { nodes, order };
}

/** Use the same reference vocabulary as actor copies, excluding ownership edges handled by the tree edit. */
function checkReferences(nodes: Iterable<DeepReadonly<Node>>, removed: Set<string>, collision = false) {
    if (!removed.size) return;
    const substitutions = new Map([...removed].map(id => [id, "\0removed:" + id]));
    for (const node of nodes) {
        if (removed.has(node.id)) continue;
        const copy = { ...node, parent: null, children: [] };
        if (JSON.stringify(copy) !== JSON.stringify(remapActorNode(copy, substitutions, null))) {
            if (collision) throw new Error(`An external reference on “${node.name || node.id}” conflicts with a parent prefab ID. Choose a different target or detach the instance.`);
            throw new Error(`“${node.name || node.id}” references a removed child. Change the reference before removing it.`);
        }
    }
}

/** The selected instance already has the new topology. Restore just its old edges for three-way comparison. */
function comparisonNodes(doc: ReadonlyDocument, previous: Tree, binding: Binding): Nodes {
    const nodes = new Map(doc.nodes);
    const ids = instanceMap(binding);
    for (const node of previous.nodes) {
        const id = ids.get(node.id)!;
        const live = doc.nodes.get(id)!;
        nodes.set(id, { ...live, parent: node.parent ? ids.get(node.parent) : live.parent,
            children: node.children.map(child => ids.get(child)!) });
    }
    return nodes;
}

/** Difference a verified final tree into normal dispatcher operations. Reinsert each changed
 * sibling list left to right, after its parent exists, so a move can target a newly added node. */
function liveDeltas(doc: ReadonlyDocument, replacements: Map<string, Node>, removed: Set<string>, promoted = new Set<string>()) {
    const deltas = new Map<string, NodeDelta>(), updatedNodeIds = new Set<string>();
    for (const id of promoted) {
        if (removed.has(id) || replacements.has(id)) throw new Error("Move the other linked instance out of this branch first.");
        deltas.set(id, { kind: "patch", reparent: { parent: null } });
        updatedNodeIds.add(id);
    }
    for (const id of removed) {
        deltas.set(id, { kind: "delete" });
        updatedNodeIds.add(id);
    }
    const reordered = new Set<string>();
    for (const [id, node] of replacements) {
        const live = doc.nodes.get(id);
        if (JSON.stringify(live?.children) !== JSON.stringify(node.children)) reordered.add(id);
        const parent = node.parent;
        const index = parent ? replacements.get(parent)?.children.indexOf(id) : undefined;
        const reparent = parent && index !== undefined && (reordered.has(parent) || parent !== live?.parent)
            ? { parent, index } : undefined;
        if (!live) deltas.set(id, { kind: "add", node, index });
        else if (reparent || JSON.stringify(node) !== JSON.stringify(live)) {
            deltas.set(id, { kind: "replaceNode", node, ...(reparent && { reparent }) });
        } else continue;
        updatedNodeIds.add(id);
    }
    if (removed.size) {
        const survivors = new Map(doc.nodes);
        for (const [id, node] of replacements) survivors.set(id, node);
        checkReferences(survivors.values(), removed);
        for (const graph of [...(doc.behaviorAssets ?? []).map(a => a.graph), ...(doc.behaviorFunctions ?? [])]) {
            if (graph.nodes.some(n => n.kind === "action" && n.action.kind === "spawn" && removed.has(n.action.templateId))) {
                throw new Error("Shared Logic references a removed child. Choose a different spawn target first.");
            }
        }
    }
    return { deltas, updatedNodeIds };
}

/** Restore just ownership and sibling order. Never delete extra live nodes to make the tree fit. */
export function restoreHierarchy(doc: ReadonlyDocument, prefab: Tree, binding: Binding) {
    const inside = new Set(actorHierarchyIds(doc, binding.rootId));
    if (inside.size !== binding.nodeIds.length || binding.nodeIds.some(pair => !inside.has(pair.nodeId))) {
        throw new Error("Move new children outside this hierarchy or apply them before restoring order.");
    }
    const baseline = comparisonNodes(doc, prefab, binding);
    const restored = new Map<string, Node>();
    const ids = instanceMap(binding);
    for (const id of indexTree(prefab).order) {
        const node = baseline.get(ids.get(id)!)!;
        restored.set(node.id, JSON.parse(JSON.stringify(node)));
    }
    return liveDeltas(doc, restored, new Set());
}

/**
 * Work only on a private library copy. Resolve affected definitions once in dependency
 * order, then materialize each direct placement. A repeated child has an independent
 * ID map at every occurrence, including multiple paths through the same ancestor.
 */
export function planPrefabUpdate(doc: ReadonlyDocument, library: ProjectPrefab[], id: string, nodes: Node[],
                                 newId: () => string, origin?: PrefabBinding, review?: ConflictReview) {
    const original = new Map(library.map(p => [p.id, p]));
    const selected = original.get(id);
    if (!selected) throw new Error("The prefab no longer exists.");
    const path = origin ? prefabInstancePath(doc, origin.rootId) : [];
    const adopted = origin ? instanceMap(origin) : new Map<string, string>();
    const comparison = origin ? comparisonNodes(doc, selected, origin) : doc.nodes;
    const changed = new Map<string, ProjectPrefab>();
    const replacements = new Map<string, Node>(), removed = new Set<string>();
    const allocated = new Set<string>();
    const promoted = new Set<string>();
    const protectedIds = new Map<ProjectPrefab | undefined, Set<string>>();
    let total = library.reduce((n, p) => n + p.nodes.length, 0);
    let remaining = MAX_PROJECT_CHARS;

    function reconcile(before: ProjectPrefab, next: ProjectPrefab, binding: PrefabBinding,
                       live: Nodes, onPath: boolean, host?: ProjectPrefab) {
        const inScene = !host;
        const choices = review && bindingReview(review, before, binding, live, host);
        const actualTree = live;
        let keepLayout = false, additions: string[] = [];
        let baseline: Node[];
        try { baseline = instanceBase({ nodes: live }, before, binding); }
        catch (error) {
            if (!choices || host || onPath || binding.nodeIds.some(p => !live.has(p.nodeId))) throw error;
            const result = choices.hierarchy(next);
            if (result.choice === "detach") return null;
            keepLayout = result.choice === "keep";
            if (!keepLayout) additions = result.additions;
            // Reconstruct only the original edges to compare local property edits.
            live = comparisonNodes(doc, before, binding);
            baseline = instanceBase({ nodes: live }, before, binding);
        }
        const prior = new Map(baseline.map(n => [n.id, n]));
        const previous = instanceMap(binding);
        const { nodes: template, order } = indexTree(next);
        if (!inScene) {
            // Child references outside its own namespace stay external. If a parent has
            // a matching ID, placing that parent would otherwise silently redirect them.
            const collisions = new Set([...live.keys()].filter(key => !template.has(key)));
            checkReferences(next.nodes, collisions, true);
        }
        const ids = new Map<string, string>();
        for (const key of order) {
            let value = previous.get(key);
            if (!value) {
                const existing = onPath && adopted.get(key);
                if (existing && inScene) value = existing;
                else {
                    value = newId();
                    if (live.has(value) || allocated.has(value)) throw new Error("New prefab ID is already in use.");
                    allocated.add(value);
                    if (existing) adopted.set(value, existing);
                }
            }
            ids.set(key, value);
        }
        const deleted = new Set<string>();
        for (const [key, value] of previous) {
            if (ids.has(key)) continue;
            const actual = live.get(value)!;
            if (!choices && (actual.entity?.player || hasPrefabOverride(prior.get(value)!, actual))) {
                throw new Error(`Cannot remove “${actual.name || value}” in ${before.name}. It has a local override or player control. Revert it or detach first.`);
            }
            deleted.add(value);
        }
        const output = order.map(key => {
            const source = template.get(key)!;
            const root = key === next.rootId;
            const actual = live.get(ids.get(key)!);
            const parent = root ? actual?.parent ?? null : ids.get(source.parent!)!;
            const node = remapActorNode(source, ids, parent);
            if (actual) {
                if (actual.parent === undefined && parent === null) delete node.parent;
                retainPlacement(node, actual, root);
            } else if (node.entity?.player) node.entity.player = false;
            if (root && binding.spawnTemplate) node.hidden = true;
            const base = prior.get(node.id);
            const result = base && !(inScene && origin?.rootId === binding.rootId)
                ? mergePrefabNode(base, actual!, node, choices?.property(base)) : node;
            if (keepLayout) {
                const local = actualTree.get(node.id)!;
                result.parent = local.parent;
                result.children = [...local.children];
            }
            return result;
        });
        if (choices && deleted.size) {
            if (!protectedIds.has(host)) protectedIds.set(host, outsideReferences(doc, host));
            if (choices.deletion(deleted, prior, protectedIds.get(host)!, output)) return null;
        }
        for (const addition of additions) promoted.add(addition);
        for (const result of output) {
            remaining -= JSON.stringify(result).length;
            if (remaining < 0) throw new Error("The updated prefab placements exceed the project size limit.");
        }
        binding.nodeIds = [...ids].map(([templateId, nodeId]) => ({ templateId, nodeId }));
        return { output, deleted };
    }

    for (const prefab of prefabOrder(library)) {
        let next: ProjectPrefab | undefined;
        const occurrence = path.find(link => link.prefab.id === prefab.id);
        if (prefab.id === id) {
            next = { ...prefab, nodes };
            const { nodes: revised } = indexTree(next);
            for (const old of prefab.nodes) {
                const node = revised.get(old.id);
                if (node && node.type !== old.type) throw new Error("The source changed a node type. Use a new ID for a different node.");
            }
            checkReferences(nodes, new Set(prefab.nodes.filter(n => !revised.has(n.id)).map(n => n.id)));
        } else if (prefab.nested?.some(slot => changed.has(slot.prefabId))) {
            const host = new Map(prefab.nodes.map(n => [n.id, n]));
            const dropped = new Set<string>();
            for (const slot of [...prefab.nested]) {
                const child = changed.get(slot.prefabId);
                if (!child) continue;
                const onPath = !!occurrence && path.some(link => link.prefab.id === child.id &&
                    link.binding.rootId === instanceMap(occurrence.binding).get(slot.rootId));
                const result = reconcile(original.get(child.id)!, child, slot, host, onPath, prefab);
                if (!result) {
                    prefab.nested.splice(prefab.nested.indexOf(slot), 1);
                    continue;
                }
                for (const key of result.deleted) { host.delete(key); dropped.add(key); }
                for (const node of result.output) host.set(node.id, node);
                if (host.size > PREFAB_NODE_LIMIT) throw new Error(`“${prefab.name}” would exceed the prefab node limit.`);
            }
            if (!prefab.nested.length) delete prefab.nested;
            if (!host.get(prefab.rootId)?.spatial3d && [...host.values()].some(n => n.spatial3d)) {
                throw new Error(`Add a 3D transform to “${prefab.name}” before introducing nested 3D content.`);
            }
            checkReferences(host.values(), dropped);
            next = { ...prefab, nodes: [...host.values()] };
        }
        if (!next) continue;
        total += next.nodes.length - prefab.nodes.length;
        if (total > PREFAB_TOTAL_NODE_LIMIT) throw new Error("The prefab library would exceed the total node limit.");
        changed.set(prefab.id, next);
        for (const binding of [...prefab.instances]) {
            const onPath = path[0]?.binding.rootId === binding.rootId;
            const result = reconcile(prefab, next, binding, onPath ? comparison : doc.nodes, onPath);
            if (!result) {
                prefab.instances.splice(prefab.instances.indexOf(binding), 1);
                continue;
            }
            for (const key of result.deleted) removed.add(key);
            for (const node of result.output) replacements.set(node.id, node);
        }
    }
    for (const prefab of library) {
        const next = changed.get(prefab.id);
        if (next) prefab.nodes = next.nodes;
    }
    if (removed.size) {
        // An unplaced prefab can still refer to a live node. Its own private IDs
        // shadow matching scene IDs and must not count as external references.
        for (const prefab of library) {
            const local = new Set(prefab.nodes.map(n => n.id));
            checkReferences(prefab.nodes, new Set([...removed].filter(key => !local.has(key))));
        }
    }
    return liveDeltas(doc, replacements, removed, promoted);
}
