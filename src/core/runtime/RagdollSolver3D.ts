/**
 * @module RagdollSolver3D
 * @description Fixed-step position based dynamics for articulated boxes. Constraints act in world space.
 */
import { SPATIAL_3D_VALUE_MAX, type Vec3 } from "../document/Spatial3D";
import { boxPart, type BoneBox3D, type RagdollSettings } from "../geometry/BoneCollision3D";
import { multiplyMat4 } from "../import/Gltf";
import { bodyWorldMatrix3D, localDisplacement3D, worldDisplacement3D, worldShape } from "./BodyContact3D";
import { convexContact3D, sphereConvexContact3D, type ConvexHull3D, type ContactSphere3D } from "./ConvexContact3D";
import { ragdollInverse, type RagdollLink3D, type V3 as V, type Rotation as Q } from "./Ragdoll3D";
import type { GltfPose } from "../import/GltfMotion";
import { add, sub, scale, dot, cross, length, column, clamp, product, conjugate, rotate, turn, difference } from "./RagdollMath3D";
import { angularJoint, applyMotor, limitRotation, type AngularJoint } from "./RagdollJoint3D";
import type { Contact3D } from "./Collision3D";
import type { Body3D } from "./World3D";

const vector = (v: Vec3): V => [v.x,v.y,v.z];
const xyz = ([x,y,z]: V): Vec3 => ({ x,y,z });
function point(m: number[], [x,y,z]: V): V {
    return [m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]];
}

/** The original affine axes include all import, rig and ancestor scaling. Only the
 * incremental rotation about the center of mass is rigid. This also handles shear. */
interface Link {
    source: RagdollLink3D;
    basis: number[];
    origin: V;
    offset: V;
    axes: V[];
    radius: number;
    invI: number;
    p: V; q: Q;
    v: V; w: V;
    contact?: { n: V; r: V; push: number };
    /** Split positional corrections from impact velocities, including angular motion. */
    correction?: V;
    rotation?: Q;
}
interface Joint extends AngularJoint<Link> { anchor: V }
const delta = (b: Link) => product(b.q,conjugate(b.source.turn));
function link(source: RagdollLink3D, box: BoneBox3D, model: number[]): Link {
    const basis = multiplyMat4(model,source.matrix);
    const p = point(basis,vector(box.center));
    const axes = vector(box.halfExtents).map((h,i) => scale(column(basis,i*4),h));
    const lengths = axes.map(length);
    // Equal masses and the mean of the three principal cuboid moments.
    const moment = lengths.reduce((sum,d) => sum+d*d,0)*2/9;
    if (!(moment > 0) || !Number.isFinite(moment)) throw new Error("Collapsed ragdoll link.");
    return { source, basis, axes, radius: lengths[0]+lengths[1]+lengths[2], invI: 1/moment,
        origin:p, offset:sub(column(basis,12),p), p, q:source.turn, v:source.velocity, w:source.spin };
}

/** Inverse effective mass along the constraint, including leverage at an off-center pivot. */
function weight(b: Link, arm: V, n: V) {
    const torque = cross(arm,n);
    return 1+dot(torque,torque)*b.invI;
}
function project(b: Link, arm: V, push: V) {
    b.p = add(b.p,push);
    b.q = turn(b.q,clamp(scale(cross(arm,push),b.invI),.4));
}
function connect(joint: Joint, fixedRotation = false) {
    const { child, parent, anchor } = joint;
    const a = rotate(delta(child),child.offset), b = rotate(delta(parent),anchor);
    const error = sub(add(parent.p,b),add(child.p,a));
    if (fixedRotation) {
        child.p = add(child.p,scale(error,.5));
        parent.p = sub(parent.p,scale(error,.5));
        return;
    }
    const distance = length(error);
    if (distance > 1e-9) {
        const n = scale(error,1/distance);
        const push = scale(error,1/(weight(child,a,n)+weight(parent,b,n)));
        project(child,a,push);
        project(parent,b,scale(push,-1));
    }
    limitRotation(joint);
}

interface Solid { min: V; max: V; hull?: ConvexHull3D; sphere?: ContactSphere3D }

