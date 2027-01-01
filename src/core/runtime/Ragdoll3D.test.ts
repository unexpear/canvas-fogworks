/**
 * @module Ragdoll3D.test
 * @description Fixed-step body contacts, animation handoff, event activation and deterministic pose persistence.
 */
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { spatial3DError } from "../document/Spatial3D";
import { animatedTriangle } from "../examples/AnimatedTriangle";
import { DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_DRIVE, type BoneBox3D, type BoneCollider3D } from "../geometry/BoneCollision3D";
import { multiplyMat4, nodeMatrix } from "../import/Gltf";
import { sampleGltfPose } from "../import/GltfMotion";
import { blendRagdollJoints, renderedRagdollPose } from "./RagdollBlend3D";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { bodyWorldMatrix3D } from "./BodyContact3D";
import { convexContact3D, transformedHull3D } from "./ConvexContact3D";
import { applyRules3D, interact3D } from "./Gameplay3D";
import { ragdollInverse, ragdollMatchesRig, readRagdoll3D, simulatedJoints, type V3 } from "./Ragdoll3D";
import { advanceWorld3D, applyWorld3D, digestWorld3D, FIXED_STEP_3D, queryCollisions3D,
    restartRun3D, stepWorld3D, world3DFrom, type World3DState } from "./World3D";

function level(count = 2, id = "lever") {
    const doc = gameplayFixture(), asset = animatedTriangle(), motion = asset.motion;
    const actor = doc.nodes.get(id)!, spatial = actor.spatial3d!;
    actor.entity = { body:"dynamic" };
    spatial.transform.position = { x:0,y:2,z:0 };
    spatial.renderable = { meshAssetId:"rig" };
    doc.assets3d = [{ id:"rig",kind:"mesh",source:"rig.gltf" }];
    const bones: BoneBox3D[] = [];
    // Diagonal arm. One corner of the hand lands first, producing torque at the elbow.
    for (let i=1;i<=count;i++) {
        if (i>1) {
            motion.nodes.push({ translation:[.5,-.5,0] });
            motion.parents.push(i-1);
            motion.skins[0].joints.push(i);
            motion.skins[0].inverseBind.push(nodeMatrix({ translation:[-(i-1)*.5,(i-1)*.5,0] }));
        }
        bones.push({ joint:i,center:{x:.25,y:-.25,z:0},halfExtents:{x:.25,y:.25,z:.25},
            rest:nodeMatrix({translation:[(i-1)*.5,(1-i)*.5,0]}) });
    }
    const collider: BoneCollider3D = { kind:"bones", bones,ragdoll:{ ...DEFAULT_RAGDOLL,limitDegrees:65 } };
    spatial.collider = collider;
    const floor = doc.nodes.get("player")!;
    floor.entity = { body:"static" };
    floor.spatial3d!.collider = { kind:"box",halfExtents:{x:20,y:1,z:20} };
    floor.spatial3d!.transform.position.y = -1;
    const meshes = new Map([["rig",asset]]);
    const start = () => world3DFrom(doc,meshes);
    function run(steps: number,world = start()): World3DState {
        for (let i=0;i<steps;i++) world = stepWorld3D(doc,world);
        return world;
    }
    return { doc,actor,asset,spatial,collider,bones,floor,meshes,start,run };
}

function lowest(world: World3DState) {
    const actor = world.bodies.get("lever")!, m = bodyWorldMatrix3D(world.bodies,actor);
    return Math.min(...actor.boneParts!.flatMap(p => p.vertices.map(([x,y,z]) => m[1]*x+m[5]*y+m[9]*z+m[13])));
}

test("gravity, angular limits and floor impulses articulate a skinned arm without changing its source pose", () => {
    const { doc, start, run, meshes } = level();
    const before = serializeDocument(doc), fresh = start(), digest = digestWorld3D(fresh);
    const landed = run(150,fresh), actor = landed.bodies.get("lever")!;
    expect(landed.diagnostics).toEqual([]);
    expect(lowest(landed)).toBeCloseTo(0,3);
    expect(queryCollisions3D(landed,"lever")).toEqual([]);
    expect(Math.hypot(...actor.ragdoll!.links![0].velocity)).toBeLessThan(.01);
    const [arm,hand] = actor.ragdoll!.links!;
    const angle = Math.acos(Math.abs(arm.turn.reduce((s,n,i)=>s+n*hand.turn[i],0)))*360/Math.PI;
    expect(angle).toBeGreaterThan(30);
    expect(angle).toBeLessThan(65.1);
    for (let i=0;i<3;i++) {
        const pivot = arm.matrix[12+i]+.5*arm.matrix[i]-.5*arm.matrix[4+i];
        expect(hand.matrix[12+i]).toBeCloseTo(pivot,3);
    }
    const rendered = applyWorld3D(doc,landed);
    expect(simulatedJoints(rendered.nodes.get("lever")!.spatial3d)?.get(2)).toEqual(hand.matrix);
    expect(simulatedJoints(doc.nodes.get("lever")!.spatial3d)).toBeUndefined();
    expect(serializeDocument(doc)).toEqual(before);
    expect(digestWorld3D(fresh)).toEqual(digest);
    expect(digestWorld3D(restartRun3D(doc,meshes))).toEqual(digest);
});

