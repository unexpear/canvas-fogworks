/** @module BodyContact3D @description Runtime collision projection from local solid parts and current parent transforms. */
import type {Body3D,World3DState} from "./World3D";
import type {ReadonlyDocument} from "../document/Document";
import {Transform3D,Vec3,IDENTITY_TRANSFORM_3D,SPATIAL_3D_VALUE_MAX} from "../document/Spatial3D";
import {boneSampler3D} from "../geometry/BoneCollision3D";
import {applyMotionFades,stepMotionFades} from "./AnimationPlayback";
import {generateBlockout} from "../geometry/Blockout3D";
import {solidTreeGeometry3D} from "../geometry/SolidTree3D";
import {nodeMatrix,multiplyMat4} from "../import/Gltf";
import {sampleGltfPose, type GltfPose} from "../import/GltfMotion";
import {transformedHull3D} from "./ConvexContact3D";
import {CollisionShape3D,contact3D} from "./Collision3D";
import {contactMeshes3D} from "./CompoundContact3D";
import { getUpPose, startGetUp, type GetUpPose } from "./RagdollBlend3D";
import { ragdollMatchesRig, ragdollPose3D, startRagdoll3D } from "./Ragdoll3D";

const identity=nodeMatrix({});
const unitBox=generateBlockout({kind:"box",width:2,height:2,depth:2}).parts[0];
const centeredBox={...unitBox,vertices:unitBox.vertices.map(v=>[v[0],v[1]-1,v[2]] as const)};
/** Project only the newly created or advanced bodies. The simulation samples
 * the full source rig at the same clock and blend as the corresponding frame. */
