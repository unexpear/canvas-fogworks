/**
 * @module BoneCollision3D
 * @description Fit boxes in the source skeleton's joint spaces and pose them independently of visual LOD.
 */
import type { Vec3 } from "../document/Spatial3D";
import { GLTF_MAX_PRIMITIVES, GLTF_MAX_VERTICES, multiplyMat4 } from "../import/Gltf";
import { GltfMotion, GltfPose, MotionPlayback, sampleGltfPose } from "../import/GltfMotion";
import type { MeshInstance } from "../import/MeshData";
import type { Point3D } from "./Blockout3D";
import { ConvexMesh3D, convexInnerRadius } from "./ConvexCollider3D";

export const MAX_BONE_BOXES = 128;
export interface RagdollJointLimit {
    /** Child-local axis at activation. Swing and signed twist replace the actor's single angle. */
    axis: "x" | "y" | "z";
    swingDegrees: number;
    twistMinDegrees: number;
    twistMaxDegrees: number;
}
export interface RagdollDrive {
    /** Angular spring and damping gains, in inverse seconds squared and inverse seconds. */
    stiffness: number;
    damping: number;
    /** Maximum relative angular acceleration, in radians per second squared. */
    maxAcceleration: number;
}
export const DEFAULT_RAGDOLL_DRIVE: RagdollDrive = { stiffness: 100, damping: 20, maxAcceleration: 80 };
export const RAGDOLL_DRIVE_MAX: Readonly<RagdollDrive> = { stiffness: 400, damping: 60, maxAcceleration: 500 };

export interface RagdollGetUp {
    /** Seconds in physics before starting recovery. */
    after: number;
    /** Seconds for each transition into and out of the get-up pose. */
    blend: number;
    /** One-shot glTF clip. Omit to blend directly to the actor's animation. */
    clip?: number;
    /** Alternate clip when the physical root's local +Z axis points down. */
    faceDownClip?: number;
}
export const DEFAULT_RAGDOLL_GET_UP: RagdollGetUp = { after: 2, blend: .25 };

export interface RagdollSettings {
    /** Seconds after creation, or after the first authored velocity command. */
    delay: number;
    gravity: number;
    /** Exponential velocity decay rate in inverse seconds. */
    damping: number;
    /** Maximum relative change in orientation from the activation pose. */
    limitDegrees: number;
    onVelocity?: boolean;
    /** Resolve contacts between boxes on this actor, excluding directly linked pairs. */
    selfCollision?: boolean;
    /** Exchange impulses with dynamic bodies and other participating ragdolls. */
    dynamicContacts?: boolean;
    /** When present, drive joint rotations toward the current animation. */
    drive?: RagdollDrive;
    /** Seconds to reach the visual physics weight. Defaults to immediate. */
    blendIn?: number;
    /** 0 shows animation, 1 (default) shows physics. Collision still uses simulated boxes. */
    blendWeight?: number;
    /** When present, recover after a fall and wait for a new velocity command. */
    getUp?: RagdollGetUp;
}
export const DEFAULT_RAGDOLL: RagdollSettings = { delay: 0, gravity: 9.81, damping: 1, limitDegrees: 90 };

