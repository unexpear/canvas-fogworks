/**
 * @module PrefabInstances
 * @description Resolves project prefab links and compares instance properties in live node coordinates.
 */
import { DeepReadonly, ReadonlyDocument } from "./Document";
import { Node, StateDefinition } from "./Node";
import { PrefabBinding, ProjectPrefab, prefabOrder } from "./Prefabs";
import { remapActorNode } from "./ActorHierarchy";

type Template = DeepReadonly<ProjectPrefab>;
type Binding = DeepReadonly<PrefabBinding>;

export interface PrefabLink { prefab: Template; binding: Binding }

/** Compose template-local IDs all the way down to concrete scene IDs. */
export function projectBinding(child: Binding, parent: Binding): PrefabBinding {
    const outer = instanceMap(parent);
    return {
        rootId: outer.get(child.rootId)!,
        nodeIds: child.nodeIds.map(pair => ({ templateId: pair.templateId, nodeId: outer.get(pair.nodeId)! }))
    };
}

export function prefabInstancePath(doc: ReadonlyDocument, nodeId: string): PrefabLink[] {
    const path: PrefabLink[] = [];
    const library = doc.prefabs ?? [];
    for (const prefab of library) {
        const binding = prefab.instances.find(entry => entry.nodeIds.some(pair => pair.nodeId === nodeId));
        if (!binding) continue;
        path.push({ prefab, binding });
        while (path.length <= library.length) {
            const owner = path[path.length - 1];
            const local = owner.binding.nodeIds.find(pair => pair.nodeId === nodeId)!.templateId;
            const nested = owner.prefab.nested?.find(entry => entry.nodeIds.some(pair => pair.nodeId === local));
            if (!nested) break;
            const child = library.find(p => p.id === nested.prefabId);
            if (!child) break;
            path.push({ prefab: child, binding: projectBinding(nested, owner.binding) });
        }
        break;
    }
    return path;
}

export function findPrefabInstance(doc: ReadonlyDocument, nodeId: string): PrefabLink | null {
    const path = prefabInstancePath(doc, nodeId);
    return path[path.length - 1] ?? null;
}

export interface PrefabOverride {
    nodeId: string;
    path: string[];
}

export function instanceMap(binding: Binding): Map<string, string> {
    return new Map(binding.nodeIds.map(pair => [pair.templateId, pair.nodeId]));
}

/** Translate absolute 2D poses together. Motion-path handles are already relative offsets. */
export function positionPrefabRoot(node: Node, x: number, y: number): void {
    const dx = x - node.geometry.x, dy = y - node.geometry.y;
    if (!dx && !dy) return;
    const shift = ({ geometry }: StateDefinition) => {
        if (geometry?.x !== undefined) geometry.x += dx;
        if (geometry?.y !== undefined) geometry.y += dy;
    };
    for (const state of Object.values(node.states ?? {})) shift(state);
    for (const key of node.track ?? []) shift(key.values);
    for (const track of Object.values(node.channels ?? {})) for (const key of track) shift(key.values);
    node.geometry.x = x;
    node.geometry.y = y;
}

/** Root placement and the choice of controlled player always belong to this scene. */
export function retainPlacement(node: Node, live: DeepReadonly<Node>, root: boolean): void {
    if (root) {
        positionPrefabRoot(node, live.geometry.x, live.geometry.y);
        if (node.spatial3d && live.spatial3d) {
            node.spatial3d.transform.position = { ...live.spatial3d.transform.position };
        }
    }
    if (live.entity?.player !== undefined) {
        node.entity = { ...node.entity, player: live.entity.player };
    } else if (node.entity) {
        delete node.entity.player;
        if (!Object.keys(node.entity).length && !live.entity) delete node.entity;
    }
}