export function poseBoneBodies3D(doc: ReadonlyDocument, bodies: Map<string, Body3D>,
    clock: Pick<World3DState, "time" | "collisionMeshes" | "motionFades">, ids: Iterable<string> = bodies.keys(),
    diagnostics?: string[], elapsed = 0, requireRagdollPose = false) {
    let sample: ReturnType<typeof boneSampler3D> | undefined;
    let targets: Map<string, GltfPose> | undefined;
    for (const id of ids) {
        const body = bodies.get(id);
        if (body?.collider?.kind !== "bones") continue;
        // The solver updates simulated geometry directly. On save restoration
        // elapsed is zero and we still need to rebuild the previous frame.
        const simulated = elapsed > 0 && body.ragdoll?.links && body.boneParts;
        const settings = body.collider.ragdoll;
        const getUp = settings?.getUp;
        const ready = simulated && getUp && (body.ragdoll?.elapsed ?? 0) + 1e-10 >= getUp.after;
        if (simulated && !ready && !settings?.drive) continue;
        if (!sample) {
            sample = boneSampler3D(clock.time, SPATIAL_3D_VALUE_MAX);
            doc = applyMotionFades(doc, stepMotionFades(doc, clock.motionFades, clock.time), clock.time);
        }
        const spatial = doc.nodes.get(id)?.spatial3d;
        const mesh = spatial?.renderable && clock.collisionMeshes?.get(spatial.renderable.meshAssetId);
        const motion = mesh?.motion;
        let ragdoll = body.ragdoll;
        let projection: GetUpPose | undefined;
        const recovering = !!(ready || ragdoll?.recovery);
        if (recovering && ragdoll && settings && getUp) {
            const warn = (message: string) => {
                if (diagnostics && diagnostics.length < 32) diagnostics.push(id + ": " + message);
            };
            if (motion && ragdollMatchesRig(ragdoll,body.collider,motion)) {
                try {
                    const before = ragdoll.recovery ?? startGetUp(ragdoll,settings,bodyWorldMatrix3D(bodies,body),
                        motion,clock.time-elapsed,spatial?.animation,warn);
                    const recovery = { ...before, time:before.time + elapsed };
                    projection = getUpPose(recovery,getUp,motion,clock.time,spatial?.animation);
                    ragdoll = projection ? { waiting:false,remaining:0,recovery } : { waiting:true,remaining:settings.delay };
                } catch (error) {
                    if (requireRagdollPose) throw error;
                    warn("Invalid get-up pose. Returning to animation.");
                    ragdoll = { waiting:true,remaining:settings.delay };
                }
            } else {
                if (requireRagdollPose) throw new Error("Incompatible ragdoll recovery rig.");
                warn("Get-up needs a matching rig. Returning to animation.");
                ragdoll = { waiting:true,remaining:settings.delay };
            }
        } else if (simulated) {
            // Motors need the full unmodified animation, never the simulated pose
            // fed back through the renderer. Keep physical collision geometry.
            try {
                if (mesh?.motion && ragdollMatchesRig(body.ragdoll!,body.collider,mesh.motion)) {
                    (targets ??= new Map()).set(id,sampleGltfPose(mesh.motion,clock.time,spatial?.animation));
                    continue;
                }
            } catch {
                // A malformed replacement mesh cannot take down an already simulated actor.
            }
            if (diagnostics && diagnostics.length < 32) {
                diagnostics.push(id + ": unavailable ragdoll drive rig, using passive physics.");
            }
            continue;
        }
        if (settings && !ragdoll) ragdoll = { waiting: !!settings.onVelocity, remaining: settings.delay };
        const transforms = projection?.joints ?? (ragdoll && ragdollPose3D(ragdoll));
        const { parts, fallback, pose } = sample(body.collider, mesh?.motion, spatial?.animation, transforms);
        if (fallback && transforms && requireRagdollPose) throw new Error("Invalid ragdoll collision pose.");
        if (ragdoll && !ragdoll.links && !ragdoll.recovery && !ragdoll.waiting) {
            const remaining = Math.max(0,ragdoll.remaining - elapsed);
            ragdoll = { waiting:false, remaining:remaining < 1e-10 ? 0 : remaining };
            if (!ragdoll.remaining && !fallback && mesh?.motion && pose) {
                try {
                    ragdoll = startRagdoll3D(body.collider, mesh.motion, pose, worldDisplacement3D(bodies,body,body.velocity));
                } catch {
                    if (diagnostics && diagnostics.length < 32) diagnostics.push(id + ": invalid ragdoll activation pose.");
                }
            }
        }
        if (fallback && diagnostics && diagnostics.length < 32)
            diagnostics.push(id + ": unavailable bone pose, using saved rest boxes. Check the rig and refit.");
        const next = { ...body, boneParts:parts, ...(ragdoll && { ragdoll }) };
        if (projection) next.getUpPose = projection;
        else delete next.getUpPose;
        if (ready) next.velocity = { x:0,y:0,z:0 };
        if (recovering && elapsed > 0 && body.boneParts && !fallback) {
            // Keep the bottom of the recovering rig at its last support height.
            // The actor's origin followed the tumbling root, not its feet.
            const m = bodyWorldMatrix3D(bodies,body);
            const bottom = (boxes: NonNullable<Body3D["boneParts"]>) => {
                let y = Infinity;
                for (const box of boxes) for (const [x,h,z] of box.vertices) y = Math.min(y,m[1]*x+m[5]*h+m[9]*z);
                return y;
            };
            const d = localDisplacement3D(bodies,body,{ x:0,y:bottom(body.boneParts)-bottom(parts),z:0 });
            const p = body.transform.position;
            const position = { x:p.x+d.x,y:p.y+d.y,z:p.z+d.z };
            if (Object.values(position).every(n => Number.isFinite(n) && Math.abs(n)<=SPATIAL_3D_VALUE_MAX))
                next.transform = { ...body.transform,position };
        }
        bodies.set(id,next);
    }
    return targets;
}
function matrix(t:Transform3D):number[]{
    const {position:p,rotation:q,scale:s}=t;
    return nodeMatrix({translation:[p.x,p.y,p.z],rotation:[q.x,q.y,q.z,q.w],scale:[s.x,s.y,s.z]});
}
/** Copies authored collision into transient local parts; no derived buffers enter saved progress. */
export function bodyGeometry3D(doc:ReadonlyDocument,id:string):Pick<Body3D,"parentBodyId"|"solidParts">{
    const node=doc.nodes.get(id);let parent=node?.parent;const seen=new Set<string>([id]);
    while(parent){
        if(seen.has(parent))throw new Error("Cyclic 3D collision hierarchy.");seen.add(parent);
        const ancestor=doc.nodes.get(parent);if(!ancestor)throw new Error("Missing 3D collision ancestor.");
        if(ancestor.spatial3d)break;parent=ancestor.parent;
    }
    const spatial=node?.spatial3d;
    return {parentBodyId:parent??null,...(spatial?.blockoutCollision&&(spatial.blockout||spatial.solidTree)?
        {solidParts:spatial.solidTree?solidTreeGeometry3D(spatial.solidTree).parts:generateBlockout(spatial.blockout!).parts}:{})};
}
export function bodyWorldMatrix3D(bodies:ReadonlyMap<string,Body3D>,body:Body3D):number[]{
    let result=matrix(body.transform),parent=body.parentBodyId;const seen=new Set([body.nodeId]);
    while(parent){
        if(seen.has(parent))throw new Error("Cyclic runtime collision hierarchy.");seen.add(parent);
        const ancestor=bodies.get(parent);if(!ancestor)throw new Error("Missing runtime collision ancestor.");
        result=multiplyMat4(matrix(ancestor.transform),result);parent=ancestor.parentBodyId;
    }
    return result;
}
/** The live origin of an actor, including moving, rotated and scaled ancestors. */
export function bodyWorldPosition3D(bodies: ReadonlyMap<string, Body3D>, body: Body3D): Vec3 {
    if (!body.parentBodyId) return { ...body.transform.position };
    const m = bodyWorldMatrix3D(bodies, body);
    return { x: m[12], y: m[13], z: m[14] };
}
function parentMatrix(bodies:ReadonlyMap<string,Body3D>,body:Body3D):number[]{
    if(!body.parentBodyId)return identity;
    const parent=bodies.get(body.parentBodyId);if(!parent)throw new Error("Missing runtime collision ancestor.");
    return bodyWorldMatrix3D(bodies,parent);
}
/** Lower bound on length scaling, including shear produced by composed TRS ancestors. */
export function parentMinimumScale3D(bodies:ReadonlyMap<string,Body3D>,body:Body3D):number{
    let scale=1,parent=body.parentBodyId;const seen=new Set([body.nodeId]);
    while(parent){
        if(seen.has(parent))throw new Error("Cyclic runtime collision hierarchy.");seen.add(parent);
        const ancestor=bodies.get(parent);if(!ancestor)throw new Error("Missing runtime collision ancestor.");
        const s=ancestor.transform.scale;scale*=Math.min(Math.abs(s.x),Math.abs(s.y),Math.abs(s.z));parent=ancestor.parentBodyId;
    }
    return scale;
}
/** Converts a world displacement (not a point) back through the parent's linear transform. */
export function localDisplacement3D(bodies:ReadonlyMap<string,Body3D>,body:Body3D,v:Vec3):Vec3{
    const m=parentMatrix(bodies,body),a=m[0],b=m[4],c=m[8],d=m[1],e=m[5],f=m[9],g=m[2],h=m[6],i=m[10];
    const det=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
    if(!Number.isFinite(det)||det===0)throw new Error("Singular collision parent transform.");
    return {x:((e*i-f*h)*v.x+(c*h-b*i)*v.y+(b*f-c*e)*v.z)/det,
        y:((f*g-d*i)*v.x+(a*i-c*g)*v.y+(c*d-a*f)*v.z)/det,
        z:((d*h-e*g)*v.x+(b*g-a*h)*v.y+(a*e-b*d)*v.z)/det};
}
export function worldDisplacement3D(bodies:ReadonlyMap<string,Body3D>,body:Body3D,v:Vec3):Vec3{
    const m=parentMatrix(bodies,body);
    return {x:m[0]*v.x+m[4]*v.y+m[8]*v.z,y:m[1]*v.x+m[5]*v.y+m[9]*v.z,z:m[2]*v.x+m[6]*v.y+m[10]*v.z};
}
export function worldShape(bodies:ReadonlyMap<string,Body3D>,body:Body3D):CollisionShape3D{
    const world=bodyWorldMatrix3D(bodies,body);
    if(body.solidParts)return {...body,convexParts:body.solidParts.map(p=>transformedHull3D(p,world))};
    const c=body.collider?.center;
    // Keep the actor origin unchanged for children, camera motion and gameplay.
    const m=c?multiplyMat4(world,nodeMatrix({translation:[c.x,c.y,c.z]})):world;
    if(body.collider?.kind==="convex" || body.collider?.kind==="compound" || body.collider?.kind==="bones")
        return {...body,convexParts:contactMeshes3D(body).map(p=>transformedHull3D(p,m))};
    if(body.collider?.kind==="box"){
        const h=body.collider.halfExtents,scaled=multiplyMat4(m,nodeMatrix({scale:[h.x,h.y,h.z]}));
        return {...body,convexParts:[transformedHull3D(centeredBox,scaled)]};
    }
    // A sphere stays spherical. The product of ancestor maximum scales is a conservative
    // radius under parent shear, preserving the established nonuniform-sphere convention.
    let radius=body.collider?.kind==="sphere"?body.collider.radius:0,current:Body3D|undefined=body;
    while(current){const s=current.transform.scale;radius*=Math.max(Math.abs(s.x),Math.abs(s.y),Math.abs(s.z));current=current.parentBodyId?bodies.get(current.parentBodyId):undefined;}
    return {transform:{...IDENTITY_TRANSFORM_3D,position:{x:m[12],y:m[13],z:m[14]}},collider:body.collider?{kind:"sphere",radius}:null};
}
/** Nested primitives and solids use world transforms. A root primitive already
 * stores its world transform, so ordinary flat scenes keep the fast path. */
export function bodyContact3D(bodies:ReadonlyMap<string,Body3D>,a:Body3D,b:Body3D){
    if ((!a.collider && !a.solidParts?.length) || (!b.collider && !b.solidParts?.length)) return null;
    return a.parentBodyId || b.parentBodyId || a.solidParts || b.solidParts
        ? contact3D(worldShape(bodies,a), worldShape(bodies,b)) : contact3D(a,b);
}

/** Gameplay areas test overlap in world space without applying any physical correction. */
export function bodiesOverlap3D(bodies: ReadonlyMap<string, Body3D>, a: Body3D, b: Body3D): boolean {
    return !!bodyContact3D(bodies, a, b);
}
