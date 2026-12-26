/**
 * @module SpawnHierarchy
 * @description Deterministic parent-first actor copies shared by both simulation profiles and save replay.
 */
import { actorHierarchyIds, ACTOR_NODE_LIMIT, remapActorNode, validActorId } from "../document/ActorHierarchy";
import type { DeepReadonly, ReadonlyDocument } from "../document/Document";
import type { Node } from "../document/Node";
import { positionPrefabRoot } from "../document/PrefabInstances";
import type { Position } from "./Interaction";

export const MAX_GAMEPLAY_SPAWNS = ACTOR_NODE_LIMIT;
type Profile = "2d" | "3d";
type Nodes = ReadonlyDocument["nodes"];
export interface Spawn2D { id: string; templateId: string; x: number; y: number; parentId?: string }
export interface SpawnRecord { id: string; templateId: string; position: Position }
type RecordLike = Spawn2D | SpawnRecord;

/** A simulated child needs an unambiguous stored position relative to its parent. */
export function parentRefusal2D(parent: DeepReadonly<Node>): string | null {
    const t = parent.transform;
    if (t && ((t.rotation ?? 0) !== 0 || (t.scaleX ?? 1) !== 1 || (t.scaleY ?? 1) !== 1)) {
        return `is inside "${parent.name ?? parent.id}", which is rotated or scaled`;
    }
    if (parent.layout && (parent.layout.container || parent.layout.grid)) {
        return `is inside "${parent.name ?? parent.id}", an auto-layout container whose children have no stored position`;
    }
    return null;
}

function templates(nodes: Nodes, rootId: string, profile: Profile) {
    const ids = actorHierarchyIds({ nodes }, rootId);
    if (profile === "3d" && !nodes.get(rootId)?.spatial3d) throw new Error("A 3D spawn needs a 3D root.");
    const depths = new Map<string, number>();
    return ids.map(id => {
        const node = nodes.get(id)!;
        const spatial = node.spatial3d;
        if (profile === "2d") {
            if (spatial) throw new Error("A 2D spawn cannot contain 3D nodes.");
            const depth = id === rootId ? 0 : depths.get(node.parent!)! + 1;
            if (depth > 64) throw new Error("A 2D spawn cannot exceed 64 parents.");
            depths.set(id, depth);
            const reason = node.children.length ? parentRefusal2D(node) : null;
            if (reason) throw new Error(`A spawn child ${reason}.`);
        } else if (spatial?.camera || spatial?.light || spatial?.environment) {
            throw new Error("A 3D spawn cannot contain cameras, lights or environments.");
        }
        return node;
    });
}

export function spawnTemplateError(doc: ReadonlyDocument, rootId: string, profile: Profile): string | null {
    try {
        templates(doc.nodes, rootId, profile);
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : "Invalid spawn hierarchy.";
    }
}

// Inline graphs and rules are remapped in the copied node. Shared graphs and functions
// keep their authored library identity (including suspended calls), so bind their spawn
// targets when an owner issues a command. These bindings are rebuilt on save replay.
const bindings = new WeakMap<object, ReadonlyMap<string, string>>();
export function spawnTemplateForOwner(doc: ReadonlyDocument, owner: string, templateId: string): string {
    const entity = doc.nodes.get(owner)?.entity;
    return (entity && bindings.get(entity)?.get(templateId)) ?? templateId;
}

interface Actor {
    records: SpawnRecord[];
    nodes: Map<string, Node>;
}

function copyActor(source: DeepReadonly<Node>[], records: SpawnRecord[]): Actor {
    const ids = new Map(records.map(s => [s.templateId, s.id]));
    const nodes = new Map<string, Node>();
    for (const [i, template] of source.entries()) {
        const { position } = records[i];
        const node = remapActorNode(template, ids, i === 0 ? null : ids.get(template.parent!)!);
        if (i === 0) node.hidden = node.spatial3d ? false : undefined;
        if (node.spatial3d) node.spatial3d.transform.position = { ...position };
        else positionPrefabRoot(node, position.x, position.y);
        if (node.entity) {
            if (node.entity.player) node.entity.player = false;
            const inherited = template.entity && bindings.get(template.entity);
            // A template can itself be an earlier actor's hidden child. Keep its references
            // to the containing actor and rebind any nodes copied into this new subtree.
            if (inherited) {
                const local = new Map(ids);
                for (const [authored, instance] of inherited) local.set(authored, ids.get(instance) ?? instance);
                bindings.set(node.entity, local);
            } else bindings.set(node.entity, ids);
        }
        nodes.set(node.id, node);
    }
    return { records, nodes };
}