test("fixed-step replay is independent of host frame rate, and a paused world cannot drift", () => {
    const { doc, start, run } = level();
    let batched = start();
    for (let i=0;i<12;i++) batched = advanceWorld3D(doc,batched,5*FIXED_STEP_3D);
    expect(digestWorld3D(batched)).toEqual(digestWorld3D(run(60)));
    const stopped = { ...batched, outcome:"won" as const };
    expect(advanceWorld3D(doc,stopped,1)).toBe(stopped);
});

test("a velocity rule arms the delay, inherits the moving pose and redirects an active body", () => {
    const { doc, actor, spatial, collider, run } = level();
    spatial.animation = { clip:0,loop:false };
    collider.ragdoll = { ...DEFAULT_RAGDOLL,onVelocity:true,delay:2*FIXED_STEP_3D,damping:0,gravity:0 };
    actor.entity = { rules:[{event:"interact",other:"any",target:"self",range:10,action:{kind:"velocity",x:3,y:1}}] };
    const waiting = run(12);
    expect(waiting.bodies.get("lever")!.ragdoll!.waiting).toBe(true);
    const commanded = interact3D(doc,waiting,"player");
    expect(commanded.bodies.get("lever")!.ragdoll!.waiting).toBe(false);
    const one = run(1,commanded);
    expect(one.bodies.get("lever")!.ragdoll!.links).toBeUndefined();
    const activated = run(1,one), active = activated.bodies.get("lever")!;
    expect(active.ragdoll!.links![0].matrix[12]).toBeCloseTo(2*activated.time);
    expect(active.ragdoll!.links![0].velocity[0]).toBeCloseTo(3);
    expect(active.ragdoll!.links![0].velocity[1]).toBeCloseTo(1);
    const coast = run(12,activated).bodies.get("lever")!;
    expect(coast.transform.position.x-active.transform.position.x).toBeCloseTo(.6);
    expect(coast.ragdoll!.links![0].matrix[12]).toBeCloseTo(active.ragdoll!.links![0].matrix[12]);
    const kicked = applyRules3D(doc,activated,[{self:"lever",other:null,event:"start",
        rules:[{event:"start",other:"any",target:"self",action:{kind:"velocity",x:-2,y:0}}]}]);
    expect(kicked.bodies.get("lever")!.ragdoll!.links![0].velocity[0]).toBeCloseTo(-2);
    expect(active.ragdoll!.links![0].velocity[0]).toBeCloseTo(3);
});

test("a late-spawned actor gets its own timer and an unavailable rig keeps its saved boxes", () => {
    const { doc,collider,run,floor } = level(1,"template");
    floor.entity = { player:true,body:"dynamic" };
    collider.ragdoll = { ...DEFAULT_RAGDOLL,delay:.1 };
    doc.nodes.get("lever")!.spatial3d!.transform.position.y = 0;
    const spawned = interact3D(doc,run(30),"player");
    const id = spawned.spawns![0].id;
    expect(run(5,spawned).bodies.get(id)!.ragdoll!.links).toBeUndefined();
    expect(run(6,spawned).bodies.get(id)!.ragdoll!.links).toHaveLength(1);
    const missing = run(8,interact3D(doc,world3DFrom(doc),"player"));
    expect(missing.diagnostics?.join()).toMatch(/rest boxes/);
    expect(missing.bodies.get(id)!.ragdoll!.links).toBeUndefined();
    expect(missing.bodies.get(id)!.boneParts).toHaveLength(1);
});

test("world-down gravity handles an imported rig nested under a rotated and mirrored parent", () => {
    const { doc,actor,asset,run,spatial } = level(1);
    const parent = doc.nodes.get("camera")!;
    actor.parent = parent.id; parent.children = [actor.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== actor.id);
    const t = parent.spatial3d!.transform;
    t.position = {x:0,y:4,z:0};
    t.rotation = {x:0,y:0,z:Math.SQRT1_2,w:Math.SQRT1_2};
    t.scale = {x:-1,y:2,z:1};
    asset.motion.importTransform = nodeMatrix({scale:[2,1,.5]});
    const result = run(150);
    expect(lowest(result)).toBeCloseTo(0,3);
    expect(result.bodies.get(actor.id)!.transform.position.y).toBeCloseTo(spatial.transform.position.y);
    expect(result.bodies.get(actor.id)!.transform.position.x).toBeCloseTo(3);
    expect(result.diagnostics).toEqual([]);
});

