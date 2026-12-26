/**
 * @module Prefabs
 * @description Project-local reusable scenes and the links between templates and placed nodes.
 */

import { validPrefabPath } from "./prefabPath";
import type { Node } from "./Node";
import { ACTOR_NODE_LIMIT, validActorId } from "./ActorHierarchy";
import { isPlainObject, isValidNode } from "./NodeShape";
import type { ReadonlyDocument } from "./Document";

export { validPrefabPath };
export const PREFAB_LIMIT = 128;
export const PREFAB_NODE_LIMIT = ACTOR_NODE_LIMIT;
export const PREFAB_TOTAL_NODE_LIMIT = 4096;
export const PREFAB_INSTANCE_LIMIT = 1024;
export const PREFAB_NAME_LIMIT = 128;
export const PREFAB_DEPTH_LIMIT = 16;

export interface PrefabSource {
    path: string;
    digest: string;
}

export interface ProjectPrefab {
    id: string;
    name: string;
    rootId: string;
    nodes: Node[];
    instances: PrefabBinding[];
    /** IDs in these mappings refer to nodes in this template, never the live scene. */
    nested?: NestedPrefab[];
    source?: PrefabSource;
}

export interface PrefabBinding {
    /** A hidden placement dedicated to Play. Its visibility stays local to this scene. */
    spawnTemplate?: boolean;
    rootId: string;
    nodeIds: { templateId: string; nodeId: string }[];
}

export interface NestedPrefab extends PrefabBinding {
    prefabId: string;
}

/** Visit dependencies first. A template may occur in many parents or multiple times in one. */
export function prefabOrder(library: readonly ProjectPrefab[]): ProjectPrefab[] {
    const byId = new Map(library.map(p => [p.id, p]));
    const active = new Set<string>(), depths = new Map<string, number>(), result: ProjectPrefab[] = [];
    const visit = (id: string): number => {
        const prefab = byId.get(id);
        if (!prefab) throw new Error("Missing nested prefab definition.");
        if (active.has(id)) throw new Error("Nesting would create a prefab cycle.");
        const known = depths.get(id);
        if (known) return known;
        active.add(id);
        let depth = 1;
        for (const child of prefab.nested ?? []) depth = Math.max(depth, 1 + visit(child.prefabId));
        if (depth > PREFAB_DEPTH_LIMIT) throw new Error(`Nesting exceeds ${PREFAB_DEPTH_LIMIT} prefab levels.`);
        active.delete(id);
        depths.set(id, depth);
        result.push(prefab);
        return depth;
    };
    for (const prefab of library) visit(prefab.id);
    return result;
}

function validId(id: unknown): id is string {
    return validActorId(id) && !!id.trim();
}

/**
 * Each template owns one tree and a private ID space. Bindings may point to deleted nodes,
 * so ordinary edits can never prevent reopening a scene. A live ID may belong to only one
 * binding, even across different prefabs.
 */
