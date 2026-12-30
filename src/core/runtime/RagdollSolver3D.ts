/**
 * @module RagdollSolver3D
 * @description Fixed-step position based dynamics for articulated boxes. Constraints act in world space.
 */
import { SPATIAL_3D_VALUE_MAX, type Vec3 } from "../document/Spatial3D";
import { boxPart, type BoneBox3D, type RagdollSettings } from "../geometry/BoneCollision3D";
import { multiplyMat4 } from "../import/Gltf";
import { bodyWorldMatrix3D, localDisplacement3D, worldShape } from "./BodyContact3D";
import { convexContact3D, sphereConvexContact3D, type ConvexHull3D, type ContactSphere3D } from "./ConvexContact3D";
import { ragdollInverse, type RagdollLink3D, type V3 as V, type Rotation as Q } from "./Ragdoll3D";
import type { Body3D } from "./World3D";

const add = (a: V, b: V): V => [a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const sub = (a: V, b: V): V => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const scale = (a: V, k: number): V => [a[0]*k,a[1]*k,a[2]*k];
const dot = (a: V, b: V) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross = (a: V, b: V): V => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const length = (a: V) => Math.sqrt(dot(a,a));
const vector = (v: Vec3): V => [v.x,v.y,v.z];
const xyz = ([x,y,z]: V): Vec3 => ({ x,y,z });
const column = (m: number[], i: number): V => [m[i],m[i+1],m[i+2]];
function point(m: number[], [x,y,z]: V): V {
    return [m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]];
}
function clamp(v: V, limit: number) {
    const n = length(v);
    return n > limit ? scale(v,limit/n) : v;
}

const conjugate = ([x,y,z,w]: Q): Q => [-x,-y,-z,w];
function product([x,y,z,w]: Q, [a,b,c,d]: Q): Q {
    const q: Q = [w*a+x*d+y*c-z*b,w*b+y*d+z*a-x*c,w*c+z*d+x*b-y*a,w*d-x*a-y*b-z*c];
    const n = Math.hypot(...q);
    return [q[0]/n,q[1]/n,q[2]/n,q[3]/n];
}
function rotate(q: Q, v: V): V {
    const xyz: V = [q[0],q[1],q[2]];
    const u = scale(cross(xyz,v),2);
    return add(v,add(scale(u,q[3]),cross(xyz,u)));
}
function turn(q: Q, axis: V): Q {
    const n = length(axis);
    if (n < 1e-12) return q;
    const [x,y,z] = scale(axis,Math.sin(n/2)/n);
    return product([x,y,z,Math.cos(n/2)],q);
}
function difference(a: Q, b: Q, limit = 0): V {
    const [x,y,z,w] = product(a,conjugate(b)), s = Math.hypot(x,y,z);
    const angle = 2*Math.atan2(s,Math.abs(w));
    return angle <= limit || s < 1e-12 ? [0,0,0] : scale([x,y,z],(angle-limit)*(w<0?-1:1)/s);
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
}
interface Joint { child: Link; parent: Link; anchor: V }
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
function connect({ child, parent, anchor }: Joint, limit: number) {
    const a = rotate(delta(child),child.offset), b = rotate(delta(parent),anchor);
    const error = sub(add(parent.p,b),add(child.p,a));
    const distance = length(error);
    if (distance > 1e-9) {
        const n = scale(error,1/distance);
        const push = scale(error,1/(weight(child,a,n)+weight(parent,b,n)));
        project(child,a,push);
        project(parent,b,scale(push,-1));
    }
    // A ball joint has no preferred hinge axis. Constrain total relative swing
    // and twist around the pose at activation, even for mirrored characters.
    if (limit < Math.PI) {
        const excess = difference(child.q,parent.q,limit);
        const sum = child.invI + parent.invI;
        child.q = turn(child.q,scale(excess,-child.invI/sum));
        parent.q = turn(parent.q,scale(excess,parent.invI/sum));
    }
}

interface Solid { min: V; max: V; hull?: ConvexHull3D; sphere?: ContactSphere3D }