test("the nearest enabled ancestor connects across skipped joints, with strict settings and checkpoint checks", () => {
    const { doc,spatial,asset,collider,bones,start } = level(3);
    bones[1].disabled = true;
    const state = start().bodies.get("lever")!.ragdoll!;
    expect(state.links![1].parent).toBe(1);
    expect(ragdollMatchesRig(state,collider,asset.motion)).toBe(true);
    const saved = JSON.parse(JSON.stringify(state));
    expect(readRagdoll3D(saved,collider)).toEqual(state);
    expect(deserializeDocument(serializeDocument(doc)).nodes.get("lever")!.spatial3d!.collider).toEqual(collider);
    for (const patch of [{delay:-1},{gravity:Infinity},{damping:21},{limitDegrees:181},{onVelocity:1},{extra:true}]) {
        expect(spatial3DError({ ...spatial,collider:{ ...collider,ragdoll:{ ...DEFAULT_RAGDOLL,...patch } } })).toBeTruthy();
    }
    for (const patch of [{turn:[0,0,0,0]},{matrix:Array(16).fill(0)},{parent:3},{parent:8},{joint:3},{spin:[1,2]}]) {
        const bad = { ...saved,links:[{...saved.links[0],...patch},saved.links[1]] };
        expect(() => readRagdoll3D(bad,collider)).toThrow(/ragdoll/);
    }
    asset.motion.nodes[3].name = "Different rig";
    expect(ragdollMatchesRig(state,collider,asset.motion)).toBe(false);
});

test("a fast velocity command cannot shoot the rig through a thin floor", () => {
    const { doc, floor, start, run } = level(1);
    floor.spatial3d!.transform.position.y = -.01;
    floor.spatial3d!.collider = { kind:"box",halfExtents:{ x:2,y:.01,z:2 } };
    const moving = applyRules3D(doc,start(),[{ self:"lever",other:null,event:"start",
        rules:[{ event:"start",other:"any",target:"self",action:{kind:"velocity",x:0,y:-1000} }] }]);
    const first = run(1,moving);
    expect(first.diagnostics?.join()).toMatch(/limited to eight/);
    expect(lowest(first)).toBeCloseTo(0);
    expect(lowest(run(8,first))).toBeCloseTo(0);
});

test("sphere and blockout surfaces support the same simulated box, while a goal volume admits it", () => {
    const { floor, run, actor } = level(1);
    const spatial = floor.spatial3d!;
    spatial.collider = { kind:"sphere", radius:1 };
    spatial.transform.position.x = .25;
    expect(lowest(run(60))).toBeCloseTo(0);
    delete spatial.collider;
    spatial.blockout = {kind:"box",height:1,width:4,depth:4};
    spatial.blockoutCollision = true;
    expect(lowest(run(60))).toBeCloseTo(0);
    floor.entity = { goal:true };
    delete actor.entity;
    expect(run(60).outcome).toBe("won");
});

test("self collision separates overlapping siblings without adding launch energy, excluding connected pairs", () => {
    const { bones, asset, collider, run } = level(3);
    const settings = { ...DEFAULT_RAGDOLL, gravity:0, damping:0 };
    bones[0].center = { x:0,y:.25,z:0 };
    for (const i of [1,2]) {
        const side = i===1?-1:1;
        asset.motion.nodes[i+1].translation = [.35*side,0,0];
        asset.motion.parents[i+1] = 1;
        bones[i].center = { x:-.15*side,y:-.5,z:0 };
    }
    function overlap(ticks: number) {
        const body = run(ticks).bodies.get("lever")!;
        const [,left,right] = body.boneParts!;
        for (const link of body.ragdoll!.links!) {
            expect(Math.hypot(...link.velocity,...link.spin)).toBeLessThan(1e-6);
        }
        return convexContact3D(transformedHull3D(left,nodeMatrix({})),transformedHull3D(right,nodeMatrix({})))?.depth ?? 0;
    }
    collider.ragdoll = settings;
    expect(overlap(10)).toBeCloseTo(.1);
    collider.ragdoll = { ...settings,selfCollision:true };
    expect(overlap(10)).toBeLessThan(.001);
    const adjacent = level(3);
    adjacent.bones[1].disabled = true;
    adjacent.bones[2].center = {x:-.65,y:.75,z:0};
    adjacent.collider.ragdoll = settings;
    const free = digestWorld3D(adjacent.run(5));
    adjacent.collider.ragdoll = { ...settings,selfCollision:true };
    expect(digestWorld3D(adjacent.run(5))).toBe(free);
});

