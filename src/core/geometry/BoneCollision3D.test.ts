/**
 * @module BoneCollision3D.test
 * @description Bone-local fitting, sampled collision, authored limits, spawning and save projection.
 */
import { mergePrefabNode } from "../document/PrefabInstances";
import { SetSpatial3DAction } from "../actions/SetSpatial3DAction";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { animationImportError, SPATIAL_3D_VALUE_MAX, spatial3DError } from "../document/Spatial3D";
import { animatedTriangle } from "../examples/AnimatedTriangle";
import { nodeMatrix } from "../import/Gltf";
import { interact3D } from "../runtime/Gameplay3D";
import { queryCollisions3D, stepWorld3D, world3DFrom } from "../runtime/World3D";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { BoneCollider3D, boneSampler3D, DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_DRIVE, nearestEnabledJoint } from "./BoneCollision3D";
import { convexInnerRadius, convexMeshError } from "./ConvexCollider3D";
import { fitMeshCollider3D } from "./MeshCollision3D";
import { buildFrame3D } from "../../renderer/Scene3D";
import { copySpatial3D, meshColliderPath3D } from "../../renderer/Gizmo3D";
import { captureProgress3D, restoreProgress3D } from "../../runtime/PlayerProgress";

function fit(asset = animatedTriangle(), padding = 0) {
    const collider = fitMeshCollider3D(asset.instances, "bones", padding, undefined, undefined, asset.motion);
    if (collider.kind !== "bones") throw new Error("Missing bone boxes.");
    return collider;
}
function rig() {
    const asset = animatedTriangle(), { motion, instances } = asset;
    motion.nodes[1].name = "Shoulder";
    motion.nodes.push({ name: "Hand", translation: [1,0,0] });
    motion.parents.push(1);
    motion.skins[0].joints.push(2);
    motion.skins[0].inverseBind.push(nodeMatrix({ translation: [-1,0,0] }));
    const skin = motion.influences.get(instances[0])!;
    skin.joints[5] = 1;
    skin.weights[4] = .25; skin.weights[5] = .75;
    // The skinned mesh's own translation cancels against the inverse mesh matrix.
    motion.nodes[0].translation = [300,100,0];
    instances[0].matrix = nodeMatrix(motion.nodes[0]);
    return asset;
}
function level(template = false) {
    const doc = gameplayFixture(), asset = animatedTriangle();
    const spatial = doc.nodes.get(template ? "template" : "lever")!.spatial3d!;
    doc.assets3d = [{ id: "rig", kind: "mesh", source: "actor.gltf" }];
    spatial.renderable = { meshAssetId: "rig" };
    spatial.collider = fit(asset);
    spatial.animation = { clip: 0, loop: false };
    spatial.transform.position.x = 0;
    return { doc, asset, meshes: new Map([["rig", asset]]), spatial };
}

test("dominant joint assignment, inverse binds and full hierarchy keep separate local boxes", () => {
    const asset = rig(), collider = fit(asset, .02);
    expect(collider.bones.map(b => [b.joint,b.name])).toEqual([[1,"Shoulder"],[2,"Hand"]]);
    expect(collider.bones[1].center).toEqual({ x:0, y:0, z:0 });
    expect(collider.bones[0].halfExtents).toEqual({ x:.03, y:.52, z:.03 });
    const pose = boneSampler3D(.5, SPATIAL_3D_VALUE_MAX);
    const { parts, fallback } = pose(collider, asset.motion, { clip:0 });
    expect(fallback).toBe(false);
    expect(parts[0].vertices[0][0]).toBeCloseTo(.97);
    expect(parts[1].vertices[0][0]).toBeCloseTo(1.97);
    const preview = pose(collider, asset.motion, { clip:0, secondaryClip:1, blend:.5 });
    expect(preview.parts[1].vertices[0][0]).toBeCloseTo(1.47);
    expect(preview.parts[1].vertices[0][1]).toBeCloseTo(.47);
    const one = { ...collider, bones: collider.bones.map((b,i) => ({ ...b, disabled: i === 0 })) };
    expect(pose(one, asset.motion, {clip:0}).parts).toEqual(parts.slice(1));
    for (const p of parts) expect(convexMeshError(p, SPATIAL_3D_VALUE_MAX)).toBeNull();
});

