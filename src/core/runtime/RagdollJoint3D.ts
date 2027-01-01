/**
 * @module RagdollJoint3D
 * @description Activation-relative joint limits and capped animation motors for the fixed-step ragdoll solver.
 */
import type { BoneBox3D, RagdollDrive, RagdollSettings } from "../geometry/BoneCollision3D";
import { multiplyMat4 } from "../import/Gltf";
import type { GltfPose } from "../import/GltfMotion";
import { ragdollInverse, type RagdollLink3D, type Rotation as Q, type V3 as V } from "./Ragdoll3D";
import { add, sub, scale, dot, cross, length, column, clamp, product, conjugate, rotate, turn, difference } from "./RagdollMath3D";

const identity: Q = [0,0,0,1];
const radians = Math.PI/180;
interface AngularLink {
    source: RagdollLink3D;
    basis: number[];
    invI: number;
    q: Q;
    w: V;
}
interface Cone { axis: V; swing: number; min: number; max: number }
export interface AngularJoint<T extends AngularLink = AngularLink> {
    child: T;
    parent: T;
    limit: number | Cone;
    motor?: { target: Q; weight: number; drive: RagdollDrive };
}

/** Project the full relative rotation to a swing cone and signed twist
 * about the original axis. At exactly 180° of swing, twist is indeterminate. */
function bounded(q: Q, limit: number | Cone): Q {
    if (typeof limit === "number") return turn(identity,clamp(difference(q,identity),limit));
    const { axis, swing, min, max } = limit;
    if (!swing && !min && !max) return identity;
    const component = dot(axis,[q[0],q[1],q[2]]);
    const sign = q[3]<0 ? -1 : 1;
    const twist = Math.hypot(component,q[3]) < 1e-12 ? 0 : 2*Math.atan2(sign*component,Math.abs(q[3]));
    // Select the nearest stop even when a step crosses the ±180° seam.
    const stopped = twist>=min && twist<=max ? twist :
        Math.cos(twist-min) > Math.cos(twist-max) ? min : max;
    const hinge = turn(identity,scale(axis,stopped));
    if (!swing) return hinge;
    const freeSwing = product(q,turn(identity,scale(axis,-twist)));
    const cone = turn(identity,clamp(difference(freeSwing,identity),swing));
    return product(cone,hinge);
}

function unit(v: V): V {
    const n = length(v);
    if (!(n>0) || !Number.isFinite(n)) throw new Error("Invalid ragdoll drive basis.");
    return scale(v,1/n);
}

/** Orthonormalize with the chosen hinge axis first. Keep the third axis
 * reflected on mirrored rigs, including mirrors above the imported skeleton. */
function frame(m: number[], k: number) {
    const x = unit(column(m,k*4)), tangent = unit(column(m,((k+1)%3)*4));
    const normal = cross(x,tangent);
    const det = dot(normal,unit(column(m,((k+2)%3)*4)));
    if (!(Math.abs(det)>1e-10)) throw new Error("Collapsed ragdoll drive basis.");
    const z = unit(normal), sign = Math.sign(det);
    return { x, y:cross(z,x), z:scale(z,sign), sign };
}

/** Undo saved rigid turns to recover the activation axes. Translation does
 * not enter the angular solve. This works after restoring a moving rig too. */
function activation(link: AngularLink) {
    const inverse = conjugate(link.source.turn);
    return [...[0,4,8].flatMap(k => [...rotate(inverse,column(link.basis,k)),0]),0,0,0,1];
}

function animationTarget(parent: AngularLink, child: AngularLink, pose: GltfPose, k: number): Q {
    const basis = activation(child);
    const world = frame(basis,k);
    const local = frame(multiplyMat4(ragdollInverse(activation(parent)),basis),k);
    const goal = frame(multiplyMat4(ragdollInverse(pose.world(parent.source.joint)),pose.world(child.source.joint)),k);
    if (goal.sign !== local.sign) throw new Error("Reflected ragdoll target.");
    // Lift a parent-local direction into the activation frame without passing
    // any translation, nonuniform scale, or shear to the physical motor.
    const lift = (v: V) => add(add(scale(world.x,dot(local.x,v)), scale(world.y,dot(local.y,v))),scale(world.z,dot(local.z,v)));
    const x = lift(goal.x), y = lift(goal.y), axis = cross(world.x,x), n = length(axis);
    const cosine = dot(world.x,x);
    const swing = n>1e-12 ? turn(identity,scale(axis,Math.atan2(n,cosine)/n)) :
        cosine<0 ? turn(identity,scale(world.y,Math.PI)) : identity;
    const tangent = rotate(swing,world.y);
    return turn(swing,scale(x,Math.atan2(dot(x,cross(tangent,y)),dot(tangent,y))));
}

/** Compile constant limits and sample one target for all iterations and substeps.
 * A temporary animation singularity disables only the affected motor. */
export function angularJoint<T extends AngularLink>(child: T, parent: T, box: BoneBox3D, settings: RagdollSettings,
                             pose: GltfPose | undefined, invalidTarget: () => void): AngularJoint<T> {
    const joint: AngularJoint<T> = { child, parent, limit:settings.limitDegrees*radians };
    const limits = box.jointLimit, k = limits?.axis === "z" ? 2 : limits?.axis === "y" ? 1 : 0;
    if (limits) {
        const basis = frame(activation(child),k);
        // Rotations are axial vectors, so positive local twist reverses on reflection.
        joint.limit = { axis:scale(basis.x,basis.sign), swing:limits.swingDegrees*radians,
            min:limits.twistMinDegrees*radians, max:limits.twistMaxDegrees*radians };
    }
    const weight = box.driveWeight ?? 1, drive = settings.drive;
    if (drive?.maxAcceleration && (drive.stiffness || drive.damping) && weight>0 && pose) {
        try {
            const target = bounded(animationTarget(parent,child,pose,k),joint.limit);
            joint.motor = { target, weight, drive };
        } catch {
            invalidTarget();
        }
    }
    return joint;
}

/** The same inverse inertia split is used for joint projection and motor
 * impulses. A motor thus exerts equal and opposite torque on its two links. */
export function limitRotation({child,parent,limit}: AngularJoint, parentFixed = false) {
    if (typeof limit==="number" && limit>=Math.PI) return false;
    const excess = typeof limit==="number" ? difference(child.q,parent.q,limit) :
        difference(child.q,product(parent.q,bounded(product(conjugate(parent.q),child.q),limit)));
    if (dot(excess,excess)<1e-24) return false;
    const sum = child.invI + (parentFixed ? 0 : parent.invI);
    child.q = turn(child.q,scale(excess,-child.invI/sum));
    if (!parentFixed) parent.q = turn(parent.q,scale(excess,parent.invI/sum));
    return true;
}

export function applyMotor({child,parent,motor}: AngularJoint, dt: number) {
    if (!motor) return;
    const { target, weight, drive } = motor;
    const error = difference(product(parent.q,target),child.q);
    const speed = sub(child.w,parent.w);
    // Implicit spring and damper. Limit the change in relative angular velocity
    // before contact and pivot projection, independently of solver pass count.
    const drag = drive.damping+dt*drive.stiffness;
    const acceleration = scale(sub(scale(error,drive.stiffness),scale(speed,drag)),1/(1+dt*drag));
    const impulse = scale(clamp(acceleration,drive.maxAcceleration),dt*weight/(child.invI+parent.invI));
    child.w = add(child.w,scale(impulse,child.invI));
    parent.w = sub(parent.w,scale(impulse,parent.invI));
}