function collisionScene() {
    const scene = level(1);
    scene.collider.ragdoll = { ...DEFAULT_RAGDOLL,gravity:0,damping:0,dynamicContacts:true };
    const mover = scene.floor;
    mover.entity = { body:"dynamic" };
    mover.spatial3d!.collider = { kind:"box",halfExtents:{x:.25,y:.25,z:.25} };
    mover.spatial3d!.transform.position = { x:-.30,y:1.75,z:0 };
    const launch = (x:number, speed=6) => stepWorld3D(scene.doc,scene.start(),new Map([[mover.id,{x,y:0,z:0,speed}]]));
    return { ...scene,mover,launch };
}

test("a dynamic box transfers momentum to a ragdoll, follows the camera and delivers a single impact event", () => {
    const { actor, collider, launch, run } = collisionScene();
    actor.entity = { body:"dynamic",rules:[{event:"enter",target:"self",other:"any",action:{kind:"score",key:"impacts"}}] };
    const impact = launch(1);
    expect(impact.bodies.get("lever")!.velocity.x).toBeCloseTo(3);
    expect(impact.bodies.get("player")!.velocity.x).toBeCloseTo(3);
    expect(impact.bodies.get("camera")!.transform.position.x).toBeCloseTo(.075);
    expect(impact.tallies?.get("impacts")).toBe(1);
    expect(queryCollisions3D(impact,"lever")).toEqual([]);
    expect(run(10,impact).bodies.get("lever")!.transform.position.x).toBeCloseTo(.525);
    expect(run(10,impact).tallies?.get("impacts")).toBe(1);
    collider.ragdoll = { ...collider.ragdoll!,dynamicContacts:false };
    const pass = launch(1);
    expect(pass.bodies.get("lever")!.velocity.x).toBe(0);
    expect(pass.bodies.get("player")!.velocity.x).toBe(6);
});

test("ragdolls strike dynamic spheres, exchange restitution and keep trigger areas passable", () => {
    const { mover, doc, start, run } = collisionScene();
    mover.entity = { body:"dynamic",restitution3d:1 };
    mover.spatial3d!.collider = { kind:"sphere",radius:.25 };
    function impact() {
        return run(1,applyRules3D(doc,start(),[{ self:"lever",other:null,event:"start",
            rules:[{ event:"start",other:"any",target:"self",action:{kind:"velocity",x:-6,y:0} }] }]));
    }
    const bounce = impact();
    expect(bounce.bodies.get("lever")!.velocity.x).toBeCloseTo(0);
    expect(bounce.bodies.get("player")!.velocity.x).toBeCloseTo(-6);
    mover.spatial3d!.transform.position.y += .16;
    const spin = impact().bodies.get("lever")!.ragdoll!.links![0].spin;
    expect(Math.abs(spin[2])).toBeGreaterThan(1);
    mover.entity = { body:"dynamic",goal:true };
    const trigger = impact();
    expect(trigger.outcome).toBe("won");
    expect(trigger.bodies.get("player")!.velocity.x).toBe(0);
});

test("two participating rigs share one deterministic solve even when body iteration order is reversed", () => {
    const { doc, start, mover, spatial, collider, run } = collisionScene();
    const other = mover.spatial3d!;
    other.renderable = spatial.renderable;
    other.transform.position = {x:-.55,y:2,z:0};
    other.collider = { ...collider };
    function impact(reverse = false) {
        let world = applyRules3D(doc,start(),[{ self:"player",other:null,event:"start",
            rules:[{ event:"start",other:"any",target:"self",action:{kind:"velocity",x:6,y:0} }] }]);
        if (reverse) world = {...world,bodies:new Map([...world.bodies].reverse())};
        return run(5,world);
    }
    const result = impact();
    expect(digestWorld3D(impact(true))).toBe(digestWorld3D(result));
    expect(result.bodies.get("lever")!.velocity.x).toBeCloseTo(3);
    expect(result.bodies.get("player")!.velocity.x).toBeCloseTo(3);
    other.collider.ragdoll = { ...collider.ragdoll!,dynamicContacts:false };
    expect(impact().bodies.get("lever")!.velocity.x).toBeCloseTo(0);
});

test("bounded substeps catch a fast dynamic projectile without slowing a remote rig", () => {
    const { doc, launch, mover, spatial } = collisionScene();
    mover.spatial3d!.transform.position.x = -1;
    const remote = doc.nodes.get("template")!;
    delete remote.hidden;
    remote.spatial3d!.renderable = spatial.renderable;
    remote.spatial3d!.collider = { ...spatial.collider as BoneCollider3D, ragdoll:{ ...DEFAULT_RAGDOLL,dynamicContacts:true,gravity:18,damping:0 } };
    const hit = launch(1,1000);
    expect(hit.diagnostics?.join()).toMatch(/limited to eight/);
    expect(hit.bodies.get("lever")!.velocity.x).toBeCloseTo(500);
    expect(hit.bodies.get("player")!.transform.position.x).toBeLessThan(hit.bodies.get("lever")!.transform.position.x);
    expect(hit.bodies.get("template")!.velocity.y).toBeCloseTo(-.3);
});