test("import orientation, reflection and nonuniform scaling affect the pose exactly once", () => {
    const asset = rig();
    asset.motion.importTransform = [0,0,-2,0, 0,3,0,0, -4,0,0,0, 0,1,0,1];
    const collider = fit(asset);
    const sample = boneSampler3D(.5, SPATIAL_3D_VALUE_MAX);
    const { parts } = sample(collider, asset.motion, { clip:0 });
    expect(parts[1].vertices[0][2]).toBeCloseTo(-3.99);
    expect(parts[1].vertices[0][0]).toBeCloseTo(.01);
    expect(convexInnerRadius(parts[1])).toBeCloseTo(.01);
    expect(convexMeshError(parts[1],SPATIAL_3D_VALUE_MAX)).toBeNull();
    const rest = sample(collider);
    expect(rest.fallback).toBe(true);
    expect(rest.parts[1].vertices[0][2]).toBeCloseTo(-1.99);
    asset.motion.nodes[2].name = "New rig";
    expect(sample(collider, asset.motion, {clip: 0}).parts[1]).toEqual(rest.parts[1]);
});

test("pose changes reach triggers during the fixed simulation step without rendering", () => {
    const { doc, meshes } = level();
    const lever = doc.nodes.get("lever")!;
    lever.entity = { goal:true };
    const player = doc.nodes.get("player")!.spatial3d!;
    player.transform.position.x = 2;
    let world = world3DFrom(doc, meshes);
    expect(queryCollisions3D(world, "player")).toEqual([]);
    for (let index = 0; index < 15; index++) world = stepWorld3D(doc,world);
    expect(world.outcome).toBe("running");
    const hit = stepWorld3D(doc, world);
    expect(hit.outcome).toBe("won");
    expect(queryCollisions3D(hit,"player")).toEqual(["lever"]);
    expect(queryCollisions3D(world,"player")).toEqual([]);
    expect(world3DFrom(doc).diagnostics?.[0]).toMatch(/rest boxes/);
});

test("simulation follows playback speed and the same crossfade as the displayed skeleton", () => {
    const { doc, meshes, spatial } = level();
    spatial.animation = { clip:0, speed:.5, fade:.5 };
    let world = world3DFrom(doc, meshes);
    spatial.animation = { ...spatial.animation, clip:1 };
    for (let i = 0; i < 16; i++) world = stepWorld3D(doc, world);
    const p = world.bodies.get("lever")!.boneParts![0].vertices[0];
    // A quarter second into the half-second fade between the right and up clips.
    expect(p[0]).toBeCloseTo(world.time / 2);
    expect(p[1]).toBeCloseTo(world.time / 2);
    for (let i = 0; i < 16; i++) world = stepWorld3D(doc, world);
    const end = world.bodies.get("lever")!.boneParts![0].vertices[0];
    expect(end[0]).toBeCloseTo(0);
    expect(end[1]).toBeCloseTo(world.time);
});

test("a collapsed joint falls back independently, and a disabled joint makes no contacts", () => {
    const asset = rig(), collider = fit(asset);
    asset.motion.nodes[2].scale = [0,1,1];
    const sample = boneSampler3D(.5, SPATIAL_3D_VALUE_MAX);
    const partial = sample(collider, asset.motion, { clip:0 });
    expect(partial.fallback).toBe(true);
    expect(partial.parts[0].vertices[0][0]).toBeCloseTo(.99);
    expect(partial.parts[1]).toEqual(sample(collider).parts[1]);
    collider.bones[1].disabled = true;
    expect(sample(collider, asset.motion, { clip:0 })).toEqual({ parts: [partial.parts[0]], fallback: false });
});