/** Build world geometry once per tick, shared by all ragdoll contact iterations. */
function prepareSolids(bodies: ReadonlyMap<string,Body3D>, sources: Body3D[]): Solid[] {
    const solids: Solid[] = [];
    for (const body of sources) {
        const s = worldShape(bodies,body);
        if (s.collider?.kind === "sphere") {
            const center = vector(s.transform.position), radius = s.collider.radius, r: V = [radius,radius,radius];
            solids.push({ min:sub(center,r),max:add(center,r),sphere:{ center,radius } });
        } else for (const hull of s.convexParts ?? []) {
            const min: V = [Infinity,Infinity,Infinity], max: V = [-Infinity,-Infinity,-Infinity];
            for (const p of hull.vertices) for (let k=0;k<3;k++) {
                min[k] = Math.min(min[k],p[k]); max[k] = Math.max(max[k],p[k]);
            }
            solids.push({ min,max,hull });
        }
    }
    return solids;
}

function nearby(solid: Solid, p: V, extent: V) {
    for (let i=0;i<3;i++) if (solid.min[i] >= p[i]+extent[i] || solid.max[i] <= p[i]-extent[i]) return false;
    return true;
}

/** Opposite faces are parallel. Polyhedron SAT only needs three unique axes
 * and edge directions. A sphere still needs all twelve finite edge segments. */
function boxHull(p: V, [x,y,z]: V[], sphere: boolean): ConvexHull3D {
    const vertices: V[] = [], edges: [V,V][] = [];
    for (let i=0;i<8;i++) {
        const v = add(p,add(scale(x,i&1?1:-1),add(scale(y,i&2?1:-1),scale(z,i&4?1:-1))));
        vertices.push(v);
        for (const bit of [1,2,4]) if (i === bit || (sphere && (i & bit))) edges.push([vertices[i-bit],v]);
    }
    return { vertices, normals:[cross(x,y),cross(y,z),cross(z,x)],edges };
}
function bounds(axes: V[]) {
    return [0,1,2].map(k => Math.abs(axes[0][k])+Math.abs(axes[1][k])+Math.abs(axes[2][k])) as V;
}
function collide(b: Link, solid: Solid, fixedRotation = false) {
    const q = delta(b), axes = b.axes.map(a => rotate(q,a));
    const extent = bounds(axes);
    if (!nearby(solid,b.p,extent)) return;
    const box = boxHull(b.p,axes,!!solid.sphere);
    const hit = solid.sphere ? sphereConvexContact3D(solid.sphere,box) : convexContact3D(box,solid.hull!);
    if (!hit) return;
    const n = solid.sphere ? scale(hit.normal,-1) : hit.normal;
    // Support feature centroid. Coplanar faces should not receive a corner torque.
    let r: V = [0,0,0];
    for (const axis of axes) {
        const d = dot(n,axis);
        if (Math.abs(d) > 1e-6*length(axis)) r = add(r,scale(axis,d>0?-1:1));
    }
    const push = fixedRotation ? hit.depth : hit.depth / weight(b,r,n);
    if (fixedRotation) b.p = add(b.p,scale(n,push));
    else project(b,r,scale(n,push));
    b.contact = { n,r,push:push+(b.contact?.push ?? 0) };
}
function friction(b: Link, dt: number) {
    if (!b.contact) return;
    const { n,r,push } = b.contact;
    const velocity = add(b.v,cross(b.w,r)), normal = dot(velocity,n);
    const tangent = sub(velocity,scale(n,normal)), speed = length(tangent);
    const impulse = (p: V) => {
        b.v = add(b.v,p);
        b.w = add(b.w,scale(cross(r,p),b.invI));
    };
    if (normal < 0) impulse(scale(n,-normal/weight(b,r,n)));
    if (speed > 1e-9) {
        const t = scale(tangent,1/speed);
        impulse(scale(t,-Math.min(speed/weight(b,r,t),.5*push/dt)));
    }
}