function instanceId(profile: Profile, templateId: string, index: number) {
    return profile === "3d" ? `runtime-spawn-${index}` : `${templateId}#${index}`;
}

/** Validate the entire tree and every generated ID before creating any world state. */
export function planSpawn(doc: ReadonlyDocument, rootId: string, profile: Profile, index: number, at: Position): Actor {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_GAMEPLAY_SPAWNS) throw new Error("Runtime spawn limit of 256 nodes exceeded.");
    const source = templates(doc.nodes, rootId, profile);
    if (index + source.length > MAX_GAMEPLAY_SPAWNS) throw new Error("Runtime spawn limit of 256 nodes exceeded.");
    const records = source.map((node, i) => {
        const id = instanceId(profile, node.id, index + i);
        if (!validActorId(id) || doc.nodes.has(id)) throw new Error("Spawn ID conflict.");
        const { x, y } = node.geometry;
        const position = i === 0 ? at : node.spatial3d?.transform.position ?? { x, y, z: 0 };
        if (![position.x, position.y, position.z].every(Number.isFinite)) throw new Error("Invalid spawn position.");
        return { id, templateId: node.id, position: { ...position } };
    });
    return copyActor(source, records);
}

// Avoid cloning materials, tiles and graphs every frame. A new document node or a
// changed record invalidates that actor, including any later actor copied from it.
const copies = new WeakMap<RecordLike, { profile: Profile; source: DeepReadonly<Node>[]; actor: Actor }>();

/** Saves contain only ordered IDs and local positions. Reconstruct complete subtrees
 * from trusted templates. A child template can refer only to a previously built actor. */
export function projectSpawns(doc: ReadonlyDocument, spawns: readonly RecordLike[], profile: Profile, strict = false): ReadonlyDocument {
    if (!spawns.length) return doc;
    if (spawns.length > MAX_GAMEPLAY_SPAWNS) throw new Error("Runtime spawn limit of 256 nodes exceeded.");
    const nodes = new Map(doc.nodes), roots = [...doc.rootNodeUuids];
    for (let index = 0; index < spawns.length;) {
        const first = spawns[index], prior = copies.get(first);
        try {
            const cached = !strict && prior?.profile === profile && prior.source.every(n => nodes.get(n.id) === n) ? prior : undefined;
            const source = cached?.source ?? templates(nodes, first.templateId, profile);
            let reusable = !!cached;
            const records = source.map((node, i) => {
                const s = spawns[index + i];
                if (!s || node.id !== s.templateId || s.id !== instanceId(profile, node.id, index + i) ||
                    !validActorId(s.id) || nodes.has(s.id)) throw new Error("Invalid spawn order or ID.");
                const position = "position" in s ? s.position : { x: s.x, y: s.y, z: 0 };
                const previous = cached?.actor.records[i].position;
                if (!previous || previous.x !== position.x || previous.y !== position.y || previous.z !== position.z) reusable = false;
                return { id: s.id, templateId: s.templateId, position: { ...position } };
            });
            const actor = reusable ? cached!.actor : copyActor(source, records);
            if (!reusable) copies.set(first, { profile, source, actor });
            for (const [id, node] of actor.nodes) nodes.set(id, node);
            roots.push(first.id);
            index += source.length;
        } catch {
            if (strict) throw new Error("Invalid saved template/instance reference.");
            // Editor documents can change mid-run. A removed template stays inert.
            index++;
        }
    }
    return nodes.size === doc.nodes.size ? doc : { ...doc, nodes, rootNodeUuids: roots };
}