test("wireframe, single-joint contacts and nested parent reflection agree across time", () => {
    const { doc, meshes } = level();
    const frame = buildFrame3D(doc, meshes, 480, 480);
    const outline = (seconds: number) => meshColliderPath3D(doc, frame, "lever", 480, 480, meshes, seconds);
    expect(outline(0).match(/M/g)).toHaveLength(12);
    expect(outline(.5)).not.toBe(outline(0));
    const parent = doc.nodes.get("camera")!, child = doc.nodes.get("lever")!;
    child.parent = parent.id; parent.children = [child.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== child.id);
    parent.spatial3d!.transform.scale.x = -2;
    doc.nodes.get("player")!.spatial3d!.transform.position = { x:-4, y:.5, z:5 };
    let world = world3DFrom(doc, meshes);
    expect(queryCollisions3D(world,"player")).toEqual([]);
    for (let i = 0; i < 30; i++) world = stepWorld3D(doc,world);
    expect(queryCollisions3D(world,"player")).toEqual(["lever"]);
});

test("spawned and resumed actors derive pose data from the same template and simulation clock", () => {
    const { doc, meshes } = level(true);
    let world = world3DFrom(doc, meshes);
    for (let i = 0; i < 24; i++) world = stepWorld3D(doc,world);
    world = interact3D(doc,world,"player");
    const id = world.spawns![0].id;
    expect(world.bodies.get(id)!.boneParts![0].vertices[0][0]).toBeCloseTo(.8);
    const progress = captureProgress3D(world,"0".repeat(64),"entry","player");
    expect(JSON.stringify(progress)).not.toMatch(/boneParts|halfExtents|inverseBind/);
    const restored = restoreProgress3D(doc, world3DFrom(doc,meshes), progress);
    expect(restored.bodies.get(id)!.boneParts![0].vertices[0][0]).toBeCloseTo(restored.time * 2);
    const moved = stepWorld3D(doc,restored);
    expect(moved.bodies.get(id)!.boneParts![0].vertices[0][0]).toBeCloseTo(moved.time * 2);
});

test("invalid bone bindings cannot enter saved documents or be fitted on static geometry", () => {
    expect(() => fit(animatedTriangle(false))).toThrow(/skinned/);
    const { doc, spatial } = level();
    const [b] = (spatial.collider as BoneCollider3D).bones;
    expect(deserializeDocument(serializeDocument(doc)).nodes.get("lever")!.spatial3d!.collider).toEqual(spatial.collider);
    for (const bones of [[],[b,b],[{...b,joint:-1}],[{...b,rest:Array(16).fill(0)}],[{...b,disabled:true}],
        [{...b,halfExtents:{x:0,y:1,z:1}}],[{...b,disabled:1}],[{...b,nested:{}}],Array.from({length:129},(_,joint)=>({...b,joint}))]) {
        const bad = { ...spatial, collider: { kind:"bones", bones } };
        expect(spatial3DError(bad)).toMatch(/bone/i);
        const saved = JSON.parse(serializeDocument(doc));
        saved.document.nodes.lever.spatial3d = bad;
        expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/bone/i);
    }
});

test("ragdoll contacts opt in separately and reject non-boolean settings on load", () => {
    const { doc, spatial } = level();
    const collider = spatial.collider as BoneCollider3D;
    collider.ragdoll = { ...DEFAULT_RAGDOLL };
    const legacy = JSON.parse(serializeDocument(doc));
    legacy.version = "98";
    expect(deserializeDocument(JSON.stringify(legacy)).nodes.get("lever")!.spatial3d!.collider).toEqual(collider);
    for (const settings of [{ selfCollision:true }, { dynamicContacts:true }, { selfCollision:false, dynamicContacts:false }]) {
        collider.ragdoll = { ...DEFAULT_RAGDOLL, ...settings };
        const saved = deserializeDocument(serializeDocument(doc));
        expect(saved.nodes.get("lever")!.spatial3d!.collider).toEqual(collider);
    }
    for (const field of ["selfCollision","dynamicContacts"]) {
        for (const bad of [0, null, "false", {}]) {
            const saved = JSON.parse(serializeDocument(doc));
            saved.document.nodes.lever.spatial3d.collider.ragdoll[field] = bad;
            expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/ragdoll/i);
        }
    }
});