function prepare(bodies: ReadonlyMap<string,Body3D>, actor: RagdollActor3D, walls: Solid[], dt: number, diagnostics: string[]) {
    const { body, imported, restitution, target } = actor;
    const state = body.ragdoll, collider = body.collider;
    if (!state?.links || collider?.kind !== "bones" || !collider.ragdoll) throw new Error("Missing ragdoll pose.");
    const world = bodyWorldMatrix3D(bodies,body);
    const model = imported ? multiplyMat4(world,imported) : world;
    const inverse = ragdollInverse(model);
    const boxes = collider.bones.filter(b => !b.disabled);
    const links = state.links.map((s,i) => link(s,boxes[i],model));
    const byId = new Map(links.map(b => [b.source.joint,b]));
    const joints: Joint[] = [];
    let steps = 1;
    const min: V = [Infinity,Infinity,Infinity], max: V = [-Infinity,-Infinity,-Infinity];
    let invalid = false;
    for (const [i,child] of links.entries()) {
        const s = child.source;
        if (s.parent !== null) {
            const parent = byId.get(s.parent)!;
            const angular = angularJoint(child,parent,boxes[i],collider.ragdoll,target,() => { invalid = true; });
            joints.push({ ...angular,anchor:sub(point(parent.basis,s.anchor),parent.p) });
        }
        const travel = (length(child.v) + collider.ragdoll.gravity*dt)*dt;
        const r = child.radius + travel;
        for (let k=0;k<3;k++) {
            min[k] = Math.min(min[k],child.p[k]-2*r);
            max[k] = Math.max(max[k],child.p[k]+2*r);
        }
        if (walls.some(wall => nearby(wall,child.p,[r,r,r]))) {
            // Project motion on each independent face normal. A very thin
            // sheet can still slide parallel to a wall at normal speed.
            steps = Math.max(steps, travelSteps(child,child.v,collider.ragdoll.gravity,dt));
        }
    }
    if (invalid && diagnostics.length<32) diagnostics.push(body.nodeId + ": skipped invalid ragdoll drive target.");
    const nearbyWalls = walls.filter(w => w.max.every((x,k) => x >= min[k] && w.min[k] <= max[k]));
    // A glTF node index need not follow its parent. Visit roots first when
    // closing any residual angular errors left by the last contact iteration.
    const ordered: Joint[] = [];
    if (joints.some(j => j.motor || typeof j.limit !== "number")) {
        const pending = new Map(joints.map(j => [j.child,j]));
        function collect(joint: Joint) {
            if (!pending.delete(joint.child)) return;
            const ancestor = pending.get(joint.parent);
            if (ancestor) collect(ancestor);
            ordered.push(joint);
        }
        joints.forEach(collect);
    }
    return { body, links, joints, ordered, steps, boxes, settings: collider.ragdoll, restitution, walls:nearbyWalls, imported, inverse };
}
type Rig = ReturnType<typeof prepare>;
function travelSteps(child: Link, velocity: V, gravity: number, dt: number) {
    let steps = 1;
    for (let i=0;i<3;i++) {
        const n = cross(child.axes[(i+1)%3],child.axes[(i+2)%3]);
        const extent = Math.abs(dot(n,child.axes[i]));
        if (!(extent > 0)) return Infinity;
        const distance = (Math.abs(dot(n,velocity))+Math.abs(n[1])*gravity*dt)*dt;
        steps = Math.max(steps,Math.ceil(distance/extent));
    }
    return steps;
}

function finish(bodies: ReadonlyMap<string,Body3D>, rig: Rig, dt: number): Body3D {
    const { body, links, boxes, imported, inverse } = rig;
    const root = links.find(b => b.source.parent === null)!;
    const travel = sub(root.p,root.origin);
    const position = add(vector(body.transform.position),vector(localDisplacement3D(bodies,body,xyz(travel))));
    const velocity = localDisplacement3D(bodies,body,xyz(root.v));
    const solved = links.map(b => {
        const q = delta(b);
        const rotated = [0,4,8].flatMap(i => [...rotate(q,column(b.basis,i)),0]);
        const origin = sub(add(b.p,rotate(q,b.offset)),travel);
        const matrix = multiplyMat4(inverse,[...rotated,...origin,1]);
        if ([...matrix,...b.v,...b.w,...b.q,...position,...vector(velocity)].some(x => !Number.isFinite(x) || Math.abs(x)>SPATIAL_3D_VALUE_MAX))
            throw new Error("Ragdoll pose exceeds the simulation bounds.");
        return { ...b.source, matrix, turn:b.q, velocity:b.v, spin:b.w };
    });
    const boneParts = solved.map(({matrix},i) => {
        const part = boxPart(boxes[i],imported ? multiplyMat4(imported,matrix) : matrix,SPATIAL_3D_VALUE_MAX);
        if (!part) throw new Error("Invalid ragdoll collision pose.");
        return part;
    });
    const ragdoll = { ...body.ragdoll!, links:solved };
    const duration = rig.settings.getUp?.after ?? rig.settings.blendIn;
    if (duration) ragdoll.elapsed = Math.min(duration, (ragdoll.elapsed ?? 0) + dt);
    return { ...body, transform:{ ...body.transform, position:xyz(position) }, velocity, boneParts, ragdoll };
}

