/**
 * @module World3D
 * @description Deterministic transient runtime projection for authored 3D transforms and colliders.
 * The document remains immutable; runtime handles are stable node ids within one run only.
 */

import { ReadonlyDocument } from "../document/Document";
import { dropHidden } from "../document/Components";
import { Collider3D, Transform3D, Vec3 } from "../document/Spatial3D";
import { colliderCenter3D } from "../geometry/MeshCollision3D";
import { convexInnerRadius, type ConvexMesh3D } from "../geometry/ConvexCollider3D";
import type { BoneMeshes3D } from "../geometry/BoneCollision3D";
import { contactMeshes3D } from "./CompoundContact3D";
import { RAGDOLL_POSE, ragdollPose3D, type RagdollState3D } from "./Ragdoll3D";
import { RAGDOLL_LAYER, ragdollLayer, type GetUpPose } from "./RagdollBlend3D";
import { solveRagdolls3D, type RagdollActor3D } from "./RagdollSolver3D";
import { animateWorld3D } from "./AnimationWorld";
import { bodyContact3D,bodyGeometry3D,localDisplacement3D,worldDisplacement3D,parentMinimumScale3D,poseBoneBodies3D } from "./BodyContact3D";
import { hasAreaEvents3D, materializeGameplay3D, stepRules3D, respawnCheckpoint3D, MAX_RULE_SOUNDS } from "./Gameplay3D";

export const FIXED_STEP_3D = 1 / 60;
export const MAX_STEPS_PER_FRAME_3D = 5;

export interface Body3D {
    boneParts?: readonly ConvexMesh3D[];
    ragdoll?: RagdollState3D;
    getUpPose?: GetUpPose;
    parentBodyId?: string | null;
    solidParts?: readonly import("../geometry/Blockout3D").BlockoutPart[];
    nodeId: string;
    transform: Transform3D;
    collider: Collider3D | null;
    dynamic: boolean;
    velocity: Vec3;
}

export interface World3DState {
    /** Decoded read-only motion sources supplied by the host, never part of progress. */
    collisionMeshes?: BoneMeshes3D;
    behaviorState?: import("./BehaviorRuntime").BehaviorState;
    spawns?: readonly import("./Gameplay3D").Spawn3D[];
    despawned?: ReadonlySet<string>;
    tallies?: ReadonlyMap<string, number>;
    checkpoint?: import("./Gameplay3D").Checkpoint;
    gameplayContacts?: readonly [string, string][];
    diagnostics?: readonly string[];
    /** Embedded cues produced by the pass that returned this world. Take them before the next advance. */
    sounds?: readonly { source: string; volume: number }[];
    animations?: import("./AnimationPlayback").AnimationPlayers;
    motionFades?: import("./AnimationPlayback").MotionFades;
    bodies: ReadonlyMap<string, Body3D>;
    time: number;
    accumulator: number;
    outcome: "running" | "lost" | "won";
    transitionTo: string | null;
    cameraNodeId: string | null;
}

export interface Input3D { x: number; y: number; z: number; speed?: number }

function copyTransform(transform: Transform3D): Transform3D {
    return { position: { ...transform.position }, rotation: { ...transform.rotation }, scale: { ...transform.scale } };
}

/** Projects authored components into a fresh transient world. */
export function world3DFrom(doc: ReadonlyDocument, collisionMeshes?: BoneMeshes3D): World3DState {
    doc = dropHidden(doc);
    const bodies = new Map<string, Body3D>(); let cameraNodeId: string | null = null;
    for (const [nodeId, node] of doc.nodes) {
        if (!node.spatial3d) continue;
        if (cameraNodeId === null && node.spatial3d.camera) cameraNodeId = nodeId;
        bodies.set(nodeId, { nodeId, ...bodyGeometry3D(doc,nodeId), transform: copyTransform(node.spatial3d.transform),
            collider: node.spatial3d.collider ?? null,
            dynamic: node.entity?.body === "dynamic", velocity: { x: 0, y: 0, z: 0 } });
    }
    const diagnostics: string[] = [];
    poseBoneBodies3D(doc, bodies, { time: 0, collisionMeshes }, undefined, diagnostics);
    return animateWorld3D(doc, { bodies, time: 0, accumulator: 0, outcome: "running", transitionTo: null, cameraNodeId,
        ...(collisionMeshes && { collisionMeshes }), ...(diagnostics.length && { diagnostics }) });
}