/** Materialize in the same namespace as the live scene before comparing any references. */
export function instanceBase(doc: Pick<ReadonlyDocument, "nodes">, prefab: Template, binding: Binding): Node[] {
    const ids = instanceMap(binding);
    return prefab.nodes.map(template => {
        const root = template.id === prefab.rootId;
        const live = doc.nodes.get(ids.get(template.id)!);
        const parent = root ? live?.parent ?? null : ids.get(template.parent!)!;
        const node = remapActorNode(template, ids, parent);
        if (!live || (live.parent ?? null) !== parent || node.children.length !== live.children.length ||
            node.children.some((child, index) => child !== live.children[index])) {
            throw new Error(`The hierarchy of instance “${binding.rootId}” changed. Restore the child order or detach that instance first.`);
        }
        if (live.parent === undefined) delete node.parent;
        retainPlacement(node, live, root);
        if (root && binding.spawnTemplate) node.hidden = true;
        return node;
    });
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
function own(object: Record<string, unknown>, key: string) {
    return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}

/**
 * Three-way property merge. A local edit wins when both sides edit the same field.
 * Arrays and tagged alternatives are indivisible, so graph edges, gradients and
 * ordered interaction lists never get spliced from two different definitions.
 */
function merge(base: unknown, live: unknown, next: unknown, path: string[], changed?: (path: string[]) => void): unknown {
    if (Object.is(base, live)) return next;
    if (record(base) && record(live) && record(next) &&
        ["kind", "type"].every(key => own(base, key) === own(live, key) && own(base, key) === own(next, key))) {
        const keys = new Set([...Object.keys(base), ...Object.keys(live), ...Object.keys(next)]);
        const pairs: [string, unknown][] = [];
        for (const key of keys) {
            const value = merge(own(base, key), own(live, key), own(next, key), [...path, key], changed);
            if (value !== undefined) pairs.push([key, value]);
        }
        return Object.fromEntries(pairs);
    }
    if (JSON.stringify(base) === JSON.stringify(live)) return next;
    changed?.(path);
    return live;
}

export function mergePrefabNode(base: Node, live: DeepReadonly<Node>, next: Node): Node {
    return JSON.parse(JSON.stringify(merge(base, live, next, []))) as Node;
}

export function prefabOverrides(doc: ReadonlyDocument, prefab: Template, binding: Binding): PrefabOverride[] {
    const changes: PrefabOverride[] = [];
    for (const base of instanceBase(doc, prefab, binding)) {
        merge(base, doc.nodes.get(base.id), base, [], path => changes.push({ nodeId: base.id, path }));
    }
    return changes;
}

/** Only traverse a path produced by the override comparison. Never follow inherited keys. */
export function revertPrefabProperty(base: Node, live: DeepReadonly<Node>, field: string[]): Node {
    const node = JSON.parse(JSON.stringify(live)) as Node;
    const restore = (before: unknown, target: unknown, depth: number): void => {
        if (!record(before) || !record(target)) throw new Error("This override no longer exists.");
        const key = field[depth];
        if (depth + 1 < field.length) return restore(own(before, key), own(target, key), depth + 1);
        if (own(before, key) === undefined) delete target[key];
        else Object.defineProperty(target, key, { value: before[key], enumerable: true, writable: true, configurable: true });
    };
    restore(base, node, 0);
    return node;
}

/**
 * A parent stores the resolved child plus any edits made at that level. Merge a
 * leaf change up each edge once, then merge each changed template into its live
 * instances. This also handles a shared descendant reached via multiple paths.
 * Only the caller's working library is written. A conflict discards the whole plan.
 */
export function propagatePrefabUpdate(doc: ReadonlyDocument, library: ProjectPrefab[], id: string,
                                      nodes: Node[], applyRootId?: string): Node[] {
    const previous = new Map(library.map(p => [p.id, p]));
    const changed = new Map<string, ProjectPrefab>();
    const replacements: Node[] = [];
    const selected = previous.get(id);
    if (!selected) throw new Error("The prefab no longer exists.");
    const original = new Map(selected.nodes.map(n => [n.id, n]));
    if (original.size !== nodes.length || nodes.some(n => {
        const base = original.get(n.id);
        return !base || (n.parent ?? null) !== (base.parent ?? null) ||
            JSON.stringify(n.children) !== JSON.stringify(base.children);
    })) throw new Error("The source hierarchy changed. Import the revised scene as a separate prefab.");
    for (const prefab of prefabOrder(library)) {
        let next: ProjectPrefab | undefined = prefab.id === id ? { ...prefab, nodes } : undefined;
        for (const nested of prefab.nested ?? []) {
            const child = changed.get(nested.prefabId);
            if (!child) continue;
            const host = { nodes: new Map((next ?? prefab).nodes.map(n => [n.id, n])) };
            const old = new Map(instanceBase(host, previous.get(child.id)!, nested).map(n => [n.id, n]));
            for (const base of instanceBase(host, child, nested)) {
                host.nodes.set(base.id, mergePrefabNode(old.get(base.id)!, host.nodes.get(base.id)!, base));
            }
            next = { ...prefab, nodes: [...host.nodes.values()] };
        }
        if (!next) continue;
        changed.set(prefab.id, next);
        for (const binding of prefab.instances) {
            const old = new Map(instanceBase(doc, prefab, binding).map(n => [n.id, n]));
            for (const base of instanceBase(doc, next, binding)) {
                const live = doc.nodes.get(base.id)!;
                const result = binding.rootId === applyRootId ? base : mergePrefabNode(old.get(base.id)!, live, base);
                if (JSON.stringify(result) !== JSON.stringify(live)) replacements.push(result);
            }
        }
    }
    for (const prefab of library) {
        const next = changed.get(prefab.id);
        if (next) prefab.nodes = next.nodes;
    }
    return replacements;
}