/** Ordinary dynamic bodies translate in their parent's space. Use world velocity
 * and an offset from their original hulls during the shared solve. */
interface Mover {
    body: Body3D;
    parts: Solid[];
    p: V; v: V;
    restitution: number;
    extent: number;
}
type Participant = Rig | Mover;
interface Entry { actor: Rig; link: Link; min: V; max: V }
interface Pair {
    a: Link; b: Link | Mover;
    first: string; second: string;
    restitution: number;
    steps: number;
    hit?: { n: V; arm: V; other: V; bounce: number };
}
interface Island { rigs: Rig[]; movers: Mover[]; pairs: Pair[]; steps: number }
const zero: V = [0,0,0];
const less = (a: string,b: string) => a<b ? -1 : a>b ? 1 : 0;
const order = (a: {body:Body3D}, b: {body:Body3D}) => less(a.body.nodeId,b.body.nodeId);
function overlaps(a: Pick<Solid,"min"|"max">, b: Pick<Solid,"min"|"max">) {
    for (let k=0;k<3;k++) if (a.max[k]<b.min[k] || b.max[k]<a.min[k]) return false;
    return true;
}

/** Each connected set takes its own substeps. A fast projectile on one side
 * of the map cannot slow down a character elsewhere. Sweep the joint AABBs in
 * x, screening adjacent links and ordinary-vs-ordinary pairs before SAT. */
function islands(rigs: Rig[], movers: Mover[], dt: number, diagnostics: string[]): Island[] {
    const parent = new Map<Participant,Participant>();
    function root(a: Participant): Participant {
        let r = a;
        while (parent.has(r)) r = parent.get(r)!;
        if (a!==r) parent.set(a,r);
        return r;
    }
    const links: Entry[] = [];
    for (const actor of rigs) if (actor.settings.dynamicContacts || actor.settings.selfCollision) {
        for (const link of actor.links) {
            const extent = bounds(link.axes);
            const travel = Math.min(2,length(link.w)*dt)*link.radius + actor.settings.gravity*dt*dt;
            // Margin for pivot corrections and secondary impacts within the tick.
            for (let k=0;k<3;k++) extent[k] += travel + Math.abs(link.v[k])*dt + .1*extent[k];
            links.push({ actor,link,min:sub(link.p,extent),max:add(link.p,extent) });
        }
    }
    links.sort((a,b) => a.min[0]-b.min[0] || order(a.actor,b.actor) || a.link.source.joint-b.link.source.joint);
    const pairs: { actor: Rig; pair: Pair }[] = [];
    function pair({ actor,link:a }: Entry, other: Participant, b: Link | Mover) {
        const leader = root(actor), tail = root(other);
        if (leader!==tail) parent.set(tail,leader);
        const relative = sub(a.v,b.v);
        const gravity = Math.abs(actor.settings.gravity - ("settings" in other ? other.settings.gravity : 0));
        let steps = travelSteps(a,relative,gravity,dt);
        if ("source" in b) steps = Math.max(steps, travelSteps(b,relative,gravity,dt));
        else if (b.extent>0) steps = Math.max(steps, Math.ceil(length(b.v)*dt/b.extent));
        pairs.push({ actor, pair:{ a,b,first:actor.body.nodeId,second:other.body.nodeId,steps,
            restitution:actor===other ? 0 : Math.max(actor.restitution,other.restitution) } });
    }
    // Bound pathologically overlapping rigs while retaining deterministic order.
    const limit = 8192;
    for (let i=0;i<links.length && pairs.length<limit;i++) {
        const a = links[i];
        for (let j=i+1;j<links.length && links[j].min[0]<=a.max[0] && pairs.length<limit;j++) {
            const b = links[j];
            if (a.actor === b.actor) {
                if (!a.actor.settings.selfCollision || a.link.source.parent===b.link.source.joint ||
                    b.link.source.parent===a.link.source.joint) continue;
            } else if (!a.actor.settings.dynamicContacts || !b.actor.settings.dynamicContacts) continue;
            if (overlaps(a,b)) pair(a,b.actor,b.link);
        }
    }
    for (const mover of movers) {
        if (pairs.length>=limit) break;
        const min: V = [Infinity,Infinity,Infinity], max: V = [-Infinity,-Infinity,-Infinity];
        for (const p of mover.parts) for (let k=0;k<3;k++) {
            min[k] = Math.min(min[k],p.min[k]); max[k] = Math.max(max[k],p.max[k]);
        }
        for (let k=0;k<3;k++) {
            min[k] += Math.min(0,mover.v[k]*dt); max[k] += Math.max(0,mover.v[k]*dt);
        }
        for (const a of links) {
            if (a.min[0]>max[0] || pairs.length>=limit) break;
            if (a.actor.settings.dynamicContacts && overlaps(a,{min,max})) pair(a,mover,mover);
        }
    }
    if (pairs.length===limit) diagnostics.push("Ragdoll contact candidate limit reached (8192).");
    const groups = new Map<Participant,Island>();
    for (const rig of rigs) {
        const r = root(rig);
        let group = groups.get(r);
        if (!group) groups.set(r,group = {rigs:[], movers:[], pairs:[], steps:1});
        group.rigs.push(rig);
        group.steps = Math.max(group.steps,rig.steps);
    }
    for (const mover of movers) groups.get(root(mover))?.movers.push(mover);
    for (const { actor,pair } of pairs) {
        const group = groups.get(root(actor))!;
        group.pairs.push(pair);
        group.steps = Math.max(group.steps,pair.steps);
    }
    return [...groups.values()];
}

