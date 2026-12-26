/**
 * @module NestedPrefabs
 * @description Compose linked template trees with concrete placements and bounded, reversible structural edits.
 */
import { actorHierarchyIds, remapActorNode } from "./ActorHierarchy";
import { ReadonlyDocument } from "./Document";
import { Node } from "./Node";
import { instanceBase, positionPrefabRoot, projectBinding } from "./PrefabInstances";
import { NestedPrefab, PrefabBinding, ProjectPrefab } from "./Prefabs";
import { Vec3 } from "./Spatial3D";

export function placePrefabTree(prefab: ProjectPrefab, parent: string | null, offset: Vec3, newId: () => string) {
    const { x, y, z } = offset;
    if ([x, y, z].some(n => !Number.isFinite(n) || Math.abs(n) > 10000)) throw new Error("Use offsets within ±10000.");
    const templates = new Map(prefab.nodes.map(node => [node.id, node]));
    const order = actorHierarchyIds({ nodes: templates }, prefab.rootId);
    const ids = new Map(order.map(id => [id, newId()]));
    const nodes = order.map(id => {
        const template = templates.get(id)!;
        const root = id === prefab.rootId;
        const node = remapActorNode(template, ids, root ? parent : ids.get(template.parent!)!);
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
        return node;
    });
    const binding = { rootId: nodes[0].id, nodeIds: order.map(templateId => ({ templateId, nodeId: ids.get(templateId)! })) };
    return { nodes, binding };
}

/** Transfer only whole, structurally intact child links from the scene to a newly captured template. */
export function captureNested(doc: ReadonlyDocument, library: ProjectPrefab[], rootId: string, ids: Set<string>) {
    const nested: NestedPrefab[] = [];
    for (const child of library) {
        child.instances = child.instances.filter(binding => {
            if (!binding.nodeIds.some(pair => ids.has(pair.nodeId))) return true;
            if (binding.rootId === rootId || binding.spawnTemplate || !binding.nodeIds.every(pair => ids.has(pair.nodeId))) {
                throw new Error("Capture a parent containing entire linked instances. Detach partial links and spawn templates first.");
            }
            instanceBase(doc, child, binding);
            nested.push({ prefabId: child.id, rootId: binding.rootId, nodeIds: binding.nodeIds });
            return false;
        });
    }
    return nested;
}

/** Prepare a linked child in template coordinates. The shared structural planner expands its occurrences. */
export function nestPrefab(host: ProjectPrefab, child: ProjectPrefab, local: string, offset: Vec3, newId: () => string) {
    if (host.source) throw new Error("Unlink the external scene before adding a nested prefab.");
    if (host.id === child.id) throw new Error("A prefab cannot contain itself. Detach it first to create an independent copy.");
    if (!host.nodes.some(node => node.id === local)) throw new Error("Choose an existing parent in this prefab.");
    if (host.nested?.some(slot => slot.nodeIds.some(p => p.nodeId === local))) {
        throw new Error("Choose the nested prefab to edit its own children.");
    }
    const branch = placePrefabTree(child, local, offset, newId);
    if (branch.nodes.some(n => n.spatial3d) && !host.nodes.find(n => n.id === host.rootId)?.spatial3d) {
        throw new Error("Add a 3D transform to the parent prefab root before nesting 3D content.");
    }
    (host.nested ??= []).push({ prefabId: child.id, ...branch.binding });
    const rootId = branch.binding.rootId;
    const nodes = host.nodes.map(n => n.id === local ? { ...n, children: [...n.children, rootId] } : n);
    return { nodes: [...nodes, ...branch.nodes], rootId };
}

/** Disconnect one layer only. Its own child links remain usable in the enclosing scope. */
export function detachPlacement(library: ProjectPrefab[], prefab: ProjectPrefab, binding: PrefabBinding) {
    prefab.instances.splice(prefab.instances.indexOf(binding), 1);
    for (const nested of prefab.nested ?? []) {
        library.find(p => p.id === nested.prefabId)!.instances.push(projectBinding(nested, binding));
    }
}

export function unlinkNested(library: ProjectPrefab[], parent: ProjectPrefab, rootId: string) {
    const link = parent.nested?.find(n => n.rootId === rootId);
    if (!link) throw new Error("The nested link no longer exists.");
    const child = library.find(p => p.id === link.prefabId)!;
    const children = child.nested?.map(n => ({ prefabId: n.prefabId, ...projectBinding(n, link) })) ?? [];
    parent.nested!.splice(parent.nested!.indexOf(link), 1, ...children);
    if (!parent.nested!.length) delete parent.nested;
}
