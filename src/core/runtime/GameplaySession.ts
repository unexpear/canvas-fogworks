/**
 * @module GameplaySession
 * @description Shared fixed-step gameplay execution for editor and exported games, with transient commands and audio requests.
 */
import type { DeepReadonly, ReadonlyDocument } from "../document/Document";
import type { Node } from "../document/Node";
import { dropHidden } from "../document/Components";
import { GameplayRule } from "../document/Gameplay";
import { projectSpawns, spawnTemplateForOwner } from "./SpawnHierarchy";
import { applyCells, applySpawns, applyCommands, applyWorld, planSpawn2D, stepWorld, worldOffsetOf, WorldState, RuntimeCommand } from "./World";
import { marioRules, RuleContext } from "./Rules";
import { animateWorld2D } from "./AnimationWorld";
import { interactionTarget } from "./Interaction";
import { tickBehaviors, BehaviorEvent, BehaviorRequest } from "./BehaviorRuntime";
import { resolveBehavior } from "../document/BehaviorAssets";

/** Keep template data available while excluding retired subtrees from gameplay. */
function hideDespawned(doc: ReadonlyDocument, world: WorldState): ReadonlyDocument {
    if (world.despawned.size === 0) return doc;
    let nodes: Map<string, DeepReadonly<Node>> | undefined;
    for (const id of world.despawned) {
        const node = doc.nodes.get(id);
        if (!node || node.hidden) continue;
        nodes ??= new Map(doc.nodes);
        nodes.set(id, { ...node, hidden: true });
    }
    return nodes ? { ...doc, nodes } : doc;
}

export interface SoundRequest { source: string; volume: number; }
export function authoredCommands(doc: ReadonlyDocument, world: WorldState, controlled: string | null, start: boolean, interaction?: string, requests?: readonly BehaviorRequest[]) {
    const active = requests ? doc : dropHidden(hideDespawned(doc, world));
    return commandsForActors(doc, active, world, controlled, start, interaction, requests);
}

// Only active actors can own rules. A spawn action still resolves its hidden
// template against the complete document, including any reserved node ids.
function commandsForActors(doc: ReadonlyDocument, active: ReadonlyDocument, world: WorldState,
    controlled: string | null, start: boolean, interaction?: string, requests?: readonly BehaviorRequest[]) {
    const commands: RuntimeCommand[] = [], sounds: SoundRequest[] = [];
    let spawnIndex = world.spawns.length;
    const run = (rule: GameplayRule, self: string, other: string | null) => {
        if (rule.other === "player" && other !== controlled) return;
        const bodyId = rule.target === "self" ? self : other;
        const action = rule.action;
        switch (action.kind) {
            case "win": commands.push({ kind: "endRun", outcome: "won" }); break;
            case "lose": commands.push({ kind: "endRun", outcome: "lost" }); break;
            case "score": commands.push({ kind: "tally", key: action.key }); break;
            case "despawn": if (bodyId) commands.push({ kind: "despawn", bodyId }); break;
            case "velocity": if (bodyId) commands.push({ kind: "setVelocity", bodyId, vx: action.x, vy: action.y }); break;
            case "sound": sounds.push({ source: action.source, volume: action.volume }); break;
            case "checkpoint": if (controlled) commands.push({ kind: "checkpoint", playerId: controlled }); break;
            case "spawn": {
                if (!bodyId || world.despawned.has(bodyId)) break;
                const target = doc.nodes.get(bodyId), offset = worldOffsetOf(doc, bodyId, world);
                if (!target || !offset) break;
                const body = world.bodies.get(bodyId);
                const templateId = spawnTemplateForOwner(doc, self, action.templateId);
                const batch = planSpawn2D(doc, templateId, spawnIndex,
                    body?.x ?? target.geometry.x + offset.dx, body?.y ?? target.geometry.y + offset.dy);
                spawnIndex += batch.length;
                commands.push(...batch);
                break;
            }
        }
    };
    if (world.outcome !== "running") return { commands, sounds };
    if (requests) { for (const request of requests) run(request.rule, request.owner, request.other); return {commands,sounds}; }
    const eventsByOwner = new Map<string, typeof world.events[number][]>();
    for (const event of world.events) {
        const events = eventsByOwner.get(event.nodeId) ?? []; events.push(event); eventsByOwner.set(event.nodeId, events);
    }
    for (const node of active.nodes.values()) {
        for (const rule of node.entity?.rules ?? []) {
            if (interaction) {
                if (node.id === interaction && rule.event === "interact" && controlled) {
                    const origin = position2D(doc, world, controlled), target = position2D(doc, world, node.id);
                    if (origin && target && Math.hypot(origin.x-target.x, origin.y-target.y) <= (rule.range ?? 96)) run(rule, node.id, controlled);
                }
                continue;
            }
            if (rule.event === "start") { if (start) run(rule, node.id, null); continue; }
            for (const event of eventsByOwner.get(node.id) ?? []) {
                if (event.nodeId === node.id && event.kind === rule.event) run(rule, node.id, event.bodyId);
            }
        }

    }
    return { commands, sounds };
}