/** Contact arms point to the support feature nearest the other body's center.
 * An impact off the middle of a face can spin a link even when the other body
 * is a translation-only projectile. */
function arm(axes: V[], n: V, toward: V): V {
    let r = zero;
    for (const axis of axes) {
        const d = dot(n,axis);
        const factor = Math.abs(d)>1e-6*length(axis) ? (d>0?-1:1) :
            Math.min(1,Math.max(-1,dot(toward,axis)/dot(axis,axis)));
        r = add(r,scale(axis,factor));
    }
    return r;
}
function split(b: Link, r: V, amount: V, fixedRotation: boolean) {
    b.correction = add(b.correction ?? zero,amount);
    if (fixedRotation) {
        b.p = add(b.p,amount);
        return;
    }
    const before = b.q;
    project(b,r,amount);
    b.rotation = product(product(b.q,conjugate(before)),b.rotation ?? [0,0,0,1]);
}
function pairContact(pair: Pair, fixedRotation = false) {
    const { a,b } = pair;
    const qa = delta(a), axes = a.axes.map(x => rotate(qa,x)), extent = bounds(axes);
    let hit: Contact3D | null = null, other = zero, r = zero;
    if ("source" in b) {
        const d = sub(b.p,a.p);
        for (let k=0;k<3;k++) if (Math.abs(d[k])>=extent[k]+b.radius) return;
        const qb = delta(b), next = b.axes.map(x => rotate(qb,x)), half = bounds(next);
        for (let k=0;k<3;k++) if (Math.abs(d[k])>=extent[k]+half[k]) return;
        hit = convexContact3D(boxHull(a.p,axes,false),boxHull(b.p,next,false));
        if (!hit) return;
        // Use one shared tangential point so the two normal impulses conserve
        // angular momentum. Select the middle of the overlapping features.
        const ra = arm(axes,hit.normal,d), rb = arm(next,scale(hit.normal,-1),scale(d,-1));
        r = scale(add(ra,add(d,rb)),.5);
        other = sub(r,d);
    } else {
        const p = sub(a.p,b.p);
        for (const part of b.parts) {
            if (!nearby(part,p,extent)) continue;
            const box = boxHull(p,axes,!!part.sphere);
            const contact = part.sphere ? sphereConvexContact3D(part.sphere,box) : convexContact3D(box,part.hull!);
            if (!contact || (hit && contact.depth<=hit.depth)) continue;
            hit = part.sphere ? { depth:contact.depth,normal:scale(contact.normal,-1) } : contact;
            const center = scale(add(part.min,part.max),.5);
            r = arm(axes,hit.normal,sub(center,p));
        }
        if (!hit) return;
    }
    const n = hit.normal;
    const mass = fixedRotation ? 2 : weight(a,r,n)+("source" in b ? weight(b,other,n) : 1);
    const push = scale(n,hit.depth/mass);
    split(a,r,push,fixedRotation);
    if ("source" in b) split(b,other,scale(push,-1),fixedRotation);
    else b.p = sub(b.p,push);
    const speed = dot(sub(add(a.v,cross(a.w,r)),"source" in b ? add(b.v,cross(b.w,other)) : b.v),n);
    pair.hit = { n,arm:r,other,bounce:pair.restitution*Math.max(0,-speed) };
}
function exchange({a,b,hit}: Pair) {
    if (!hit) return;
    const { n,arm:r,other,bounce } = hit;
    const speed = dot(sub(add(a.v,cross(a.w,r)),"source" in b ? add(b.v,cross(b.w,other)) : b.v),n);
    if (speed>=bounce) return;
    const mass = weight(a,r,n)+("source" in b ? weight(b,other,n) : 1);
    const push = scale(n,(bounce-speed)/mass);
    a.v = add(a.v,push);
    a.w = add(a.w,scale(cross(r,push),a.invI));
    b.v = sub(b.v,push);
    if ("source" in b) b.w = sub(b.w,scale(cross(other,push),b.invI));
}

