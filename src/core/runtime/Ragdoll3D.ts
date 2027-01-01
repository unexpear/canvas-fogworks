/**
 * @module Ragdoll3D
 * @description Per-actor pose, activation and bounded checkpoint state for articulated skinned bodies.
 */
import type { Collider3D, Vec3 } from "../document/Spatial3D";
import { MAX_BONE_BOXES, jointName, nearestEnabledJoint, type BoneCollider3D } from "../geometry/BoneCollision3D";
import type { GltfMotion, GltfPose } from "../import/GltfMotion";

export type V3 = [number, number, number];
export type Rotation = [number, number, number, number];
export interface RagdollLink3D {
    joint: number;
    /** Closest enabled ancestor and the joint pivot in its local frame. */
    parent: number | null;
    anchor: V3;
    /** Absolute glTF joint pose, before import and actor transforms. */
    matrix: number[];
    /** Rotation from activation in world axes. Linear and angular velocities are world-space. */
    turn: Rotation;
    velocity: V3;
    spin: V3;
}
export interface RagdollState3D {
    waiting: boolean;
    remaining: number;
    links?: readonly RagdollLink3D[];
    /** Only timed rigs need a physics clock. */
    elapsed?: number;
    /** Frozen handoff pose. Physics relinquishes control during the one-shot. */
    recovery?: { time: number; clip?: number; from: readonly RagdollLink3D[] };
}

/** A render projection only. A Symbol survives spatial spreads without becoming a document field. */
export const RAGDOLL_POSE = Symbol("ragdollPose");
export function simulatedJoints(spatial: object | undefined) {
    return (spatial as { [RAGDOLL_POSE]?: ReadonlyMap<number, number[]> } | undefined)?.[RAGDOLL_POSE];
}
export function ragdollPose3D(state: RagdollState3D): ReadonlyMap<number, number[]> | undefined {
    return state.links && new Map(state.links.map(link => [link.joint, link.matrix]));
}

function fields(value: unknown, names: string[]) {
    return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === names.length &&
        names.every(k => Object.prototype.hasOwnProperty.call(value,k));
}
function numbers(v: unknown, n: number): v is number[] {
    return Array.isArray(v) && v.length === n && Array.from(v).every(x => Number.isFinite(x) && Math.abs(x) <= 1e9);
}

/** Affine inverse. Test normalized axes so a model imported at 0.0001 scale is still usable. */
export function ragdollInverse(m: readonly number[]): number[] {
    const a=m[0], b=m[4], c=m[8], d=m[1], e=m[5], f=m[9], g=m[2], h=m[6], i=m[10];
    const det=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
    if (!Number.isFinite(det) || !(Math.abs(det) > 1e-10 * Math.hypot(a,d,g) * Math.hypot(b,e,h) * Math.hypot(c,f,i)))
        throw new Error("Singular ragdoll transform.");
    const r=[(e*i-f*h)/det,(f*g-d*i)/det,(d*h-e*g)/det,0,(c*h-b*i)/det,(a*i-c*g)/det,(b*g-a*h)/det,0,
        (b*f-c*e)/det,(c*d-a*f)/det,(a*e-b*d)/det,0,0,0,0,1];
    for (let k=0;k<3;k++) r[12+k]=-(r[k]*m[12]+r[4+k]*m[13]+r[8+k]*m[14]);
    if (!r.every(Number.isFinite)) throw new Error("Invalid ragdoll transform.");
    return r;
}

