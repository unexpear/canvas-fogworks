/** @module Gameplay3D @description Transient 3D authored commands, bounded template instances, interaction, checkpoint respawn and embedded sound cues. */
import type { ReadonlyDocument } from "../document/Document";
import { dropHidden } from "../document/Components";
import type { GameplayRule } from "../document/Gameplay";
import { Entity, playerEntityId } from "../document/Entity";
import type { Body3D, World3DState } from "./World3D";
import { bodiesOverlap3D, bodyGeometry3D, bodyWorldPosition3D, poseBoneBodies3D, worldDisplacement3D } from "./BodyContact3D";
import { commandRagdoll3D } from "./Ragdoll3D";
import { interactionTarget, Position } from "./Interaction";
import { tickBehaviors, BehaviorEvent } from "./BehaviorRuntime";
import { resolveBehavior } from "../document/BehaviorAssets";
import { behaviorEvents } from "../document/BehaviorGraph";
import { planSpawn, projectSpawns, SpawnRecord, spawnTemplateForOwner } from "./SpawnHierarchy";
export type Spawn3D = SpawnRecord;
export { MAX_GAMEPLAY_SPAWNS } from "./SpawnHierarchy";
export interface Checkpoint { playerId: string; position: Position }
/** Cues retained from one rules pass. The host plays them; the next step does not. */
export const MAX_RULE_SOUNDS = 32;

/** An enter/leave handler gives a collider with no explicit body an area to walk through. */
export function hasAreaEvents3D(doc: ReadonlyDocument, entity?: Entity): boolean {
    if (!entity) return false;
    const area = ({ event }: { event: string }) => event === "enter" || event === "leave";
    return !!entity.rules?.some(area) || behaviorEvents(resolveBehavior(doc, entity)).some(area);
}

/** A plain group has no transform of its own. Its interactions and Logic use the
 * nearest spatial ancestor, just like the group's descendant colliders. */
function positionOf(doc: ReadonlyDocument, world: World3DState, id: string): Position | undefined {
    const direct = world.bodies.get(id);
    if (direct) return bodyWorldPosition3D(world.bodies, direct);
    const seen = new Set<string>();
    let node = doc.nodes.get(id);
    while (node?.parent && !node.spatial3d && !node.hidden && !world.despawned?.has(node.id)) {
        if (seen.has(node.id)) break;
        seen.add(node.id);
        const parent = world.bodies.get(node.parent);
        if (parent) return bodyWorldPosition3D(world.bodies, parent);
        node = doc.nodes.get(node.parent);
    }
    return undefined;
}

interface RuleEvent3D {
    self: string;
    other: string | null;
    event: GameplayRule["event"];
    rules?: readonly GameplayRule[];
    allowRemoved?: boolean;
    /** Legacy rules use continuous contact. Logic receives only the beginning of each contact. */
    continuingContact?: boolean;
}

export function materializeGameplay3D(doc: ReadonlyDocument, world: World3DState): ReadonlyDocument {
    const all = projectSpawns(doc, world.spawns ?? [], "3d");
    if (!world.despawned?.size) return all;
    const nodes = new Map(all.nodes);
    for (const id of world.despawned) {
        const node = nodes.get(id);
        if (node) nodes.set(id, { ...node, hidden: true });
    }
    return { ...all, nodes };
}

/** The same body construction is used for new actors and restored checkpoints. */
export function spawnBodies3D(doc: ReadonlyDocument, spawns: readonly Spawn3D[], bodies: Map<string, Body3D>) {
    const active = dropHidden(doc);
    for (const { id } of spawns) {
        const node = active.nodes.get(id);
        if (!node?.spatial3d) continue;
        const { transform, collider } = node.spatial3d;
        bodies.set(id, { nodeId: id, ...bodyGeometry3D(active, id),
            transform: { position: { ...transform.position }, rotation: { ...transform.rotation }, scale: { ...transform.scale } },
            collider: collider ?? null, dynamic: node.entity?.body === "dynamic", velocity: { x: 0, y: 0, z: 0 } });
    }
}

