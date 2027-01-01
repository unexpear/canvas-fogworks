/**
 * @module RagdollBlend3D
 * @description Blend articulated poses in parent space and sample a timed, non-looping get-up layer.
 */
import type { RagdollGetUp, RagdollSettings } from "../geometry/BoneCollision3D";
import { multiplyMat4 } from "../import/Gltf";
import { sampleGltfPose, type GltfMotion, type GltfPose, type MotionOverlay, type MotionPlayback } from "../import/GltfMotion";
import { ragdollInverse, type RagdollLink3D, type RagdollState3D, type Rotation, type V3 } from "./Ragdoll3D";
import { add, column, conjugate, difference, frame, frameRotation, rotate, scale, turn } from "./RagdollMath3D";

const identity: Rotation = [0,0,0,1];
const mix = (a: V3,b: V3,t: number) => add(scale(a,1-t),scale(b,t));
type Recovery = NonNullable<RagdollState3D["recovery"]>;
export interface GetUpPose {
    joints: ReadonlyMap<number, number[]>;
    overlay?: MotionOverlay;
}

/** Factor out the relative rotation before mixing the two affine bases.
 * Interpolating raw matrix entries can collapse a limb halfway through a half turn. */
function blendMatrix(a: number[], b: number[], t: number) {
    const from = frame(a,0), to = frame(b,0);
    if (from.sign !== to.sign) throw new Error("Ragdoll blend changes handedness.");
    const rotation = frameRotation(from,to.x,to.y), undo = conjugate(rotation);
    const partial = turn(identity,scale(difference(rotation,identity),t));
    const basis = [0,4,8].flatMap(i => [
        ...rotate(partial,mix(column(a,i),rotate(undo,column(b,i)),t)),0
    ]);
    return [...basis,...mix(column(a,12),column(b,12),t),1];
}

/** Process enabled parents first, including when the file indexes children first.
 * Interpolating translations locally keeps child pivots attached through a swing. */
export function blendRagdollJoints(links: readonly RagdollLink3D[], pose: GltfPose, weight: number) {
    const result = new Map<number, number[]>();
    const byJoint = new Map(links.map(link => [link.joint,link]));
    function resolve(link: RagdollLink3D): number[] {
        const { joint, parent, matrix } = link;
        const prior = result.get(joint);
        if (prior) return prior;
        let blended = matrix;
        if (weight < 1) {
            const target = pose.world(joint);
            if (weight <= 0) blended = target;
            else if (parent === null) blended = blendMatrix(target,matrix,weight);
            else {
                const ancestor = byJoint.get(parent)!;
                const local = multiplyMat4(ragdollInverse(ancestor.matrix),matrix);
                const goal = multiplyMat4(ragdollInverse(pose.world(parent)),target);
                blended = multiplyMat4(resolve(ancestor),blendMatrix(goal,local,weight));
            }
        }
        result.set(joint,blended);
        return blended;
    }
    for (const link of links) resolve(link);
    return result;
}

function fade(time: number, duration: number) {
    const t = duration > 0 ? Math.min(1, Math.max(0,time/duration)) : 1;
    return t*t*(3-2*t);
}
export function physicsWeight(state: RagdollState3D, settings: RagdollSettings) {
    return (settings.blendWeight ?? 1) * fade(state.elapsed ?? 0,settings.blendIn ?? 0);
}

/** Choose the side once, using the first physical root's local +Z in world space.
 * Start from what was visible even if the incoming fade has not finished. */
export function startGetUp(state: RagdollState3D, settings: RagdollSettings, world: number[], motion: GltfMotion,
                           seconds: number, playback: MotionPlayback | undefined, warn: (message: string) => void): Recovery {
    const getUp = settings.getUp!, links = state.links!;
    const root = links.find(link => link.parent === null)!;
    const model = motion.importTransform ? multiplyMat4(world,motion.importTransform) : world;
    const faceDown = multiplyMat4(model,root.matrix)[9] < 0;
    let clip = faceDown ? getUp.faceDownClip ?? getUp.clip : getUp.clip;
    if (clip !== undefined && !motion.clips[clip]) {
        warn("Missing get-up clip. Using the available fallback.");
        clip = getUp.clip !== undefined && motion.clips[getUp.clip] ? getUp.clip : undefined;
    }
    const weight = physicsWeight(state,settings);
    let from = links;
    if (weight < 1) {
        const pose = blendRagdollJoints(links,sampleGltfPose(motion,seconds,playback),weight);
        from = links.map(link => ({ ...link, matrix:pose.get(link.joint)! }));
    }
    return { time:0, from, ...(clip !== undefined && { clip }) };
}

/** Blend to frame zero, play the entire clip once, then fade its last frame
 * into the still-running base animation. Without a clip there is just one fade. */
export function getUpPose(recovery: Recovery, settings: RagdollGetUp, motion: GltfMotion,
                          seconds: number, playback?: MotionPlayback): GetUpPose | undefined {
    const { time, clip, from } = recovery, { blend } = settings;
    const source = clip === undefined ? undefined : motion.clips[clip];
    const duration = source ? source.duration + 2*blend : blend;
    if (time + 1e-10 >= duration) return;
    const entering = fade(time,blend);
    const overlay = source && clip !== undefined ? {
        clip, time:Math.max(0,Math.min(source.duration,time-blend)),
        weight:entering * fade(duration-time,blend)
    } : undefined;
    // Enabled joints already fade from the fallen pose. Only attachments and
    // morph tracks need the overlay's incoming weight during this interval.
    const pose = sampleGltfPose(motion,seconds,playback,undefined,
        overlay && entering < 1 ? { ...overlay,weight:1 } : overlay);
    return { joints:blendRagdollJoints(from,pose,1-entering), overlay };
}

/** Additional renderer data for one placement. Keep physical outlines independent of visual weight. */
export const RAGDOLL_LAYER = Symbol("ragdollLayer");
interface Layer { overlay?: MotionOverlay; links?: readonly RagdollLink3D[]; weight?: number }
export function ragdollLayer(state: RagdollState3D, settings: RagdollSettings, pose?: GetUpPose): Layer | undefined {
    if (state.recovery) return pose?.overlay && { overlay:pose.overlay };
    const weight = physicsWeight(state,settings);
    return state.links && weight < 1 ? { links:state.links, weight } : undefined;
}
export function renderedRagdollPose(spatial: object | undefined, motion: GltfMotion, seconds: number,
                                     playback: MotionPlayback | undefined, joints: ReadonlyMap<number,number[]>) {
    const layer = (spatial as { [RAGDOLL_LAYER]?: Layer } | undefined)?.[RAGDOLL_LAYER];
    if (layer?.links) {
        try {
            joints = blendRagdollJoints(layer.links,sampleGltfPose(motion,seconds,playback),layer.weight!);
        } catch {
            // A collapsed animation scale cannot be blended. Keep the simulated pose for this frame.
        }
    }
    return sampleGltfPose(motion,seconds,playback,joints,layer?.overlay);
}