test("a crate pinned against a wall stays out of the wall under a sustained push", () => {
    const { doc, launch, run } = collisionScene();
    const wall = doc.nodes.get("template")!;
    delete wall.hidden;
    wall.entity = {body:"static"};
    wall.spatial3d!.transform.position = {x:.6,y:2,z:0};
    wall.spatial3d!.collider = {kind:"box",halfExtents:{x:.1,y:3,z:1}};
    let state = launch(1);
    for (let tick=0;tick<12;tick++) {
        expect(state.bodies.get("lever")!.transform.position.x).toBeCloseTo(0,5);
        expect(state.bodies.get("player")!.transform.position.x).toBeLessThan(-.249);
        state = stepWorld3D(doc,state,new Map([["player",{x:1,y:0,z:0,speed:6}]]));
    }
    const settled = run(30,state);
    expect(Math.abs(settled.bodies.get("player")!.velocity.x)).toBeLessThan(.01);
    expect(Math.abs(settled.bodies.get("lever")!.velocity.x)).toBeLessThan(.01);
    expect(settled.diagnostics).toEqual([]);
});

test("momentum transfer to a dynamic body respects its rotated and mirrored parent", () => {
    const { doc,mover,start,run } = collisionScene();
    const parent = doc.nodes.get("camera")!, t = parent.spatial3d!.transform;
    mover.parent = parent.id;
    parent.children = [mover.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== mover.id);
    t.position = {x:-.30,y:1.75,z:0};
    t.scale = {x:-2,y:2,z:2};
    t.rotation = {x:0,y:0,z:Math.SQRT1_2,w:Math.SQRT1_2};
    mover.spatial3d!.transform.position = {x:0,y:0,z:0};
    mover.spatial3d!.collider = {kind:"sphere",radius:.125};
    const world = run(1,applyRules3D(doc,start(),[{ self:"lever",other:null,event:"start",
        rules:[{ event:"start",other:"any",target:"self",action:{kind:"velocity",x:-6,y:0} }] }]));
    const projected = world.bodies.get("player")!;
    expect(projected.velocity.x).toBeCloseTo(0);
    expect(projected.velocity.y).toBeCloseTo(1.5);
    expect(world.bodies.get("lever")!.velocity.x).toBeCloseTo(-3);
    expect(bodyWorldMatrix3D(world.bodies,projected)[12]).toBeCloseTo(-.325);
});

/** Coaxial links isolate angular constraints from leverage and gravity. */
function elbow() {
    const scene = level(), { bones, collider, asset } = scene;
    for (const b of bones) b.center = {x:0,y:0,z:0};
    asset.motion.nodes[2].translation = [0,0,0];
    collider.ragdoll = { ...DEFAULT_RAGDOLL,gravity:0,damping:0,limitDegrees:0 };
    const hand = bones[1];
    hand.jointLimit = {axis:"z",swingDegrees:0,twistMinDegrees:-12,twistMaxDegrees:35};
    const links = (world: World3DState) => world.bodies.get("lever")!.ragdoll!.links!;
    function angle(world: World3DState,axis = 2) {
        const [parent,child] = links(world);
        const relative = multiplyMat4(ragdollInverse(parent.matrix),child.matrix);
        const i = (axis+1)%3, j = (axis+2)%3;
        return Math.atan2(relative[4*i+j],relative[4*i+i])*180/Math.PI;
    }
    function spin(vector: V3,steps = 12) {
        const start = scene.start();
        links(start)[1].spin = vector;
        return scene.run(steps,start);
    }
    return { ...scene,hand,links,angle,spin };
}

test("a child hinge replaces the global lock, with independent signed stops, swing and a full lock", () => {
    const { hand,spin,angle } = elbow();
    expect(angle(spin([0,0,6]))).toBeCloseTo(35);
    expect(angle(spin([0,0,-6]))).toBeCloseTo(-12);
    expect(angle(spin([6,0,0]),0)).toBeCloseTo(0);
    hand.jointLimit!.swingDegrees = 20;
    expect(angle(spin([0,6,0]),1)).toBeCloseTo(20);
    hand.jointLimit = {axis:"x",swingDegrees:0,twistMinDegrees:0,twistMaxDegrees:0};
    const locked = spin([6,-3,1]);
    for (const axis of [0,1,2]) expect(angle(locked,axis)).toBeCloseTo(0);
});