export function applyRules3D(doc: ReadonlyDocument, initial: World3DState,
    events: readonly RuleEvent3D[], commandsOnly=false,lifecycle=false): World3DState {
    const controlled = playerEntityId(doc.nodes.values()); let world = initial;
    const live = projectSpawns(doc, initial.spawns ?? [], "3d"), diagnostics = [...(initial.diagnostics ?? [])];
    const sounds: { source: string; volume: number }[] = [...(initial.sounds ?? [])];
    for (const event of events.slice(0, 4096)) {
        if (world.despawned?.has(event.self)&&!event.allowRemoved) continue;
        const entity = live.nodes.get(event.self)?.entity;
        for (const rule of event.rules ?? entity?.rules ?? []) {
            if (rule.event !== event.event || (rule.other === "player" && event.other !== controlled)) continue;
            const id = rule.target === "self" ? event.self : event.other;
            const target = id ? world.bodies.get(id) : undefined, action = rule.action;
            if (event.event === "interact") {
                const a = positionOf(live, world, event.self), b = event.other ? positionOf(live, world, event.other) : undefined;
                if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > (rule.range ?? 2)) continue;
            }
            if (action.kind === "win" || action.kind === "lose") {
                if (world.outcome === "running") world = { ...world, outcome: action.kind === "win" ? "won" : "lost" };
            } else if (action.kind === "score") {
                const tallies = new Map(world.tallies); if (!tallies.has(action.key) && tallies.size >= 256) continue;
                tallies.set(action.key, Math.min(1_000_000_000, (tallies.get(action.key) ?? 0) + 1)); world = { ...world, tallies };
            } else if (action.kind === "checkpoint") {
                const player = controlled ? world.bodies.get(controlled) : undefined;
                if (player) world = { ...world, checkpoint: { playerId: controlled!, position: { ...player.transform.position } } };
            } else if (action.kind === "spawn") {
                const position = id && positionOf(live, world, id);
                if (!position) { diagnostics.push("Spawn requires a live target."); continue; }
                try {
                    const spawns = world.spawns ?? [];
                    const templateId = spawnTemplateForOwner(live, event.self, action.templateId);
                    const actor = planSpawn(live, templateId, "3d", spawns.length, position);
                    if (actor.records.some(s => world.bodies.has(s.id))) throw new Error("Spawn ID conflict.");
                    const bodies = new Map(world.bodies);
                    const spawned = { ...live, nodes: actor.nodes, rootNodeUuids: [actor.records[0].id] };
                    spawnBodies3D(spawned, actor.records, bodies);
                    poseBoneBodies3D(spawned, bodies, world, actor.records.map(record => record.id), diagnostics);
                    world = { ...world, bodies, spawns: [...spawns, ...actor.records] };
                } catch (error) {
                    diagnostics.push(error instanceof Error ? error.message : "Invalid 3D spawn.");
                }
            } else if (action.kind === "despawn" && id && (target || positionOf(live, world, id))) {
                const removed = new Set<string>(), pending = [id];
                while (pending.length) { const child = pending.pop()!; if (removed.has(child)) continue;
                    removed.add(child); pending.push(...(live.nodes.get(child)?.children ?? [])); }
                if (world.cameraNodeId && removed.has(world.cameraNodeId)) { diagnostics.push("Cannot despawn the active camera."); continue; }
                const bodies = new Map(world.bodies), despawned = new Set(world.despawned);
                for (const child of removed) { bodies.delete(child); despawned.add(child); } world = { ...world, bodies, despawned };
            } else if (action.kind === "velocity" && id && target) {
                const bodies = new Map(world.bodies);
                const ragdoll = target.ragdoll && commandRagdoll3D(target.ragdoll, worldDisplacement3D(bodies,target,
                    { x:action.x-target.velocity.x, y:action.y-target.velocity.y, z:0 }));
                bodies.set(id, { ...target, velocity: { x: action.x, y: action.y, z: target.velocity.z },
                    ...(ragdoll && {ragdoll}) });
                world = { ...world, bodies };
            } else if (action.kind === "sound") {
                if (sounds.length < MAX_RULE_SOUNDS) sounds.push({ source: action.source, volume: action.volume });
            }
        }
    }
    world = diagnostics.length ? { ...world, diagnostics: diagnostics.slice(0, 64) } : world;
    if (sounds.length) world = { ...world, sounds: sounds.slice(0, MAX_RULE_SOUNDS) };
    else if (world.sounds) { const cleared = { ...world }; delete cleared.sounds; world = cleared; }
    if (commandsOnly) return world;
    const graphEvents = events.filter(e => !e.continuingContact).map(e => ({ owner: e.self, other: e.other, event: e.event }));
    return advanceBehaviors3D(doc, world, graphEvents, undefined, lifecycle);
}