test("joint limits and active motors survive serialization and copy independently", () => {
    const { doc, spatial } = level();
    const collider = fit(rig());
    spatial.collider = collider;
    collider.ragdoll = { ...DEFAULT_RAGDOLL, drive: { stiffness:400, damping:60, maxAcceleration:500 } };
    collider.bones[1].jointLimit = { axis:"z", swingDegrees:180, twistMinDegrees:-180, twistMaxDegrees:180 };
    collider.bones[1].driveWeight = 0;
    const reopened = deserializeDocument(serializeDocument(doc));
    expect(reopened.nodes.get("lever")!.spatial3d!.collider).toEqual(collider);
    const copy = copySpatial3D(spatial).collider as BoneCollider3D;
    expect(copy).toEqual(collider);
    expect(copy.ragdoll!.drive).not.toBe(collider.ragdoll.drive);
    expect(copy.bones[1].jointLimit).not.toBe(collider.bones[1].jointLimit);
    collider.ragdoll.drive = { stiffness:0, damping:0, maxAcceleration:0 };
    collider.bones[1].jointLimit = { axis:"y", swingDegrees:0, twistMinDegrees:0, twistMaxDegrees:0 };
    collider.bones[1].driveWeight = 1;
    expect(spatial3DError(spatial)).toBeNull();
});

test("joint labels skip disabled ancestors and stop on broken replacement hierarchies", () => {
    const { motion } = rig();
    motion.parents[1] = 0;
    expect(nearestEnabledJoint(2,motion,new Set([0,2]))).toBe(0);
    motion.parents[0] = 1;
    expect(nearestEnabledJoint(2,motion,new Set([2]))).toBeNull();
    motion.parents[2] = 2;
    expect(nearestEnabledJoint(2,motion,new Set([2]))).toBeNull();
});

test("ragdoll blending and get-up clips are independent of normal playback and copied by value", () => {
    const { doc, spatial } = level(), collider = spatial.collider as BoneCollider3D;
    delete spatial.animation;
    for (const extra of [
        { blendIn:0, blendWeight:1, getUp:{ after:0, blend:0 } },
        { blendIn:60, blendWeight:0, getUp:{ after:3600, blend:60, clip:0, faceDownClip:255 } }
    ]) {
        collider.ragdoll = { ...DEFAULT_RAGDOLL, ...extra };
        expect(deserializeDocument(serializeDocument(doc)).nodes.get("lever")!.spatial3d!.collider).toEqual(collider);
        const copy = copySpatial3D(spatial).collider as BoneCollider3D;
        expect(copy).toEqual(collider);
        expect(copy.ragdoll!.getUp).not.toBe(collider.ragdoll.getUp);
    }
    doc.assets3d![0].importSettings = { animations:false };
    expect(animationImportError(doc, doc.assets3d)).toContain("get-up clip");
    expect(new SetSpatial3DAction(doc,"lever",spatial).validate()).toBe(false);
    collider.ragdoll!.getUp = { after:2, blend:.3 };
    expect(animationImportError(doc, doc.assets3d)).toBeNull();
    expect(new SetSpatial3DAction(doc,"lever",spatial).validate()).toBe(true);
});