function minimumExtent(body: Body3D): number {
    const scale = body.transform.scale;
    if (body.solidParts) {
        let minimum = Infinity;
        for (const part of body.solidParts) for (const face of part.faces) for (let i = 0; i < face.length; i++) {
            const a = part.vertices[face[i]], b = part.vertices[face[(i + 1) % face.length]];
            minimum = Math.min(minimum, Math.hypot((a[0]-b[0])*scale.x, (a[1]-b[1])*scale.y, (a[2]-b[2])*scale.z));
        }
        return minimum;
    }
    if (!body.collider) return Infinity;
    if (body.collider.kind === "sphere") return body.collider.radius
        * Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    if (body.collider.kind === "convex" || body.collider.kind === "compound" || body.collider.kind === "bones") {
        const radius = Math.min(...contactMeshes3D(body).map(convexInnerRadius));
        return radius * Math.min(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    }
    const half = body.collider.halfExtents;
    return Math.min(Math.abs(half.x * scale.x), Math.abs(half.y * scale.y), Math.abs(half.z * scale.z));
}

// Every rotated vertex fits within sqrt(3) times its largest scaled coordinate.
// Use two for headroom at the document's quaternion tolerance. Blockout origins
// can be on the floor, so measure from the origin, not the centre of the bounds.
function reach(body: Body3D): number {
    const { scale } = body.transform;
    if (body.solidParts) {
        let maximum = 0;
        for (const part of body.solidParts) for (const [x, y, z] of part.vertices) {
            maximum = Math.max(maximum, Math.abs(x * scale.x), Math.abs(y * scale.y), Math.abs(z * scale.z));
        }
        return 2 * maximum;
    }
    if (!body.collider) return 0;
    if (body.collider.kind === "sphere") return 2 * minimumExtent(body);
    if (body.collider.kind === "convex" || body.collider.kind === "compound" || body.collider.kind === "bones") {
        let maximum = 0;
        const parts = contactMeshes3D(body);
        for (const part of parts) for (const [x,y,z] of part.vertices)
            maximum = Math.max(maximum, Math.abs(x * scale.x), Math.abs(y * scale.y), Math.abs(z * scale.z));
        return 2 * maximum;
    }
    const half = body.collider.halfExtents;
    return 2 * Math.max(Math.abs(half.x * scale.x), Math.abs(half.y * scale.y), Math.abs(half.z * scale.z));
}

function alignedOn(body: Body3D, axis: keyof Vec3): boolean {
    if (body.solidParts || body.collider?.kind === "convex" || body.collider?.kind === "compound" || body.collider?.kind === "bones") return false;
    if (body.collider?.kind === "sphere") return true;
    const q = body.transform.rotation;
    // A rotation about the tested axis leaves its projection unchanged.
    return (axis === "x" || q.x === 0) && (axis === "y" || q.y === 0) && (axis === "z" || q.z === 0);
}

function axisExtent(body: Body3D, axis: keyof Vec3): number {
    return body.collider?.kind === "box"
        ? Math.abs(body.transform.scale[axis] * body.collider.halfExtents[axis])
        : minimumExtent(body);
}

function mayContact(a: Body3D, b: Body3D, sweep = false): boolean {
    if ((!a.collider && !a.solidParts?.length) || (!b.collider && !b.solidParts?.length)) return false;
    // A parent can move, rotate or shear either shape during a step.
    if (a.parentBodyId || b.parentBodyId) return true;
    // For straight walls and floors the longest dimension can span the whole
    // level. Use per-axis bounds to avoid limiting a fast move past a short wall.
    let bound: number | undefined;
    const p = colliderCenter3D(a.transform, a.collider), q = colliderCenter3D(b.transform, b.collider);
    for (const axis of ["x", "y", "z"] as const) {
        const aligned = alignedOn(a, axis) && alignedOn(b, axis);
        const limit = aligned ? axisExtent(a, axis) + axisExtent(b, axis) : (bound ??= reach(a) + reach(b));
        const delta = p[axis] - q[axis];
        // Sliding parallel to a touching surface never creates penetration.
        if (sweep && aligned && a.velocity[axis] === 0 && Math.abs(delta) >= limit) return false;
        if (Math.abs(delta) <= limit + 1e-9) continue;
        if (!sweep) return false;
        const end = delta + a.velocity[axis] * FIXED_STEP_3D;
        if (delta > 0 ? end > limit + 1e-9 : end < -limit - 1e-9) return false;
    }
    return true;
}

function contact(bodies: ReadonlyMap<string, Body3D>, a: Body3D, b: Body3D) {
    return mayContact(a, b) ? bodyContact3D(bodies, a, b) : null;
}

/** A pass without corrections leaves every tested position unchanged. Only a
 * correction on the final pass needs an extra check for unresolved contacts. */
function resolveContacts(bodies: ReadonlyMap<string, Body3D>, body: Body3D, statics: Body3D[], restitution: number): boolean {
    for (let pass = 0; pass < 4; pass++) {
        let corrected = false;
        for (const other of statics) {
            const hit = contact(bodies, body, other);
            if (!hit) continue;
            corrected = true;
            const n = hit.normal;
            const worldContact = !!body.parentBodyId;
            const push = { x: n[0] * hit.depth, y: n[1] * hit.depth, z: n[2] * hit.depth };
            const correction = worldContact ? localDisplacement3D(bodies, body, push) : push;
            body.transform.position.x += correction.x;
            body.transform.position.y += correction.y;
            body.transform.position.z += correction.z;
            const velocity = worldContact ? worldDisplacement3D(bodies, body, body.velocity) : { ...body.velocity };
            const toward = velocity.x * n[0] + velocity.y * n[1] + velocity.z * n[2];
            if (toward < 0) {
                const impulse = (1 + restitution) * toward;
                velocity.x -= impulse * n[0];
                velocity.y -= impulse * n[1];
                velocity.z -= impulse * n[2];
                body.velocity = worldContact ? localDisplacement3D(bodies, body, velocity) : velocity;
            }
        }
        if (!corrected) return true;
    }
    return !statics.some(other => contact(bodies, body, other));
}

/** Returns stable node ids touching one collider in the current projected world. */
export function queryCollisions3D(world: World3DState, nodeId: string): string[] {
    const body = world.bodies.get(nodeId);
    if (!body) return [];
    const hits: string[] = [];
    for (const other of world.bodies.values()) {
        if (other.nodeId !== nodeId && contact(world.bodies, body, other)) hits.push(other.nodeId);
    }
    return hits.sort();
}

function canStepWorld3D(world: World3DState): boolean {
    return !world.behaviorState?.debug.paused && world.outcome === "running" && !world.transitionTo;
}

/** One fixed simulation step. Resolve coupled rigs and movers together, then other dynamic bodies. */
export function stepWorld3D(doc: ReadonlyDocument, world: World3DState,
                            inputs: ReadonlyMap<string, Input3D> = new Map()): World3DState {
    if (!canStepWorld3D(world)) return takeWorldSounds(world).world;
    const authored = doc; doc = materializeGameplay3D(doc, world);
    const bodies = new Map<string, Body3D>();
    const diagnostics: string[] = [];
    for (const [id, source] of world.bodies) bodies.set(id, { ...source, transform: copyTransform(source.transform),
        velocity: { ...source.velocity } });
    const clock = { time: world.time + FIXED_STEP_3D, collisionMeshes: world.collisionMeshes, motionFades: world.motionFades };
    const motorTargets = poseBoneBodies3D(doc, bodies, clock, undefined, diagnostics, FIXED_STEP_3D);
    const statics: Body3D[] = [], triggers: Body3D[] = [];
    let active = false, coupled = false;
    for (const body of bodies.values()) {
        const entity = doc.nodes.get(body.nodeId)?.entity;
        if (body.ragdoll?.links) {
            active = true;
            if (body.collider?.kind === "bones" && body.collider.ragdoll?.dynamicContacts) coupled = true;
        } else if (body.dynamic) {
            // All movers need their current velocity before the swept contact search.
            const input = inputs.get(body.nodeId), speed = input?.speed ?? 4;
            const rigid = entity?.gravity3d !== undefined || entity?.restitution3d !== undefined;
            if (input) body.velocity = { x: input.x * speed,
                y: rigid && input.y === 0 ? body.velocity.y : input.y * speed, z: input.z * speed };
            if (rigid) body.velocity.y -= (entity?.gravity3d ?? 0) * FIXED_STEP_3D;
        }
        if (!body.collider && !body.solidParts?.length) continue;
        if (entity?.goal || entity?.deadly) triggers.push(body);
        // Area events need penetration to fire. Keep explicit static bodies solid.
        else if (!body.dynamic && !body.ragdoll?.links && (entity?.body || !hasAreaEvents3D(doc, entity))) statics.push(body);
    }
    const worldStatics = statics.some(other => other.parentBodyId || other.solidParts);
    // Movement can translate a parent, but cannot change its scale in this step.
    // Reduce the static dimensions once per coordinate space, even on large maps.
    let localMinimum: number | undefined, worldMinimum: number | undefined;
    function extent(body: Body3D, worldSpace: boolean) {
        return minimumExtent(body) * (worldSpace ? parentMinimumScale3D(bodies, body) : 1);
    }
    function staticMinimum(worldSpace: boolean) {
        let minimum = Infinity;
        for (const other of statics) {
            // A fitted sheet can have arbitrarily little thickness. Let the
            // mover's own extent bound its travel through a convex contact,
            // so even distant sheets cannot consume the entire step budget.
            if (other.collider?.kind === "convex" || other.collider?.kind === "compound" || other.collider?.kind === "bones") continue;
            minimum = Math.min(minimum, extent(other, worldSpace));
        }
        return minimum;
    }

    function followCamera(body: Body3D) {
        const camera = world.cameraNodeId ? bodies.get(world.cameraNodeId) : undefined;
        const before = world.bodies.get(body.nodeId)?.transform.position;
        if (camera && camera !== body && inputs.has(body.nodeId) && before) {
            camera.transform.position.x += body.transform.position.x - before.x;
            camera.transform.position.y += body.transform.position.y - before.y;
            camera.transform.position.z += body.transform.position.z - before.z;
        }
    }
    let simulation: ReturnType<typeof solveRagdolls3D> | undefined;
    if (active) {
        const actors: RagdollActor3D[] = [];
        for (const body of bodies.values()) {
            if (!body.ragdoll?.links && !(coupled && body.dynamic && (body.collider || body.solidParts?.length))) continue;
            const node = doc.nodes.get(body.nodeId), entity = node?.entity;
            const renderable = node?.spatial3d?.renderable;
            const mesh = renderable && world.collisionMeshes?.get(renderable.meshAssetId);
            actors.push({ body, restitution:entity?.restitution3d ?? 0, imported:mesh?.motion?.importTransform,
                target:motorTargets?.get(body.nodeId),
                extent:body.ragdoll?.links ? undefined : extent(body,true),
                trigger:!!(entity?.goal || entity?.deadly || (!entity?.body && hasAreaEvents3D(doc,entity))) });
        }
        simulation = solveRagdolls3D(bodies,actors,statics,FIXED_STEP_3D,
            (body,restitution) => resolveContacts(bodies,body,statics,restitution),diagnostics);
    }
    for (const body of bodies.values()) {
        if (simulation?.moved.has(body.nodeId)) { followCamera(body); continue; }
        if (!body.dynamic) continue;
        const entity = doc.nodes.get(body.nodeId)?.entity;
        const rigid = entity?.gravity3d !== undefined || entity?.restitution3d !== undefined;
        const worldContact = !!(body.solidParts || body.parentBodyId || worldStatics);
        // The axis solver can only shorten each component of its initial move.
        // Rigid contact responses can redirect movement, so recheck after each push.
        const candidates = rigid ? statics : statics.filter(other => mayContact(body, other, true));
        let required = 1;
        if (candidates.length) {
            let minimum = extent(body, worldContact);
            // Primitive axis movement uses the mover's own inscribed radius.
            // Clamp only the static contribution for rigid movement. Rounding
            // up the mover's radius can let a thin hull skip another sheet.
            if (worldContact) minimum = Math.min(minimum, worldMinimum ??= staticMinimum(true));
            else if (rigid) minimum = Math.min(minimum, Math.max(.001, localMinimum ??= staticMinimum(false)));
            const v = worldContact ? worldDisplacement3D(bodies, body, body.velocity) : body.velocity;
            const distance = Math.hypot(v.x, v.y, v.z) * FIXED_STEP_3D;
            required = Math.max(1, Math.ceil(distance * 2 / Math.max(Number.MIN_VALUE, minimum)));
            // Without a possible first contact, a rigid mover cannot be redirected.
            if (rigid && required > 64 && !statics.some(other => mayContact(body, other, true))) required = 1;
        }
        if (required > 64) diagnostics.push(`${body.nodeId}: movement limited to 64 collision substeps`);
        if (rigid) {
            for (let sub = 0; sub < Math.min(64, required); sub++) {
                const previous = { ...body.transform.position };
                for (const axis of ["x", "y", "z"] as const) {
                    body.transform.position[axis] += body.velocity[axis] * FIXED_STEP_3D / required;
                }
                if (!resolveContacts(bodies, body, statics, entity?.restitution3d ?? 0)) {
                    body.transform.position = previous;
                    body.velocity = { x: 0, y: 0, z: 0 };
                    diagnostics.push(`${body.nodeId}: unresolved contact; retained last safe position`);
                    break;
                }
            }
        } else {
            for (let sub = 0; sub < Math.min(64, required); sub++) {
                for (const axis of ["x", "y", "z"] as const) {
                    if (body.velocity[axis] === 0) continue;
                    const old = body.transform.position[axis];
                    body.transform.position[axis] += body.velocity[axis] * FIXED_STEP_3D / required;
                    if (candidates.some(other => contact(bodies, body, other))) {
                        body.transform.position[axis] = old;
                        body.velocity[axis] = 0;
                    }
                }
            }
        }
        followCamera(body);
    }
    let outcome: World3DState["outcome"] = world.outcome, transitionTo = world.transitionTo;
    for (const body of bodies.values()) {
        if ((!body.dynamic && !body.ragdoll?.links) || (!body.collider&&!body.solidParts?.length)) continue;
        for (const other of triggers) {
            if (body.nodeId === other.nodeId || !contact(bodies, body, bodies.get(other.nodeId)!)) continue;
            const entity = doc.nodes.get(other.nodeId)?.entity;
            if (entity?.deadly) outcome = "lost";
            if (entity?.goal) {
                if (entity.transitionTo) transitionTo = entity.transitionTo;
                else outcome = "won";
            }
        }
    }
    const carried: World3DState = { ...world, bodies, time: world.time + FIXED_STEP_3D, outcome, transitionTo, diagnostics };
    delete carried.sounds;
    const next = stepRules3D(authored, world, carried, simulation?.contacts);
    return animateWorld3D(materializeGameplay3D(authored, next), next);
}

/** Splits this pass's cues off the world so a later step cannot play them again. */
export function takeWorldSounds(world: World3DState): { world: World3DState; sounds: readonly { source: string; volume: number }[] } {
    if (!world.sounds?.length) return { world, sounds: [] };
    const sounds = world.sounds, next = { ...world };
    delete next.sounds;
    return { world: next, sounds };
}

/** Runs a bounded fixed-step accumulator, preventing a stalled frame from spiralling. */
export function advanceWorld3D(doc: ReadonlyDocument, world: World3DState, elapsedSeconds: number,
                               inputs: ReadonlyMap<string, Input3D> = new Map()): World3DState {
    if (!canStepWorld3D(world)) return takeWorldSounds(world).world;
    let accumulator = Math.min(MAX_STEPS_PER_FRAME_3D * FIXED_STEP_3D,
        world.accumulator + Math.max(0, elapsedSeconds));
    let next = world, count = 0;
    const sounds: { source: string; volume: number }[] = [];
    while (accumulator + 1e-12 >= FIXED_STEP_3D && count++ < MAX_STEPS_PER_FRAME_3D) {
        next = stepWorld3D(doc, next, inputs); accumulator -= FIXED_STEP_3D;
        for (const sound of next.sounds ?? []) if (sounds.length < MAX_RULE_SOUNDS) sounds.push(sound);
        // Keep the step's cues exactly once and discard time after the stop. A
        // debugger resume should only advance by time spent running.
        if (!canStepWorld3D(next)) {
            accumulator = 0;
            break;
        }
    }
    const carried = { ...next };
    delete carried.sounds;
    return sounds.length
        ? { ...carried, accumulator: Math.max(0, accumulator), sounds }
        : { ...carried, accumulator: Math.max(0, accumulator) };
}

export function restartRun3D(doc: ReadonlyDocument, meshes?: BoneMeshes3D): World3DState { return world3DFrom(doc, meshes); }

export function respawnRun3D(doc: ReadonlyDocument, previous: World3DState, controlled: string): World3DState {
    if (previous.checkpoint?.playerId === controlled) return respawnCheckpoint3D(previous, doc);
    const fresh = world3DFrom(doc, previous.collisionMeshes), body = fresh.bodies.get(controlled), old = previous.bodies.get(controlled);
    if (!body) return fresh;
    const anchorId = doc.nodes.get(controlled)?.entity?.respawnAt;
    const anchor = anchorId ? fresh.bodies.get(anchorId) : undefined;
    const bodies = new Map(fresh.bodies);
    bodies.set(controlled, { ...body, transform: { ...body.transform,
        position: anchor ? { ...anchor.transform.position } : { ...body.transform.position } },
        velocity: old ? { x: 0, y: 0, z: 0 } : body.velocity });
    return { ...fresh, bodies };
}

/** Stable text digest for replay/equivalence tests. */
export function digestWorld3D(world: World3DState): string {
    const round = (value: number) => Math.round(value * 1e6) / 1e6;
    return JSON.stringify({ time: round(world.time), outcome: world.outcome, transitionTo: world.transitionTo,
        bodies: [...world.bodies.values()].sort((a, b) => a.nodeId.localeCompare(b.nodeId)).map(body => ({
            id: body.nodeId, p: [round(body.transform.position.x), round(body.transform.position.y),
                round(body.transform.position.z)], v: [round(body.velocity.x), round(body.velocity.y),
                round(body.velocity.z)], ...(body.ragdoll && { ragdoll: body.ragdoll })
        })) });
}

/** Applies transient transforms to a derived render document without mutating authored state. */
export function applyWorld3D(doc: ReadonlyDocument, world: World3DState): ReadonlyDocument {
    doc = materializeGameplay3D(doc, world);
    const nodes = new Map(doc.nodes);
    for (const [id, body] of world.bodies) {
        const node = nodes.get(id);
        if (!node?.spatial3d) continue;
        const state = body.ragdoll;
        const pose = state?.recovery ? body.getUpPose?.joints : state && ragdollPose3D(state);
        const layer = state && body.collider?.kind === "bones" && body.collider.ragdoll &&
            ragdollLayer(state,body.collider.ragdoll,body.getUpPose);
        nodes.set(id, { ...node, spatial3d: { ...node.spatial3d, transform: copyTransform(body.transform),
            ...(pose && { [RAGDOLL_POSE]: pose }), ...(layer && { [RAGDOLL_LAYER]:layer }) } });
    }
    return { ...doc, nodes };
}