export function stepRules3D(doc: ReadonlyDocument, previous: World3DState, world: World3DState,
                            impacts?: ReadonlySet<string>): World3DState {
    const contacts: [string, string][] = [], events: RuleEvent3D[] = [];
    const old = new Set((previous.gameplayContacts ?? []).map(pair => JSON.stringify(pair)));
    const live = materializeGameplay3D(doc, world);
    if (previous.time === 0) for (const node of live.nodes.values()) if (!node.hidden && world.bodies.has(node.id)) events.push({ self: node.id, other: null, event: "start" });
    for (const [self, a] of world.bodies) {
        const entity = live.nodes.get(self)?.entity;
        if (!entity?.rules?.length && !behaviorEvents(resolveBehavior(live,entity)).length) continue;
        for (const [other, b] of world.bodies) {
            if (contacts.length >= 4096) break;
            if (self === other || (!b.dynamic && !b.ragdoll?.links)) continue;
            // The solver has already separated the bodies by the time rules run.
            if (!impacts?.has(JSON.stringify([self,other])) && !bodiesOverlap3D(world.bodies,a,b)) continue;
            contacts.push([self, other]);
            if (!old.has(JSON.stringify([self, other]))) {
                events.push({ self, other, event: "contact" }, { self, other, event: "enter" });
            } else if (entity?.rules?.some(rule => rule.event === "contact")) {
                events.push({ self, other, event: "contact", continuingContact: true });
            }
        }
    }
    const current = new Set(contacts.map(pair => JSON.stringify(pair)));
    for (const [self, other] of previous.gameplayContacts ?? []) if (!current.has(JSON.stringify([self, other]))) {
        events.push({ self, other, event: "leave" }, { self, other, event: "separate" });
    }
    return applyRules3D(doc, { ...world, gameplayContacts: contacts }, events,false,true);
}
export function interact3D(doc: ReadonlyDocument, world: World3DState, controlled: string): World3DState {
    if (world.behaviorState?.debug.paused || world.outcome !== "running" || world.transitionTo) return world;
    const live = materializeGameplay3D(doc, world);
    const target = interactionTarget(live, controlled, id => positionOf(live, world, id), 2);
    return target ? applyRules3D(doc, world, [{ self: target, other: controlled, event: "interact" }]) : world;
}
export function checkpoint3D(world: World3DState, playerId: string): World3DState {
    const body = world.bodies.get(playerId); if (!body) throw new Error("No live player to checkpoint.");
    return { ...world, checkpoint: { playerId, position: { ...body.transform.position } } };
}
export function respawnCheckpoint3D(world: World3DState, doc?: ReadonlyDocument): World3DState {
    const checkpoint = world.checkpoint, node = checkpoint && doc?.nodes.get(checkpoint.playerId);
    const body = checkpoint && (world.bodies.get(checkpoint.playerId) ?? (node?.spatial3d ? { nodeId: node.id, ...bodyGeometry3D(doc!,node.id), transform: node.spatial3d.transform,
        collider: node.spatial3d.collider ?? null, dynamic: node.entity?.body === "dynamic", velocity: { x: 0,y: 0,z: 0 } } : undefined));
    if (!checkpoint || !body) throw new Error("No checkpoint with a live player.");
    const bodies = new Map(world.bodies), camera = world.cameraNodeId ? bodies.get(world.cameraNodeId) : undefined;
    if (camera && camera !== body) bodies.set(camera.nodeId, { ...camera, transform: { ...camera.transform, position: {
        x: camera.transform.position.x + checkpoint.position.x - body.transform.position.x,
        y: camera.transform.position.y + checkpoint.position.y - body.transform.position.y,
        z: camera.transform.position.z + checkpoint.position.z - body.transform.position.z } } });
    const respawned: Body3D = { ...body, transform: { ...body.transform, position: { ...checkpoint.position } }, velocity: { x: 0, y: 0, z: 0 } };
    if (doc) delete respawned.ragdoll;
    bodies.set(checkpoint.playerId, respawned);
    if (doc) poseBoneBodies3D(doc, bodies, world, [checkpoint.playerId]);
    const despawned = new Set(world.despawned); despawned.delete(checkpoint.playerId);
    return { ...world, bodies, despawned, outcome: "running", transitionTo: null, accumulator: 0, gameplayContacts: [] };
}

/** Shared scheduler, also used by the editor instruction-step control. */
export function advanceBehaviors3D(doc:ReadonlyDocument,world:World3DState,events:readonly BehaviorEvent[]=[],mode?:"step",lifecycle=false):World3DState {
    if(world.outcome!=="running"||world.transitionTo)return world;
    const live=materializeGameplay3D(doc,world);
    const all=world.despawned?.size ? dropHidden(materializeGameplay3D(doc,{...world,despawned:new Set()})) : live;
    const retired=new Map([...(world.despawned??[])].flatMap(id=>{const node=all.nodes.get(id),graph=resolveBehavior(all,node?.entity);return node&&!node.hidden&&graph?[[id,graph] as const]:[];}));
    const result=tickBehaviors({doc:live,state:world.behaviorState,time:world.time,events,controlled:playerEntityId(live.nodes.values()),
        position:id=>positionOf(live, world,id),tallies:world.tallies??new Map(),profile:"3d",mode,...(lifecycle?{lifecycle:{spawned:(world.spawns??[]).map(s=>s.id),retired}}:{})});
    return applyRules3D(doc,{...world,behaviorState:result.state},result.requests.map(r=>({self:r.owner,other:r.other,event:"start",rules:[r.rule],allowRemoved:r.retired})),true);
}
