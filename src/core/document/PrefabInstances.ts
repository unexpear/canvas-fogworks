/**
 * @module PrefabInstances
 * @description Resolves project prefab links and compares instance properties in live node coordinates.
 */
import { DeepReadonly, ReadonlyDocument } from "./Document";
import { Node, StateDefinition } from "./Node";
import { PrefabBinding, ProjectPrefab } from "./Prefabs";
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
            throw new Error(`The hierarchy of instance “${binding.rootId}” changed. Review the local hierarchy in the Library or detach that instance first.`);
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

export type PrefabChoice = (path: string[], base: unknown, local: unknown, incoming: unknown) => boolean;

/** Compare authored JSON without treating different object key order as an edit. */
function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
    if (!record(a) || !record(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.prototype.hasOwnProperty.call(b, k) && sameValue(a[k], b[k]));
}

/**
 * Three-way property merge. Unattended legacy callers retain local overrides.
 * Arrays and tagged alternatives are indivisible, so graph edges, gradients and
 * ordered interaction lists never get spliced from two different definitions.
 */
function merge(base: unknown, live: unknown, next: unknown, path: string[], changed?: (path: string[]) => void,
               takeIncoming?: PrefabChoice): unknown {
    if (Object.is(base, live)) return next;
    // A hull's indices, vertices and center must come from one fit.
    if (record(base) && record(live) && record(next) &&
        !(path[0] === "spatial3d" && path[1] === "collider" &&
            (own(base, "kind") === "convex" || own(base, "kind") === "compound" || own(base, "kind") === "bones")) &&
        ["kind", "type"].every(key => own(base, key) === own(live, key) && own(base, key) === own(next, key))) {
        const keys = new Set([...Object.keys(base), ...Object.keys(live), ...Object.keys(next)]);
        const pairs: [string, unknown][] = [];
        for (const key of keys) {
            const value = merge(own(base, key), own(live, key), own(next, key), [...path, key], changed, takeIncoming);
            if (value !== undefined) pairs.push([key, value]);
        }
        return Object.fromEntries(pairs);
    }
    if (sameValue(base, live)) return next;
    changed?.(path);
    if (takeIncoming && !sameValue(base, next) && !sameValue(live, next) && takeIncoming(path, base, live, next)) return next;
    return live;
}

export function mergePrefabNode(base: Node, live: DeepReadonly<Node>, next: Node, takeIncoming?: PrefabChoice): Node {
    return JSON.parse(JSON.stringify(merge(base, live, next, [], undefined, takeIncoming))) as Node;
}

/** Compare properties independently of insertion order in a JSON object. */
export function hasPrefabOverride(base: Node, live: DeepReadonly<Node>): boolean {
    let changed = false;
    merge(base, live, base, [], () => { changed = true; });
    return changed;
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