export function readRagdoll3D(value: unknown, collider?: Collider3D | null): RagdollState3D | undefined {
    if (value === undefined) return;
    const s = value as RagdollState3D;
    const rig = collider?.kind === "bones" ? collider : null;
    const settings = rig?.ragdoll;
    const recovery = s?.recovery;
    const optional = (key: "links" | "elapsed" | "recovery") => s?.[key] === undefined ? [] : [key];
    if (!fields(s, ["remaining","waiting",...optional("links"),...optional("elapsed"),...optional("recovery")]) ||
        typeof s.waiting !== "boolean" || !Number.isFinite(s.remaining) || s.remaining < 0 || s.remaining > 3600 ||
        (collider !== undefined && (!settings || s.remaining > settings.delay ||
            (s.waiting && ((!settings.onVelocity && !settings.getUp) || s.remaining !== settings.delay))))) {
        throw new Error("Invalid ragdoll state or incompatible settings.");
    }
    if (s.elapsed !== undefined && (!s.links || !Number.isFinite(s.elapsed) || s.elapsed < 0 ||
        s.elapsed > (settings ? (settings.getUp?.after ?? settings.blendIn ?? 0) : 3600))) {
        throw new Error("Invalid ragdoll physics clock.");
    }
    if (recovery !== undefined) {
        if (s.links !== undefined || !fields(recovery, ["time","from",...(recovery?.clip === undefined ? [] : ["clip"])]) ||
            !Number.isFinite(recovery.time) || recovery.time < 0 || recovery.time > 1e9 ||
            (recovery.clip !== undefined && (!Number.isInteger(recovery.clip) || recovery.clip < 0 || recovery.clip >= 256)) ||
            (settings && (!settings.getUp || (recovery.clip !== undefined &&
                recovery.clip !== settings.getUp.clip && recovery.clip !== settings.getUp.faceDownClip)))) {
            throw new Error("Invalid ragdoll recovery.");
        }
    } else if (s.links === undefined) return { remaining: s.remaining, waiting: s.waiting };
    const sources = recovery ? recovery.from : s.links;
    const active = rig?.bones.filter(box => !box.disabled);
    if (s.waiting || s.remaining !== 0 || !Array.isArray(sources) || !sources.length || sources.length > MAX_BONE_BOXES ||
        (active && sources.length !== active.length)) throw new Error("Incompatible ragdoll link count.");
    const parents = new Map<number, number | null>();
    const links = Array.from(sources, (l: RagdollLink3D, i): RagdollLink3D => {
        if (!fields(l, ["joint","parent","anchor","matrix","turn","velocity","spin"]) ||
            !Number.isInteger(l.joint) || l.joint < 0 || l.joint >= 4096 || parents.has(l.joint) ||
            (active && active[i].joint !== l.joint) || !numbers(l.anchor,3) || !numbers(l.turn,4) ||
            Math.abs(Math.hypot(...l.turn)-1) > 1e-6 || !numbers(l.velocity,3) || !numbers(l.spin,3) ||
            !numbers(l.matrix,16) || l.matrix[3] || l.matrix[7] || l.matrix[11] || l.matrix[15] !== 1)
            throw new Error("Invalid ragdoll joint or pose.");
        ragdollInverse(l.matrix);
        parents.set(l.joint,l.parent);
        return { ...l, anchor:[...l.anchor], turn:[...l.turn], matrix:[...l.matrix], velocity:[...l.velocity], spin:[...l.spin] };
    });
    for (const l of links) {
        let at = l.parent, depth = 0;
        while (at !== null) {
            if (!parents.has(at) || ++depth >= links.length) throw new Error("Invalid ragdoll joint hierarchy.");
            at = parents.get(at)!;
        }
    }
    return recovery ? { remaining:0, waiting:false, recovery:{ ...recovery, from:links } }
        : { remaining:0, waiting:false, links, ...(s.elapsed !== undefined && { elapsed:s.elapsed }) };
}

export function ragdollMatchesRig(state: RagdollState3D, collider: Collider3D | null, motion?: GltfMotion): boolean {
    if (collider?.kind !== "bones" || !collider.ragdoll || !motion) return false;
    const boxes = collider.bones.filter(box => !box.disabled);
    const enabled = new Set(boxes.map(box => box.joint));
    const joints = new Set(motion.skins.flatMap(skin => skin.joints));
    const links = state.links ?? state.recovery?.from;
    const r = state.recovery, getUp = collider.ragdoll.getUp;
    if (r) {
        if (!getUp) return false;
        const clip = r.clip === undefined ? undefined : motion.clips[r.clip];
        if (r.clip !== undefined && !clip) return false;
        if (r.time >= (clip ? clip.duration + 2*getUp.blend : getUp.blend)) return false;
    }
    return (!links || links.length === boxes.length) && boxes.every(({ joint, name }, i) =>
        joints.has(joint) && jointName(motion,joint) === name && (!links ||
            (links[i].joint === joint && links[i].parent === nearestEnabledJoint(joint,motion,enabled))));
}

/** Activate at the current animation pose, skipping disabled and unweighted ancestors. */
export function startRagdoll3D(collider: BoneCollider3D, motion: GltfMotion, pose: GltfPose, v: Vec3): RagdollState3D {
    const enabled = new Set(collider.bones.filter(b => !b.disabled).map(b => b.joint));
    const links = Array.from(enabled, (joint): RagdollLink3D => {
        const matrix = pose.world(joint), parent = nearestEnabledJoint(joint, motion, enabled);
        const anchor: V3 = [0,0,0];
        if (parent !== null) {
            const m = ragdollInverse(pose.world(parent));
            for (let k=0;k<3;k++) anchor[k] = m[k]*matrix[12]+m[k+4]*matrix[13]+m[k+8]*matrix[14]+m[k+12];
        }
        return { joint, parent, anchor, matrix: [...matrix], turn:[0,0,0,1], velocity:[v.x,v.y,v.z], spin:[0,0,0] };
    });
    return readRagdoll3D({ waiting:false, remaining:0, links },collider)!;
}

/** A velocity command arms delayed ragdolls and can redirect an already falling actor. */
export function commandRagdoll3D(state: RagdollState3D, change: Vec3): RagdollState3D {
    if (state.recovery) return { waiting:false, remaining:0 };
    if (!state.links) return { ...state, waiting: false };
    return { ...state, links: state.links.map(l => ({ ...l, velocity:[
        l.velocity[0]+change.x, l.velocity[1]+change.y, l.velocity[2]+change.z
    ] })) };
}