/** Build world geometry once per tick, shared by all ragdoll contact iterations. */
export function ragdollSolids3D(bodies: ReadonlyMap<string,Body3D>, statics: Body3D[]): Solid[] {
    const solids: Solid[] = [];
    for (const body of statics) {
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
function collide(b: Link, solid: Solid) {
    const q = delta(b), axes = b.axes.map(a => rotate(q,a));
    const extent = [0,1,2].map(k => Math.abs(axes[0][k])+Math.abs(axes[1][k])+Math.abs(axes[2][k])) as V;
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
    const push = hit.depth / weight(b,r,n);
    project(b,r,scale(n,push));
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

function integrate(links: Link[], joints: Joint[], walls: Solid[], settings: RagdollSettings, dt: number) {
    const decay = Math.exp(-settings.damping*dt);
    const old = links.map(b => ({ p:b.p,q:b.q }));
    let energy = 0;
    for (const b of links) {
        b.contact = undefined;
        b.v = scale(add(b.v,[0,-settings.gravity*dt,0]),decay);
        b.w = scale(b.w,decay);
        energy += dot(b.v,b.v)+dot(b.w,b.w)/b.invI;
        b.p = add(b.p,scale(b.v,dt));
        b.q = turn(b.q,scale(b.w,dt));
    }
    const limit = settings.limitDegrees*Math.PI/180;
    for (let pass=0;pass<8;pass++) {
        for (let i=0;i<joints.length;i++) connect(joints[pass%2 ? joints.length-1-i : i],limit);
        for (const b of links) for (const solid of walls) if (nearby(solid,b.p,[b.radius,b.radius,b.radius])) collide(b,solid);
    }
    let settled = 0;
    for (let i=0;i<links.length;i++) {
        const b = links[i];
        b.v = scale(sub(b.p,old[i].p),1/dt);
        b.w = scale(difference(b.q,old[i].q),1/dt);
        friction(b,dt);
        settled += dot(b.v,b.v)+dot(b.w,b.w)/b.invI;
    }
    // Never turn initial penetration or a residual pivot error into launch energy.
    const attenuation = settled > energy ? Math.sqrt(energy/settled) : 1;
    for (const b of links) {
        b.v = scale(b.v,attenuation);
        b.w = clamp(scale(b.w,attenuation),40);
    }
}

/** Consume one fixed tick. Returning a fresh body prevents partially applied poses
 * if a degenerate transform or an out-of-range value forces a safe fallback. */
export function solveRagdoll3D(bodies: ReadonlyMap<string,Body3D>, body: Body3D, walls: Solid[],
                               imported: readonly number[] | undefined, dt: number, diagnostics: string[]): Body3D {
    const state = body.ragdoll, collider = body.collider;
    if (!state?.links || collider?.kind !== "bones" || !collider.ragdoll) return body;
    const world = bodyWorldMatrix3D(bodies,body);
    const model = imported ? multiplyMat4(world,imported) : world;
    const inverse = ragdollInverse(model);
    const boxes = collider.bones.filter(b => !b.disabled);
    const links = state.links.map((s,i) => link(s,boxes[i],model));
    const byId = new Map(links.map(b => [b.source.joint,b]));
    const joints: Joint[] = [];
    let steps = 1;
    const min: V = [Infinity,Infinity,Infinity], max: V = [-Infinity,-Infinity,-Infinity];
    for (const child of links) {
        const s = child.source;
        if (s.parent !== null) {
            const parent = byId.get(s.parent)!;
            joints.push({ child,parent,anchor:sub(point(parent.basis,s.anchor),parent.p) });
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
            for (let i=0;i<3;i++) {
                const n = cross(child.axes[(i+1)%3],child.axes[(i+2)%3]);
                const extent = Math.abs(dot(n,child.axes[i]));
                if (!(extent > 0)) throw new Error("Collapsed ragdoll box.");
                const distance = (Math.abs(dot(n,child.v))+Math.abs(n[1])*collider.ragdoll.gravity*dt)*dt;
                steps = Math.max(steps,Math.ceil(distance/extent));
            }
        }
    }
    const nearbyWalls = walls.filter(w => w.max.every((x,k) => x >= min[k] && w.min[k] <= max[k]));
    // A bounded tick may advance less than requested. Never increase the
    // substep distance to catch up through a thin surface.
    if (steps > 8) diagnostics.push(body.nodeId + ": ragdoll movement limited to eight collision substeps.");
    if (!Number.isFinite(steps)) throw new Error("Invalid ragdoll substep count.");
    for (let i=0;i<Math.min(8,steps);i++) integrate(links,joints,nearbyWalls,collider.ragdoll,dt/steps);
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
    return { ...body, transform:{ ...body.transform, position:xyz(position) }, velocity, boneParts, ragdoll:{ ...state, links:solved } };
}