function position2D(doc: ReadonlyDocument, world: WorldState, id: string) {
    if (world.despawned.has(id)) return undefined;
    const node = doc.nodes.get(id), offset = worldOffsetOf(doc, id, world), body = world.bodies.get(id);
    return node && offset ? { x: (body?.x ?? node.geometry.x + offset.dx) + node.geometry.width / 2,
        y: (body?.y ?? node.geometry.y + offset.dy) + node.geometry.height / 2, z: 0 } : undefined;
}
export function interactGameplay2D(doc: ReadonlyDocument, world: WorldState, controlled: string | null) {
    if (world.behaviorState?.debug.paused || !controlled || world.outcome !== "running" || world.transitionTo) return { world, sounds: [] as SoundRequest[] };
    const templates = projectSpawns(doc, world.spawns, "2d");
    const live = hideDespawned(applyCells(templates, world), world);
    const target = interactionTarget(live, controlled, id => position2D(live, world, id), 96);
    if (!target) return { world, sounds: [] as SoundRequest[] };
    const result = commandsForActors(templates, dropHidden(live), world, controlled, false, target);
    const graph = advanceBehaviors2D(doc, applyCommands(world, result.commands), controlled, [{owner:target,other:controlled,event:"interact"}]);
    return { world:graph.world, sounds:[...result.sounds,...graph.sounds] };
}

/** Physics, authored commands, compatibility platformer policy, then animation—once per fixed step. */
// Graph-free levels can skip building a second actor list and scheduling fibers.
// A saved job, debugger session or spawn still needs its lifecycle bookkeeping.
function needsBehaviorTick(doc: ReadonlyDocument, world: WorldState): boolean {
    if (world.behaviorState || world.spawns.length) return true;
    for (const node of doc.nodes.values()) {
        if (node.entity?.behavior || node.entity?.behaviorAssetId) return true;
    }
    return false;
}

export function stepGameplay(doc: ReadonlyDocument, previous: WorldState, context: RuleContext) {
    // A single host frame can request several steps. A previous step in this same
    // frame may already have ended the run or handed off to another level.
    if (previous.behaviorState?.debug.paused || previous.outcome !== "running" || previous.transitionTo) {
        return { world: previous, commands: [], sounds: [] };
    }
    const live = applyCells(applySpawns(doc, previous), previous);
    // Platforms, regions and tile colliders are derived from the document, so
    // removing a dynamic body alone cannot remove their physical effects.
    // Descendant platforms and regions inherit a moving parent's live position.
    const projected = previous.spawns.some(s => s.parentId) ? applyWorld(live, previous) : live;
    const active = dropHidden(hideDespawned(projected, previous));
    let world = stepWorld(active, previous, { input: context.input, controlled: context.controlled });
    // Despawning part of an instance changes visibility, never the template used
    // by a later spawn. Save replay reconstructs that same complete hierarchy.
    const templates = previous.despawned.size ? projectSpawns(doc, previous.spawns, "2d") : live;
    const authored = commandsForActors(templates, active, world, context.controlled, previous.time === 0);
    const policy = context.controlled ? live.nodes.get(context.controlled)?.entity?.rulePolicy : undefined;
    const spawnIndex = world.spawns.length + authored.commands.filter(c => c.kind === "spawn").length;
    const commands = [...authored.commands, ...(policy === "authored" ? [] : marioRules(live, world, context, spawnIndex))];
    world = animateWorld2D(active, applyCommands(world, commands));
    if (!needsBehaviorTick(doc, world)) return { world, commands, sounds: authored.sounds };
    const events: BehaviorEvent[] = world.events.flatMap(e=>e.kind==="bump"?[]:[{owner:e.nodeId,other:e.bodyId,event:e.kind}]);
    if(previous.time===0) events.unshift(...[...active.nodes.values()].filter(node=>resolveBehavior(active,node.entity)?.enabled).map(node=>({owner:node.id,other:null,event:"start" as const})));
    const graph = advanceBehaviors2D(doc,world,context.controlled,events,undefined,true);
    return {world:graph.world,commands:[...commands,...graph.commands],sounds:[...authored.sounds,...graph.sounds]};
}

/** Resume graph fibers without advancing physics; step mode executes one instruction. */
export function advanceBehaviors2D(doc:ReadonlyDocument,world:WorldState,controlled:string|null,events:readonly BehaviorEvent[]=[],mode?:"step",lifecycle=false) {
    if(world.outcome!=="running"||world.transitionTo) return {world,commands:[] as RuntimeCommand[],sounds:[] as SoundRequest[]};
    const templates = projectSpawns(doc, world.spawns, "2d");
    const live = hideDespawned(applyCells(templates, world), world);
    const all = world.despawned.size ? dropHidden(templates) : templates;
    const retired=new Map([...world.despawned].flatMap(id=>{const node=all.nodes.get(id),graph=resolveBehavior(all,node?.entity);return node&&!node.hidden&&graph?[[id,graph] as const]:[];}));
    const result=tickBehaviors({doc:live,state:world.behaviorState,time:world.time,events,controlled,
        position:id=>position2D(live,world,id),tallies:world.tallies,profile:"2d",mode,...(lifecycle?{lifecycle:{spawned:world.spawns.map(s=>s.id),retired}}:{})});
    const authored=authoredCommands(templates,world,controlled,false,undefined,result.requests);
    return {world:applyCommands({...world,behaviorState:result.state},authored.commands),...authored};
}
