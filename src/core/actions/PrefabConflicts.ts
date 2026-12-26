/**
 * @module PrefabConflicts
 * @description Identify overlapping property edits and unsafe structural changes at each prefab occurrence.
 */
import type { DeepReadonly, ReadonlyDocument } from "../document/Document";
import type { Node } from "../document/Node";
import type { PrefabBinding, ProjectPrefab } from "../document/Prefabs";
import { actorReferences } from "../document/ActorHierarchy";
import { hasPrefabOverride, PrefabChoice } from "../document/PrefabInstances";
import { ConflictReview } from "./ConflictReview";

type Nodes = ReadonlyDocument["nodes"];

function valueLabel(value: unknown) {
    if (value === undefined) return "(unset)";
    const json = JSON.stringify(value);
    return json.length > 512 ? json.slice(0, 500) + "… (truncated)" : json;
}

function label(node: DeepReadonly<Node>) {
    return (node.name || node.type.replace(/^core\./, "")) + " · " + node.id.slice(0, 12);
}

/** Use template IDs in all three columns so repeated, identically named siblings can be compared. */
function outline(nodes: Nodes, rootId: string, ids?: Map<string, string>) {
    const lines: string[] = [];
    const visit = (id: string, depth: number) => {
        const node = nodes.get(id);
        if (!node || lines.length >= 256) return;
        const mapped = ids ? ids.get(id) : id;
        const tag = mapped ? mapped.slice(0, 8) : "added";
        lines.push("  ".repeat(Math.min(10, depth)) + (node.name || node.type.replace(/^core\./, "")).slice(0, 48) + " · " + tag);
        if (mapped) node.children.forEach(child => visit(child, depth + 1));
    };
    visit(rootId, 0);
    return lines.join("\n");
}

/** Collect references that cross instance boundaries once per affected scope, only for removals. */
export function outsideReferences(doc: ReadonlyDocument, host?: ProjectPrefab) {
    const owners = new Map<string, string>();
    const protectedIds = new Set<string>();
    const bindings = host ? host.nested ?? [] : doc.prefabs?.flatMap(p => p.instances) ?? [];
    for (const binding of bindings) for (const pair of binding.nodeIds) owners.set(pair.nodeId, binding.rootId);
    for (const node of host?.nodes ?? doc.nodes.values()) {
        for (const id of actorReferences(node)) {
            if (owners.has(id) && owners.get(id) !== owners.get(node.id)) protectedIds.add(id);
        }
    }
    if (!host) {
        for (const prefab of doc.prefabs ?? []) {
            const own = new Set(prefab.nodes.map(n => n.id));
            for (const node of prefab.nodes) for (const id of actorReferences(node)) {
                if (!own.has(id) && owners.has(id)) protectedIds.add(id);
            }
        }
        for (const graph of [...(doc.behaviorAssets ?? []).map(a => a.graph), ...(doc.behaviorFunctions ?? [])]) {
            for (const n of graph.nodes) if (n.kind === "action" && n.action.kind === "spawn") protectedIds.add(n.action.templateId);
        }
    }
    return protectedIds;
}

export function bindingReview(review: ConflictReview, before: ProjectPrefab, binding: PrefabBinding, live: Nodes, host?: ProjectPrefab) {
    const root = live.get(binding.rootId)!;
    const title = host ? `${before.name} inside ${host.name}` : `${before.name} in scene`;
    const where = `${title} · ${label(root)}`;
    const key = (...parts: unknown[]) => JSON.stringify(["prefab", host?.id, before.id, binding.rootId, ...parts]);
    const detach = { value: "detach", label: host ? "Unlink this branch in the parent and keep its contents"
        : "Detach this whole copy and keep its contents" };
    return {
        property(node: Node): PrefabChoice {
            return (path, base, local, incoming) => review.choose({
                key: key("property", node.id, path), title: `${label(node)} · ${path.join(".")}`, field: true,
                detail: where + ". Both sides edited this field.",
                base: valueLabel(base), local: valueLabel(local), incoming: valueLabel(incoming),
                options: [{ value: "local", label: "Keep local value" }, { value: "incoming", label: "Use incoming value" }]
            }) === "incoming";
        },
        hierarchy(next: ProjectPrefab) {
            const mapped = new Map(binding.nodeIds.map(pair => [pair.nodeId, pair.templateId]));
            const sameMembers = next.nodes.length === mapped.size &&
                next.nodes.every(node => binding.nodeIds.some(pair => pair.templateId === node.id));
            if (sameMembers) {
                const ids = new Map(binding.nodeIds.map(pair => [pair.templateId, pair.nodeId]));
                const agreed = next.nodes.every(node => {
                    const children = live.get(ids.get(node.id)!)!.children;
                    return node.children.length === children.length && node.children.every((id, i) => ids.get(id) === children[i]);
                });
                if (agreed) return { choice: "restore", additions: [] };
            }
            // Never pull in a node from elsewhere or erase another instance to repair a hierarchy.
            const inside = new Set<string>(), pending = [binding.rootId], additions: string[] = [];
            while (pending.length) {
                const id = pending.pop()!;
                if (inside.has(id)) break;
                inside.add(id);
                for (const child of live.get(id)!.children) {
                    if (mapped.has(child)) pending.push(child);
                    else additions.push(child);
                }
            }
            const complete = inside.size === mapped.size;
            const options = [detach];
            if (complete) {
                options.unshift({ value: "restore", label: additions.length
                    ? "Use incoming hierarchy and move added branches to the scene root" : "Use incoming hierarchy" });
                if (sameMembers) options.unshift({ value: "keep", label: "Keep local hierarchy and merge properties" });
            }
            const choice = review.choose({
                key: key("hierarchy"), title: where,
                detail: (complete ? "The local tree changed." : "A linked child left this branch. Move it back or detach the copy.") +
                    " Detaching preserves all nodes as independent content, including nested copies." +
                    (additions.length ? " Moving additions keeps their local coordinates." : ""),
                base: outline(new Map(before.nodes.map(n => [n.id, n])), before.rootId),
                local: outline(live, binding.rootId, mapped),
                incoming: outline(new Map(next.nodes.map(n => [n.id, n])), next.rootId), options
            });
            return { choice, additions };
        },
        deletion(deleted: Set<string>, prior: Map<string, Node>, referenced: Set<string>, survivors: Node[]) {
            const removed = [...deleted].map(id => live.get(id)!);
            // An override on a surviving sibling can still point into the removed branch.
            // Inspect the merged values so a source that cleared its own reference can sync.
            const internal = new Set(survivors.flatMap(n => [...actorReferences(n)]));
            const protectedNodes = removed.filter(n => n.entity?.player || referenced.has(n.id) || internal.has(n.id));
            const edited = removed.filter(n => hasPrefabOverride(prior.get(n.id)!, n));
            if (!protectedNodes.length && !edited.length) return false;
            const options = [detach];
            if (!protectedNodes.length) options.unshift({ value: "remove", label: "Remove these nodes and discard their overrides" });
            return review.choose({
                key: key("deletion"), title: where,
                detail: (protectedNodes.length ? "Player control or a reference protects this branch. " : "Removing this branch would discard local edits. ") +
                    "Unlinking keeps its contents as independent nodes, including nested copies.",
                local: (protectedNodes.length ? protectedNodes : edited).map(n => label(n)).join(", "),
                incoming: `Remove ${removed.length} node${removed.length === 1 ? "" : "s"}`, options
            }) === "detach";
        }
    };
}
