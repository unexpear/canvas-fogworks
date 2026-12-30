/**
 * @module Ragdoll3D.test
 * @description Fixed-step body contacts, animation handoff, event activation and deterministic pose persistence.
 */
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { spatial3DError } from "../document/Spatial3D";
import { animatedTriangle } from "../examples/AnimatedTriangle";
import { DEFAULT_RAGDOLL, type BoneBox3D, type BoneCollider3D } from "../geometry/BoneCollision3D";
import { nodeMatrix } from "../import/Gltf";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { bodyWorldMatrix3D } from "./BodyContact3D";
import { applyRules3D, interact3D } from "./Gameplay3D";
import { ragdollMatchesRig, readRagdoll3D, simulatedJoints } from "./Ragdoll3D";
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