test("twist stops follow the rotated child activation frame and survive a mirrored import", () => {
    const { hand,spin,asset,angle } = elbow();
    hand.jointLimit!.axis = "x";
    // The child's local X points up. Reflection reverses positive twist about Y.
    asset.motion.nodes[2].rotation = [0,0,Math.SQRT1_2,Math.SQRT1_2];
    asset.motion.importTransform = nodeMatrix({scale:[-1,1,1]});
    const initial = nodeMatrix({rotation:asset.motion.nodes[2].rotation});
    const world = spin([0,-6,0]);
    const [arm,palm] = world.bodies.get("lever")!.ragdoll!.links!;
    const local = multiplyMat4(ragdollInverse(multiplyMat4(arm.matrix,initial)),palm.matrix);
    expect(Math.atan2(local[6],local[5])*180/Math.PI).toBeCloseTo(35);
    expect(angle(world)).toBeCloseTo(90);
});

function animatedElbow() {
    const scene = elbow(), { collider, asset, spatial } = scene;
    collider.ragdoll!.drive = { ...DEFAULT_RAGDOLL_DRIVE };
    spatial.animation = {clip:0,loop:false};
    for (const [i,clip] of asset.motion.clips.entries()) {
        // Original root translation remains in the clip. Motors must ignore it.
        clip.channels.push({node:2,path:"rotation",interpolation:"LINEAR",width:4,
            times:Float64Array.of(0,1),values:Float64Array.of(0,0,0,1,0,0,i ? -Math.SQRT1_2 : Math.SQRT1_2,Math.SQRT1_2)});
    }
    return scene;
}

test("active drive changes relative spin with equal opposite impulses, acceleration cap and link weight", () => {
    const { hand,collider,run,links } = animatedElbow();
    collider.ragdoll!.drive!.maxAcceleration = 1;
    for (const weight of [1,.25,0]) {
        hand.driveWeight = weight;
        const [parent,child] = links(run(1));
        expect(parent.spin[2]).toBeCloseTo(-child.spin[2],10);
        expect(child.spin[2]-parent.spin[2]).toBeCloseTo(FIXED_STEP_3D*weight,10);
    }
});

test("active motors follow clips and fades up to the stops, ignore root translation and replay after a pose restore", () => {
    const { spatial,collider,angle,run } = animatedElbow();
    spatial.animation!.fade = .5;
    const positive = run(120);
    expect(angle(positive)).toBeCloseTo(35);
    expect(positive.bodies.get("lever")!.transform.position).toEqual(spatial.transform.position);
    spatial.animation!.clip = 1;
    const blending = run(5,positive);
    expect(angle(blending)).toBeCloseTo(35);
    const middle = run(20,blending);
    expect(angle(middle)).toBeLessThan(35);
    const bodies = new Map(middle.bodies);
    const arm = bodies.get("lever")!;
    const restored = readRagdoll3D(JSON.parse(JSON.stringify(arm.ragdoll)),collider);
    bodies.set("lever",{...arm,ragdoll:restored});
    const negative = run(120,middle);
    expect(angle(negative)).toBeCloseTo(-12);
    expect(digestWorld3D(run(120,{...middle,bodies}))).toBe(digestWorld3D(negative));
});

test("activation delay offsets motor stops and a manual clip blend drives a mirrored actor", () => {
    const { collider,spatial,run,angle } = animatedElbow();
    spatial.animation = {clip:0,secondaryClip:1,blend:.25,loop:false};
    spatial.transform.scale.x = -1;
    // 45 degrees/second blended clip. At handoff the target is already at 9°.
    collider.ragdoll!.delay = .2;
    expect(angle(run(12))).toBeCloseTo(9);
    expect(angle(run(150))).toBeCloseTo(44);
});

test("unavailable or collapsed drive targets degrade to passive physics and report the affected actor", () => {
    const { collider,asset,run,start } = animatedElbow();
    collider.ragdoll!.gravity = 9;
    asset.motion.clips[0].channels.push({node:2,path:"scale",interpolation:"LINEAR",width:3,
        times:Float64Array.of(0,FIXED_STEP_3D),values:Float64Array.of(1,1,1,0,0,0)});
    const fresh = start();
    const invalid = run(1,fresh);
    expect(invalid.diagnostics?.join()).toMatch(/lever: skipped invalid ragdoll drive/);
    expect(invalid.bodies.get("lever")!.velocity.y).toBeCloseTo(-9*FIXED_STEP_3D);
    const missing = run(1,{ ...fresh,collisionMeshes:undefined });
    expect(missing.diagnostics?.join()).toMatch(/lever: unavailable ragdoll drive/);
    expect(digestWorld3D(missing)).toEqual(digestWorld3D(invalid));
    asset.motion.parents[2] = 2;
    expect(run(1,fresh).diagnostics?.join()).toMatch(/unavailable ragdoll drive/);
});