export function ragdollSettingsError(value: unknown): string | null {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(k => !["delay","gravity","damping","limitDegrees","onVelocity","selfCollision","dynamicContacts",
            "drive","blendIn","blendWeight","getUp"].includes(k)))
        return "Invalid ragdoll settings.";
    const settings = value as RagdollSettings;
    if (settings.onVelocity !== undefined && typeof settings.onVelocity !== "boolean") return "Invalid ragdoll trigger.";
    if (settings.selfCollision !== undefined && typeof settings.selfCollision !== "boolean") return "Invalid ragdoll self-collision setting.";
    if (settings.dynamicContacts !== undefined && typeof settings.dynamicContacts !== "boolean") return "Invalid ragdoll dynamic contact setting.";
    for (const [key, label, max] of [
        ["delay","Delay",3600], ["gravity","Gravity",200], ["damping","Damping",20], ["limitDegrees","Joint angle",180]
    ] as const) {
        const n = settings[key];
        if (!Number.isFinite(n) || n < 0 || n > max) return label + " must be between 0 and " + max + ".";
    }
    const { blendIn, blendWeight, getUp, drive } = settings;
    if (blendIn !== undefined && (!Number.isFinite(blendIn) || blendIn < 0 || blendIn > 60))
        return "Ragdoll blend in must be between 0 and 60 seconds.";
    if (blendWeight !== undefined && (!Number.isFinite(blendWeight) || blendWeight < 0 || blendWeight > 1))
        return "Ragdoll physics weight must be between 0 and 1.";
    if (getUp !== undefined) {
        if (!getUp || typeof getUp !== "object" || Array.isArray(getUp) ||
            Object.keys(getUp).some(k => !["after","blend","clip","faceDownClip"].includes(k)))
            return "Invalid ragdoll get-up settings.";
        if (!Number.isFinite(getUp.after) || getUp.after < 0 || getUp.after > 3600)
            return "Ragdoll get-up delay must be between 0 and 3600 seconds.";
        if (!Number.isFinite(getUp.blend) || getUp.blend < 0 || getUp.blend > 60)
            return "Ragdoll get-up blend must be between 0 and 60 seconds.";
        if (getUp.faceDownClip !== undefined && getUp.clip === undefined)
            return "Choose a ragdoll get-up clip before the face-down clip.";
        for (const index of [getUp.clip, getUp.faceDownClip]) {
            if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= 256))
                return "Invalid ragdoll get-up clip index.";
        }
    }
    if (drive !== undefined) {
        if (!drive || typeof drive !== "object" || Array.isArray(drive) ||
            Object.keys(drive).some(k => !Object.prototype.hasOwnProperty.call(RAGDOLL_DRIVE_MAX, k)))
            return "Invalid ragdoll drive.";
        for (const [key, label] of [["stiffness","stiffness"], ["damping","damping"], ["maxAcceleration","acceleration"]] as const) {
            const max = RAGDOLL_DRIVE_MAX[key];
            if (!Number.isFinite(drive[key]) || drive[key] < 0 || drive[key] > max)
                return "Ragdoll drive " + label + " must be between 0 and " + max + ".";
        }
    }
    return null;
}

export interface BoneBox3D {
    /** glTF node index. Multiple skins can reference the same joint at different palette offsets. */
    joint: number;
    name?: string;
    /** Joint-local, before the import scale and axis conversion. */
    center: Vec3;
    halfExtents: Vec3;
    /** Joint to imported model in the rest pose, also available without decoded assets. */
    rest: readonly number[];
    disabled?: boolean;
    /** Overrides apply between this joint and its closest enabled ancestor. */
    jointLimit?: RagdollJointLimit;
    /** 0 leaves this joint passive, 1 (default) uses the full actor drive. */
    driveWeight?: number;
}
export interface BoneCollider3D {
    kind: "bones";
    center?: never;
    bones: readonly BoneBox3D[];
    ragdoll?: RagdollSettings;
}
export type BoneMeshes3D = ReadonlyMap<string, { motion?: GltfMotion }>;

const faces = [[0,2,3,1], [4,5,7,6], [0,1,5,4], [2,6,7,3], [0,4,6,2], [1,3,7,5]];
const reversed = faces.map(face => [...face].reverse());
const axes = ["x","y","z"] as const;
const finite = (v: number, limit: number) => Number.isFinite(v) && Math.abs(v) <= limit;
const affine = (m: readonly number[]) => Array.isArray(m) && m.length === 16 &&
    m.every(Number.isFinite) && m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1;
function point(m: readonly number[], x: number, y: number, z: number): Point3D {
    return [m[0]*x + m[4]*y + m[8]*z + m[12], m[1]*x + m[5]*y + m[9]*z + m[13], m[2]*x + m[6]*y + m[10]*z + m[14]];
}
function imported(world: number[], transform?: readonly number[]) {
    return transform ? multiplyMat4(transform, world) : world;
}
export function jointName(motion: GltfMotion, id: number) {
    const label = motion.nodes[id]?.name;
    return typeof label === "string" ? label.trim().slice(0, 256) || undefined : undefined;
}

/** Unweighted and disabled joints are transparent to the physical hierarchy. */
export function nearestEnabledJoint(joint: number, motion: GltfMotion, enabled: ReadonlySet<number>): number | null {
    let remaining = motion.nodes.length;
    for (let id = motion.parents[joint]; id >= 0 && id !== joint && remaining-- > 0; id = motion.parents[id]) {
        if (enabled.has(id)) return id;
    }
    return null;
}