/** Existing dynamic bodies have a local translation and no angular state.
 * Project their shared displacement back into the usual static solver. */
function translated(bodies: ReadonlyMap<string,Body3D>, mover: Mover): Body3D {
    const body = mover.body;
    const d = localDisplacement3D(bodies,body,xyz(mover.p));
    const position = xyz(add(vector(body.transform.position),vector(d)));
    const velocity = localDisplacement3D(bodies,body,xyz(mover.v));
    if ([...vector(position),...vector(velocity)].some(v=>!Number.isFinite(v) || Math.abs(v)>SPATIAL_3D_VALUE_MAX))
        throw new Error("Dynamic actor exceeds the simulation bounds.");
    return { ...body, transform:{...body.transform,position}, velocity };
}

type Resolve = (body: Body3D, restitution: number) => boolean;
function integrate(group: Island, dt: number, guard: (m: Mover)=>void) {
    const { rigs, movers, pairs } = group;
    const previous = new Map<Link,{p:V;q:Q}>();
    let energy = 0;
    for (const { settings, links, joints } of rigs) {
        // Account for work supplied by active motors in the island energy budget.
        if (settings.drive) for (const joint of joints) applyMotor(joint,dt);
        const decay = Math.exp(-settings.damping*dt);
        for (const b of links) {
            previous.set(b,{p:b.p,q:b.q});
            b.contact = undefined;
            b.correction = undefined;
            b.rotation = undefined;
            b.v = scale(add(b.v,[0,-settings.gravity*dt,0]),decay);
            b.w = scale(b.w,decay);
            energy += dot(b.v,b.v)+dot(b.w,b.w)/b.invI;
            b.p = add(b.p,scale(b.v,dt));
            b.q = turn(b.q,scale(b.w,dt));
        }
    }
    for (const b of movers) {
        energy += dot(b.v,b.v);
        b.p = add(b.p,scale(b.v,dt));
        guard(b);
    }
    for (const pair of pairs) pair.hit = undefined;
    for (let pass=0;pass<12;pass++) {
        // Correct residual angles once, then keep them fixed while relaxing
        // pivots and contacts displaced by the final orientation change.
        if (pass===8) {
            let changed = false;
            for (const { ordered } of rigs) {
                for (const joint of ordered) if (limitRotation(joint,true)) changed = true;
            }
            if (!changed) break;
        }
        const fixed = pass>=8;
        for (const { joints } of rigs) {
            for (let i=0;i<joints.length;i++) connect(joints[pass%2 ? joints.length-1-i : i],fixed);
        }
        for (const pair of pairs) pairContact(pair,fixed);
        for (const { links, walls } of rigs) {
            for (const b of links) for (const solid of walls) if (nearby(solid,b.p,[b.radius,b.radius,b.radius])) collide(b,solid,fixed);
        }
        for (const b of movers) guard(b);
    }
    for (const [b,old] of previous) {
        const travel = sub(b.p,old.p);
        b.v = scale(b.correction ? sub(travel,b.correction) : travel,1/dt);
        b.w = scale(difference(b.rotation ? product(conjugate(b.rotation),b.q) : b.q,old.q),1/dt);
        friction(b,dt);
    }
    // Only actual approach velocity should produce a bounce. Revisit touching
    // pairs for stacks where resolving one impact changes another's velocity.
    for (let pass=0;pass<4;pass++) for (const pair of pairs) exchange(pair);
    let settled = 0;
    for (const b of previous.keys()) settled += dot(b.v,b.v)+dot(b.w,b.w)/b.invI;
    for (const b of movers) settled += dot(b.v,b.v);
    // Limit correction energy for the entire contact island. A stationary actor
    // can receive momentum from its neighbor without being clamped back to zero.
    const attenuation = settled > energy ? Math.sqrt(energy/settled) : 1;
    for (const b of previous.keys()) {
        b.v = scale(b.v,attenuation);
        b.w = clamp(scale(b.w,attenuation),40);
    }
    for (const b of movers) b.v = scale(b.v,attenuation);
}