test("rejects malformed ragdoll transitions, clip indices and face-down clips without a primary", () => {
    const { doc, spatial } = level();
    (spatial.collider as BoneCollider3D).ragdoll = { ...DEFAULT_RAGDOLL };
    const valid = serializeDocument(doc);
    const check = (patch: object) => {
        const saved = JSON.parse(valid), actor = saved.document.nodes.lever.spatial3d;
        Object.assign(actor.collider.ragdoll,patch);
        expect(spatial3DError(actor)).toMatch(/ragdoll/i);
        expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/ragdoll/i);
    };
    for (const bad of [null, false, "1", -.01, 61, NaN, Infinity]) {
        check({ blendIn:bad });
        check({ blendWeight:bad });
    }
    check({ blendWeight:1.01 });
    const validGetUp = { after:1, blend:.25 };
    for (const getUp of [null, [], true, {}, {after:1}, {blend:.25}, { ...validGetUp, extra:0 },
        { ...validGetUp, after:-1 }, { ...validGetUp, after:3601 }, { ...validGetUp, blend:61 },
        { ...validGetUp, blend:-.01 }, { ...validGetUp, faceDownClip:0 }]) check({ getUp });
    for (const bad of [null, 256, -1, .5, "2", false]) {
        check({ getUp:{ ...validGetUp, clip:bad } });
        check({ getUp:{ ...validGetUp, clip:1, faceDownClip:bad } });
    }
});

test("invalid angular controls fail both editor validation and document loading", () => {
    const { doc, spatial } = level();
    const collider = spatial.collider as BoneCollider3D;
    collider.ragdoll = { ...DEFAULT_RAGDOLL };
    const valid = serializeDocument(doc);
    const check = (patch: object) => {
        const saved = JSON.parse(valid), actor = saved.document.nodes.lever.spatial3d;
        Object.assign(actor.collider,patch);
        expect(spatial3DError(actor)).toMatch(/bone|ragdoll/i);
        expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/bone|ragdoll/i);
    };
    const drive = DEFAULT_RAGDOLL_DRIVE;
    for (const bad of [null, false, [], {}, { stiffness:0, damping:0 }, { ...drive, power:1 },
        { ...drive, stiffness:-1 }, { ...drive, stiffness:401 }, { ...drive, damping:NaN },
        { ...drive, damping:61 }, { ...drive, maxAcceleration:-1 }, { ...drive, maxAcceleration:501 }]) {
        check({ ragdoll: { ...DEFAULT_RAGDOLL, drive:bad } });
    }
    const limit = { axis:"x", swingDegrees:60, twistMinDegrees:-90, twistMaxDegrees:30 };
    for (const bad of [null, [], "hinge", {axis:"y"}, { ...limit, axis:"X" }, { ...limit, extra:0 },
        { ...limit, swingDegrees:-1 }, { ...limit, swingDegrees:181 }, { ...limit, twistMinDegrees:1 },
        { ...limit, twistMinDegrees:-181 }, { ...limit, twistMaxDegrees:-1 }, { ...limit, twistMaxDegrees:181 }]) {
        check({ bones: [{ ...collider.bones[0], jointLimit:bad }] });
    }
    for (const bad of [null, false, "1", -0.01, 1.01, Infinity])
        check({ bones: [{ ...collider.bones[0], driveWeight:bad }] });
});

test("prefab override and copy keep joint bindings together with fitted coordinates", () => {
    const actor = (padding: number) => {
        const { doc, spatial, asset } = level();
        spatial.collider = fit(asset,padding);
        return doc.nodes.get("lever")!;
    };
    const base = actor(0), local = actor(.1), incoming = actor(.2);
    const copy = copySpatial3D(base.spatial3d!).collider as BoneCollider3D;
    const authored = base.spatial3d!.collider as BoneCollider3D;
    expect(copy.bones[0].center).not.toBe(authored.bones[0].center);
    expect(copy.bones[0].rest).not.toBe(authored.bones[0].rest);
    expect(mergePrefabNode(base,local,incoming).spatial3d!.collider).toEqual(local.spatial3d!.collider);
    const accept = jest.fn(() => true);
    expect(mergePrefabNode(base,local,incoming,accept).spatial3d!.collider).toEqual(incoming.spatial3d!.collider);
    expect(accept).toHaveBeenCalledTimes(1);
});