export function jointSettingsError({ jointLimit, driveWeight }: Pick<BoneBox3D, "jointLimit" | "driveWeight">): string | null {
    if (driveWeight !== undefined && (!Number.isFinite(driveWeight) || driveWeight < 0 || driveWeight > 1))
        return "Bone drive weight must be between 0 and 1.";
    if (jointLimit === undefined) return null;
    if (!jointLimit || typeof jointLimit !== "object" || Array.isArray(jointLimit) ||
        Object.keys(jointLimit).some(k => !["axis","swingDegrees","twistMinDegrees","twistMaxDegrees"].includes(k)) ||
        !axes.includes(jointLimit.axis)) return "Invalid bone joint limit or twist axis.";
    for (const [key, label, min, max] of [
        ["swingDegrees","swing",0,180], ["twistMinDegrees","minimum twist",-180,0], ["twistMaxDegrees","maximum twist",0,180]
    ] as const) {
        const n = jointLimit[key];
        if (!Number.isFinite(n) || n < min || n > max)
            return "Bone " + label + " must be between " + min + "° and " + max + "°.";
    }
    return null;
}

/** Recompute the determinant on the actual edges. Near a distant origin an extremely
 * small box can collapse after translation even if the source matrix was invertible. */
export function boxPart(box: BoneBox3D, matrix: readonly number[], limit: number): ConvexMesh3D | null {
    if (!affine(matrix)) return null;
    const c = box.center, h = box.halfExtents;
    const vertices = Array.from({ length: 8 }, (_, i) => point(matrix, c.x + (i & 1 ? h.x : -h.x),
        c.y + (i & 2 ? h.y : -h.y), c.z + (i & 4 ? h.z : -h.z)));
    if (vertices.some(p => p.some(v => !finite(v, limit)))) return null;
    const [x,y,z] = [1,2,4].map(i => vertices[i].map((v,k) => v - vertices[0][k]));
    const volume = x[0]*(y[1]*z[2] - y[2]*z[1]) + x[1]*(y[2]*z[0] - y[0]*z[2]) + x[2]*(y[0]*z[1] - y[1]*z[0]);
    if (!(Math.abs(volume) > 1e-10 * Math.hypot(...x) * Math.hypot(...y) * Math.hypot(...z))) return null;
    const part = { vertices, faces: volume > 0 ? faces : reversed };
    return convexInnerRadius(part) > 0 ? part : null;
}

export function boneColliderError(value: Partial<BoneCollider3D>, limit: number): string | null {
    if (Object.keys(value).some(k => k !== "kind" && k !== "bones" && k !== "ragdoll") ||
        !Array.isArray(value.bones) || !value.bones.length || value.bones.length > MAX_BONE_BOXES)
        return "Expected one to 128 bone boxes.";
    if (value.ragdoll !== undefined) {
        const error = ragdollSettingsError(value.ragdoll);
        if (error) return error;
    }
    const seen = new Set<number>();
    let enabled = false;
    for (const b of value.bones) {
        if (!b || typeof b !== "object" || Array.isArray(b) ||
            Object.keys(b).some(k => !["joint","name","center","halfExtents","rest","disabled","jointLimit","driveWeight"].includes(k)) ||
            !Number.isInteger(b.joint) || b.joint < 0 || b.joint >= 4096 || seen.has(b.joint) ||
            (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim() || b.name.length > 256)) ||
            (b.disabled !== undefined && typeof b.disabled !== "boolean"))
            return "Invalid or repeated bone joint.";
        const error = jointSettingsError(b);
        if (error) return error;
        seen.add(b.joint);
        enabled ||= !b.disabled;
        for (const v of [b.center, b.halfExtents]) {
            if (!v || typeof v !== "object" || Object.keys(v).length !== 3 || !axes.every(k => finite(v[k], limit)))
                return "Invalid bone box vector.";
        }
        if (axes.some(k => b.halfExtents[k] <= 0) || !affine(b.rest) ||
            !b.rest.every((v: number) => finite(v, limit)) || !boxPart(b, b.rest, limit))
            return "Invalid bone box size or rest transform.";
    }
    return enabled ? null : "Enable at least one bone box.";
}

/** Assign each referenced vertex to its strongest joint. Inverse binds already
 * map source positions into joint space. Multiplying by the mesh transform as
 * well would displace a skin twice. Rigid attachments are deliberately skipped. */