test("an active arm still collides and responds to the floor while tracking its rest pose", () => {
    const { collider,run } = level();
    collider.ragdoll!.drive = { stiffness:400, damping:20, maxAcceleration:500 };
    const landed = run(180);
    expect(landed.diagnostics).toEqual([]);
    expect(lowest(landed)).toBeCloseTo(0,2);
    const [arm,hand] = landed.bodies.get("lever")!.ragdoll!.links!;
    const angle = Math.acos(Math.min(1,Math.abs(arm.turn.reduce((s,n,i)=>s+n*hand.turn[i],0))))*360/Math.PI;
    expect(angle).toBeLessThan(15);
});

test.each([4,128])("a %i-link driven chain respects alternating hinges and locks through floor impacts", count => {
    const { collider,bones,run,spatial,asset,floor } = level(count);
    floor.spatial3d!.collider = { kind:"box",halfExtents:{x:100,y:1,z:20} };
    collider.ragdoll!.drive = { stiffness:400,damping:20,maxAcceleration:500 };
    spatial.transform.position.y = .5*count + (count===4 ? .5 : .01);
    spatial.animation = { clip:0,loop:false };
    for (const bone of bones.slice(1)) {
        bone.jointLimit = { axis:"z",swingDegrees:0,twistMinDegrees:bone.joint%2 ? -5:0,twistMaxDegrees:bone.joint%2 ? 15:0 };
        asset.motion.clips[0].channels.push({node:bone.joint,path:"rotation",interpolation:"LINEAR",width:4,
            times:Float64Array.of(0,1),values:Float64Array.of(0,0,0,1,0,0,Math.SQRT1_2,Math.SQRT1_2)});
    }
    // Children can precede their parent in the serialized collider array.
    collider.bones = [...bones].reverse();
    let world = run(0), worstAngle = 0, worstGap = 0, lowestPoint = Infinity;
    for (let i=0; i<(count===4 ? 90 : 6); i++) {
        world = run(1,world);
        expect(world.diagnostics).toEqual([]);
        lowestPoint = Math.min(lowestPoint,lowest(world));
        const links = world.bodies.get("lever")!.ragdoll!.links!;
        for (const [index,link] of links.entries()) {
            if (link.parent===null) continue;
            const relative = multiplyMat4(ragdollInverse(links[index+1].matrix),link.matrix);
            const twist = Math.atan2(relative[1],relative[0])*180/Math.PI;
            const swing = Math.acos(Math.min(1,Math.max(-1,relative[10])))*180/Math.PI;
            const limits = bones[link.joint-1].jointLimit!;
            worstAngle = Math.max(worstAngle,swing,twist-limits.twistMaxDegrees,limits.twistMinDegrees-twist);
            worstGap = Math.max(worstGap,Math.hypot(...link.anchor.map((v,k)=>v-relative[12+k])));
        }
    }
    expect(lowestPoint).toBeCloseTo(0,5);
    expect(worstAngle).toBeLessThan(.001);
    expect(worstGap).toBeLessThan(.03);
});

test("physics weight ramps visually while the solver and hit boxes keep the unblended pose", () => {
    const { doc,spatial,asset,collider,run } = level(1);
    spatial.animation = { clip:0,loop:false };
    collider.ragdoll = { ...DEFAULT_RAGDOLL,gravity:0,blendIn:1,blendWeight:.8 };
    const at = (steps: number) => {
        const world = run(steps), body = world.bodies.get("lever")!;
        const s = applyWorld3D(doc,world).nodes.get("lever")!.spatial3d!;
        const physical = simulatedJoints(s)!;
        expect(physical.get(1)![12]).toBeCloseTo(0);
        expect(body.boneParts![0].vertices[0][0]).toBeCloseTo(0);
        return renderedRagdollPose(s,asset.motion,world.time,s.animation,physical).world(1)[12];
    };
    expect(at(30)).toBeCloseTo(.6);
    expect(at(60)).toBeCloseTo(.4);
    collider.ragdoll.blendWeight = 0;
    expect(at(60)).toBeCloseTo(2);
});

test("a mirrored half turn preserves limb lengths and anchors when children precede parents", () => {
    const { asset, start } = level(2);
    asset.motion.nodes[1].scale = [-1,2,1];
    const [root,child] = start().bodies.get("lever")!.ragdoll!.links!;
    const turned = nodeMatrix({rotation:[0,0,1,0],scale:[-1,2,1]});
    const hand = multiplyMat4(turned,nodeMatrix({translation:[.5,-.5,0]}));
    const pose = blendRagdollJoints([{ ...child,matrix:hand },{ ...root,matrix:turned }],sampleGltfPose(asset.motion,0),.5);
    const r = pose.get(1)!, h = pose.get(2)!;
    expect(Math.hypot(r[0],r[1])).toBeCloseTo(1);
    expect(r[0]*r[5]-r[1]*r[4]).toBeCloseTo(-2);
    expect(h[12]).toBeCloseTo(.5*r[0]-.5*r[4]);
    expect(h[13]).toBeCloseTo(.5*r[1]-.5*r[5]);
    expect(Math.hypot(h[12],h[13])).toBeCloseTo(Math.hypot(.5,1));
});

