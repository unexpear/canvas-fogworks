/**
 * @module Prefabs
 * @description Project-local reusable scenes and the links between templates and placed nodes.
 */

import type { Node } from "./Node";
import { ACTOR_NODE_LIMIT, validActorId } from "./ActorHierarchy";
import { isPlainObject, isValidNode } from "./NodeShape";
import type { ReadonlyDocument } from "./Document";

export const PREFAB_LIMIT = 128;
export const PREFAB_NODE_LIMIT = ACTOR_NODE_LIMIT;
export const PREFAB_TOTAL_NODE_LIMIT = 4096;
export const PREFAB_INSTANCE_LIMIT = 1024;
export const PREFAB_NAME_LIMIT = 128;

export interface ProjectPrefab {
    id: string;
    name: string;
    rootId: string;
    nodes: Node[];
    instances: PrefabBinding[];
}

export interface PrefabBinding {
    rootId: string;
    nodeIds: { templateId: string; nodeId: string }[];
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
    let nodeCount = 0;
    let instanceCount = 0;
    for (const prefab of prefabs) {
        if (!isPlainObject(prefab) || !validId(prefab.id) || ids.has(prefab.id)) {
            throw new Error("Invalid document: prefabs require unique, non-empty IDs.");
        }
        ids.add(prefab.id);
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
            if (!isPlainObject(instance) || !Array.isArray(instance.nodeIds) || instance.nodeIds.length !== nodes.size) {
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
}