export function fitBoneBoxes(instances: readonly MeshInstance[], motion: GltfMotion | undefined, padding: number,
                             importTransform: readonly number[] | undefined, minimum: number, limit: number): BoneCollider3D {
    if (!motion?.influences.size) throw new Error("Per-bone collision needs a skinned glTF or GLB model.");
    if (instances.length > GLTF_MAX_PRIMITIVES) throw new Error("Too many mesh instances for per-bone collision.");
    const bounds = new Map<number, { lo: number[]; hi: number[] }>();
    let indicesRead = 0;
    for (const instance of instances) {
        const influence = motion.influences.get(instance);
        if (!influence) continue;
        const { positions, indices } = instance.primitive;
        const skin = motion.skins[influence.skin];
        indicesRead += indices.length;
        if (indicesRead > GLTF_MAX_VERTICES || indices.length % 3 || positions.length % 3 || !skin ||
            influence.joints.length !== positions.length / 3 * 4 || influence.weights.length !== influence.joints.length)
            throw new Error("Invalid or oversized skinned mesh.");
        const visited = new Set<number>();
        for (const vertex of indices) {
            if (visited.has(vertex)) continue;
            visited.add(vertex);
            const start = vertex * 4;
            let winner = start;
            for (let i = start + 1; i < start + 4; i++) {
                if (influence.weights[i] > influence.weights[winner]) winner = i;
            }
            const joint = influence.joints[winner], node = skin.joints[joint], inverse = skin.inverseBind[joint];
            if (!(influence.weights[winner] > 0) || !motion.nodes[node] || !affine(inverse))
                throw new Error("Missing bone weight or invalid inverse bind.");
            let box = bounds.get(node);
            if (!box) {
                if (bounds.size >= MAX_BONE_BOXES) throw new Error("Per-bone collision supports up to 128 weighted joints.");
                box = { lo: [Infinity,Infinity,Infinity], hi: [-Infinity,-Infinity,-Infinity] };
                bounds.set(node, box);
            }
            const offset = vertex * 3;
            const local = point(inverse, positions[offset], positions[offset+1], positions[offset+2]);
            for (let i = 0; i < 3; i++) {
                box.lo[i] = Math.min(box.lo[i], local[i]);
                box.hi[i] = Math.max(box.hi[i], local[i]);
            }
        }
    }
    if (!bounds.size) throw new Error("No skinned triangles available for per-bone collision.");
    const pose = sampleGltfPose(motion, 0);
    const bones = [...bounds].sort(([a],[b]) => a-b).map(([joint,{lo,hi}]): BoneBox3D => {
        const rest = imported(pose.world(joint), importTransform ?? motion.importTransform);
        const name = jointName(motion, joint);
        const half = (axis: number) => {
            const k = 4 * axis;
            const scale = Math.hypot(rest[k], rest[k+1], rest[k+2]);
            return Math.max(minimum / scale, (hi[axis]-lo[axis]) / 2) + padding / scale;
        };
        return { joint, ...(name && {name}), rest,
            center: {x:(lo[0]+hi[0])/2,y:(lo[1]+hi[1])/2,z:(lo[2]+hi[2])/2},
            halfExtents: {x:half(0),y:half(1),z:half(2)} };
    });
    const collider: BoneCollider3D = { kind: "bones", bones };
    const error = boneColliderError(collider, limit);
    if (error) throw new Error(error);
    return collider;
}

/** Reuse a full pose within a fixed step, even when a distant render uses
 * fewer joints. Missing, renamed or collapsed joints use their saved rest boxes. */
export function boneSampler3D(seconds: number, limit: number) {
    const cache = new Map<GltfMotion, { poses: Map<string, GltfPose>; joints: Set<number> }>();
    return function sample(collider: BoneCollider3D, motion?: GltfMotion, playback?: MotionPlayback,
                           jointTransforms?: ReadonlyMap<number, number[]>) {
        let pose: GltfPose | undefined;
        let rig = motion && cache.get(motion);
        if (motion) {
            if (!rig) {
                rig = { poses: new Map(), joints: new Set(motion.skins.flatMap(skin => skin.joints)) };
                cache.set(motion, rig);
            }
            const key = JSON.stringify(playback ?? null);
            pose = jointTransforms ? sampleGltfPose(motion, seconds, playback, jointTransforms) : rig.poses.get(key);
            if (!pose) {
                pose = sampleGltfPose(motion, seconds, playback);
                rig.poses.set(key, pose);
            }
        }
        const parts: ConvexMesh3D[] = [];
        let fallback = false;
        for (const b of collider.bones) {
            if (b.disabled) continue;
            let part;
            if (motion && pose && rig?.joints.has(b.joint) && motion.nodes[b.joint] && jointName(motion,b.joint) === b.name) {
                try {
                    part = boxPart(b, imported(pose.world(b.joint), motion.importTransform), limit);
                } catch {
                    // A replacement rig can fail while evaluating one of the joint's ancestors.
                    part = null;
                }
            }
            if (!part) { fallback = true; part = boxPart(b, b.rest, limit); }
            if (!part) throw new Error("Invalid bone box rest transform.");
            parts.push(part);
        }
        return { parts, fallback, ...(collider.ragdoll && { pose }) };
    };
}