export interface RagdollActor3D {
    body: Body3D;
    restitution: number;
    imported?: readonly number[];
    target?: GltfPose;
    extent?: number;
    trigger?: boolean;
}

/** Advance each ragdoll once and include only swept dynamic neighbors in its
 * solve. Commit the whole connected set together or keep the last safe poses. */
export function solveRagdolls3D(bodies: Map<string,Body3D>, actors: RagdollActor3D[], statics: Body3D[],
    dt: number, resolve: Resolve, diagnostics: string[]) {
    const rigs: Rig[] = [], movers: Mover[] = [];
    const moved = new Set<string>(), contacts = new Set<string>();
    let walls: Solid[] | undefined;
    for (const actor of actors) {
        const { body, trigger } = actor;
        if (!body.ragdoll?.links) continue;
        moved.add(body.nodeId);
        try {
            walls ??= prepareSolids(bodies,statics);
            const rig = prepare(bodies,actor,walls,dt,diagnostics);
            if (trigger) rig.settings = { ...rig.settings, dynamicContacts:false };
            rigs.push(rig);
        } catch (error) {
            diagnostics.push(body.nodeId + ": retained last ragdoll pose. " + (error instanceof Error ? error.message : ""));
        }
    }
    if (rigs.some(r=>r.settings.dynamicContacts)) {
        for (const { body, restitution, extent, trigger } of actors) {
            if (trigger || body.ragdoll?.links || !body.dynamic || (!body.collider && !body.solidParts?.length)) continue;
            try {
                const parts = prepareSolids(bodies,[body]);
                if (parts.length) movers.push({ body,parts,p:zero,v:vector(worldDisplacement3D(bodies,body,body.velocity)),
                    restitution,extent:extent ?? Infinity });
            } catch (error) {
                diagnostics.push(body.nodeId + ": skipped ragdoll contact. " + (error instanceof Error ? error.message : ""));
            }
        }
    }
    function guard(mover: Mover) {
        if (!statics.length) return;
        const body = translated(bodies,mover);
        if (!resolve(body,mover.restitution)) throw new Error("Unresolved dynamic contact.");
        const d = sub(vector(body.transform.position),vector(mover.body.transform.position));
        mover.p = vector(worldDisplacement3D(bodies,body,xyz(d)));
        mover.v = vector(worldDisplacement3D(bodies,body,body.velocity));
    }
    for (const group of islands(rigs.sort(order),movers.sort(order),dt,diagnostics)) {
        const { steps } = group;
        const id = group.rigs[0].body.nodeId;
        for (const m of group.movers) moved.add(m.body.nodeId);
        const hits = new Set<Pair>();
        try {
            if (steps>8) diagnostics.push(id + ": ragdoll movement limited to eight collision substeps.");
            if (!Number.isFinite(steps)) throw new Error("Invalid ragdoll substep count.");
            for (let i=0;i<Math.min(8,steps);i++) {
                integrate(group,dt/steps,guard);
                for (const pair of group.pairs) if (pair.hit && pair.first!==pair.second) hits.add(pair);
            }
            const solved = [...group.rigs.map(r=>finish(bodies,r,dt)), ...group.movers.map(m=>translated(bodies,m))];
            for (const body of solved) bodies.set(body.nodeId,body);
            for (const {first,second} of hits) {
                contacts.add(JSON.stringify([first,second]));
                contacts.add(JSON.stringify([second,first]));
            }
        } catch (error) {
            diagnostics.push(id + ": retained last ragdoll pose. " + (error instanceof Error ? error.message : ""));
        }
    }
    return { moved,contacts };
}