test("a direct get-up holds the support height and rearms only after another velocity action", () => {
    const { doc,collider,run } = level(2);
    collider.ragdoll!.getUp = { after:2.5,blend:.5 };
    const down = run(150), before = lowest(down);
    expect(before).toBeCloseTo(0,3);
    const up = run(15,down), actor = up.bodies.get("lever")!;
    expect(actor.ragdoll!.links).toBeUndefined();
    expect(actor.ragdoll!.recovery!.time).toBeCloseTo(.25);
    expect(actor.velocity).toEqual({ x:0,y:0,z:0 });
    expect(lowest(up)).toBeCloseTo(before,6);
    const standing = run(15,up);
    expect(lowest(standing)).toBeCloseTo(before,6);
    expect(standing.bodies.get("lever")!.ragdoll).toEqual({waiting:true,remaining:0});
    expect(simulatedJoints(applyWorld3D(doc,standing).nodes.get("lever")!.spatial3d)).toBeUndefined();
    expect(run(30,standing).bodies.get("lever")!.ragdoll!.waiting).toBe(true);
    const hit = applyRules3D(doc,standing,[{self:"lever",other:null,event:"start",
        rules:[{event:"start",other:"any",target:"self",action:{kind:"velocity",x:1,y:1}}]}]);
    expect(run(1,hit).bodies.get("lever")!.ragdoll!.links).toHaveLength(2);
});

test("face-down selection respects import axes, plays once on local time, and fades into the live clip", () => {
    const { collider,asset,run,spatial } = level(1);
    spatial.animation = {clip:0,loop:false,speed:2};
    asset.motion.importTransform = nodeMatrix({rotation:[Math.SQRT1_2,0,0,Math.SQRT1_2]});
    collider.ragdoll = { ...DEFAULT_RAGDOLL,gravity:0, getUp:{ after:.5,blend:.2,clip:0,faceDownClip:1 } };
    const at = (steps: number) => run(steps).bodies.get("lever")!;
    const entry = at(36);
    expect(entry.ragdoll!.recovery!.clip).toBe(1);
    // No influence from the live clip on the way to the first get-up frame.
    expect(entry.getUpPose!.joints.get(1)![12]).toBeCloseTo(0);
    const mid = at(72), matrix = mid.getUpPose!.joints.get(1)!;
    expect(matrix[12]).toBeCloseTo(0);
    expect(matrix[13]).toBeCloseTo(1);
    expect(mid.boneParts![0].vertices[0][2]).toBeCloseTo(.5);
    const exit = at(108).getUpPose!.joints.get(1)!;
    expect(exit[12]).toBeCloseTo(1);
    expect(exit[13]).toBeCloseTo(1);
    expect(at(114).ragdoll!.waiting).toBe(true);
    expect(at(114).getUpPose).toBeUndefined();
    delete asset.motion.importTransform;
    expect(at(36).ragdoll!.recovery!.clip).toBe(0);
});

test("a missing clip falls back safely and recovery saves reject impossible clocks and mismatched settings", () => {
    const { collider,asset,run } = level(1);
    collider.ragdoll = { ...DEFAULT_RAGDOLL,gravity:0,getUp:{ after:0,blend:.25,clip:9 } };
    const world = run(1);
    expect(world.diagnostics!.join(" ")).toMatch(/Missing get-up clip/);
    const state = world.bodies.get("lever")!.ragdoll!, recovery = state.recovery!;
    expect(recovery.clip).toBeUndefined();
    expect(readRagdoll3D(state,collider)).toEqual(state);
    expect(ragdollMatchesRig(state,collider,asset.motion)).toBe(true);
    for (const patch of [{time:-1},{time:Infinity},{clip:4},{clip:-1},{clip:256},{from:[]},{bad:true}]) {
        expect(() => readRagdoll3D({ ...state,recovery:{ ...recovery,...patch } },collider)).toThrow(/ragdoll/);
    }
    expect(() => readRagdoll3D({ ...state,links:recovery.from },collider)).toThrow(/ragdoll/);
    expect(() => readRagdoll3D({ ...state,elapsed:0 },collider)).toThrow(/ragdoll/);
    for (const patch of [{time:1},{clip:9}]) {
        expect(ragdollMatchesRig({ ...state,recovery:{ ...recovery,...patch } },collider,asset.motion)).toBe(false);
    }
    expect(run(15).bodies.get("lever")!.ragdoll!.waiting).toBe(true);
    collider.ragdoll.getUp = {after:0,blend:0};
    expect(run(1).bodies.get("lever")!.ragdoll!.waiting).toBe(true);
});