export function validatePrefabs(
    prefabs: ReadonlyDocument["prefabs"],
    checkTree: (nodes: Map<string, Node>, rootId: string) => void
): void {
    if (prefabs === undefined) return;
    if (!Array.isArray(prefabs) || prefabs.length > PREFAB_LIMIT) {
        throw new Error(`Invalid document: prefabs must be an array of at most ${PREFAB_LIMIT} entries.`);
    }
    const ids = new Set<string>();
    const bound = new Set<string>();
    const sources = new Set<string>();
    let nodeCount = 0;
    let instanceCount = 0;
    for (const prefab of prefabs) {
        if (!isPlainObject(prefab) || !validId(prefab.id) || ids.has(prefab.id)) {
            throw new Error("Invalid document: prefabs require unique, non-empty IDs.");
        }
        ids.add(prefab.id);
        if (prefab.source !== undefined) {
            const source = prefab.source;
            if (!isPlainObject(source) || !validPrefabPath(source.path) || sources.has(source.path) ||
                typeof source.digest !== "string" || !/^[0-9a-f]{64}$/.test(source.digest)) {
                throw new Error("Invalid or duplicate linked prefab scene source.");
            }
            sources.add(source.path);
        }
        if (prefab.nested !== undefined && (!Array.isArray(prefab.nested) || prefab.nested.length > PREFAB_NODE_LIMIT ||
            prefab.nested.some((child: unknown) => !isPlainObject(child)) || (prefab.source && prefab.nested.length))) {
            throw new Error("Invalid nested prefab list. Unlink external scenes before nesting inside them.");
        }
        if (typeof prefab.name !== "string" || !prefab.name.trim() || prefab.name.length > PREFAB_NAME_LIMIT) {
            throw new Error(`Invalid document: prefab name must contain 1 to ${PREFAB_NAME_LIMIT} characters.`);
        }
        if (!Array.isArray(prefab.nodes) || !prefab.nodes.length || prefab.nodes.length > PREFAB_NODE_LIMIT) {
            throw new Error(`Invalid document: each prefab requires 1 to ${PREFAB_NODE_LIMIT} nodes.`);
        }
        nodeCount += prefab.nodes.length;
        if (nodeCount > PREFAB_TOTAL_NODE_LIMIT) {
            throw new Error(`Invalid document: prefab library exceeds ${PREFAB_TOTAL_NODE_LIMIT} nodes.`);
        }
        const nodes = new Map<string, Node>();
        for (const node of prefab.nodes) {
            if (!isValidNode(node) || !validId(node.id) || nodes.has(node.id)) {
                throw new Error(`Invalid document: malformed or duplicate node in prefab "${prefab.id}".`);
            }
            nodes.set(node.id, node);
        }
        if (!nodes.has(prefab.rootId)) throw new Error(`Invalid document: missing root in prefab "${prefab.id}".`);
        checkTree(nodes, prefab.rootId);

        if (!Array.isArray(prefab.instances)) throw new Error("Invalid document: prefab instances must be an array.");
        instanceCount += prefab.instances.length;
        if (instanceCount > PREFAB_INSTANCE_LIMIT) {
            throw new Error(`Invalid document: at most ${PREFAB_INSTANCE_LIMIT} prefab instances per project.`);
        }
        for (const instance of prefab.instances) {
            if (!isPlainObject(instance) || (instance.spawnTemplate !== undefined && typeof instance.spawnTemplate !== "boolean") || !Array.isArray(instance.nodeIds) || instance.nodeIds.length !== nodes.size) {
                throw new Error("Invalid document: incomplete prefab instance mapping.");
            }
            const mapped = new Set<string>();
            for (const pair of instance.nodeIds) {
                if (!isPlainObject(pair) || !nodes.has(pair.templateId) || mapped.has(pair.templateId) ||
                    !validId(pair.nodeId) || bound.has(pair.nodeId)) {
                    throw new Error("Invalid document: invalid or overlapping prefab instance mapping.");
                }
                if (pair.templateId === prefab.rootId && pair.nodeId !== instance.rootId) {
                    throw new Error("Invalid document: prefab instance root does not match its mapping.");
                }
                mapped.add(pair.templateId);
                bound.add(pair.nodeId);
            }
        }
    }
    // Each direct dependency must cover exactly one non-overlapping subtree in its host.
    // Top-level bindings stay disjoint even when many levels are composed together.
    const byId = new Map<string, ProjectPrefab>(prefabs.map(p => [p.id, p]));
    for (const host of prefabOrder(prefabs)) {
        if (!host.nested?.length) continue;
        const occupied = new Set<string>(), nodes = new Map(host.nodes.map(n => [n.id, n]));
        for (const nested of host.nested) {
            const child = byId.get(nested.prefabId)!;
            if (!Array.isArray(nested.nodeIds) || nested.nodeIds.length !== child.nodes.length ||
                nested.rootId === host.rootId || nested.spawnTemplate !== undefined) {
                throw new Error("Invalid nested prefab mapping.");
            }
            const map = new Map<string, string>();
            for (const pair of nested.nodeIds) {
                if (!isPlainObject(pair) || !nodes.has(pair.nodeId) || occupied.has(pair.nodeId) || map.has(pair.templateId)) {
                    throw new Error("Invalid or overlapping nested prefab nodes.");
                }
                map.set(pair.templateId, pair.nodeId);
                occupied.add(pair.nodeId);
            }
            if (map.get(child.rootId) !== nested.rootId) throw new Error("Invalid nested prefab root.");
            for (const template of child.nodes) {
                const stored = nodes.get(map.get(template.id)!);
                if (!stored || !stored.parent || stored.children.length !== template.children.length ||
                    template.children.some((id, i) => map.get(id) !== stored.children[i])) {
                    throw new Error("Nested prefab links must match the stored subtree.");
                }
            }
        }
    }
}
