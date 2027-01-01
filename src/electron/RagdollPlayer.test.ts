/**
 * @module RagdollPlayer.test
 * @description Physical poses in the renderer, game packages, player saves, migration and visited-level snapshots.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { type SkeletalLodLevel } from "../core/document/Spatial3D";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_DRIVE } from "../core/geometry/BoneCollision3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { parseGltf, nodeMatrix } from "../core/import/Gltf";
import { readGltfMotion, sampleGltfMotion, sampleGltfPose } from "../core/import/GltfMotion";
import { prepareSkeletalLods } from "../core/import/SkeletalLod";
import { gameplayFrame3D } from "../core/runtime/GameplayFrame";
import { interact3D } from "../core/runtime/Gameplay3D";
import { poseBoneBodies3D } from "../core/runtime/BodyContact3D";
import { simulatedJoints } from "../core/runtime/Ragdoll3D";
import { FIXED_STEP_3D, stepWorld3D, world3DFrom } from "../core/runtime/World3D";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { meshColliderPath3D } from "../renderer/Gizmo3D";
import { buildFrame3D } from "../renderer/Scene3D";
import { campaignFromProgress, emptyCampaign, openCampaignLevel, rememberLevel, withCampaign } from "../runtime/CampaignProgress";
import { createPackageReader } from "../runtime/GamePackage";
import { captureProgress3D, parseProgress, restoreProgress3D, serializeProgress } from "../runtime/PlayerProgress";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { adoptProgress } from "../runtime/SaveMigration";
import { checkSaveCompatibility, gameBuildId } from "./SaveCompatibility";
import { collectGamePackage, externalizePackageStreams } from "./GamePackageExport";

const gameId = "a".repeat(64);

function level(actor = "player", rotateHand = false) {
    const { json, buffer: original } = animatedTriangle();
    let buffer = original;
    json.nodes![1].children = [2];
    json.nodes!.push({ name: "Hand" });
    json.skins![0].joints.push(2);
    if (rotateHand) {
        // Animate the hand through a quarter turn independently of the root translation.
        const keys = new Float32Array([0,0,0,1, 0,0,Math.SQRT1_2,Math.SQRT1_2]);
        buffer = new Uint8Array(original.length + keys.byteLength);
        buffer.set(original);
        buffer.set(new Uint8Array(keys.buffer), original.length);
        json.buffers![0].byteLength = buffer.length;
        const bufferView = json.bufferViews!.push({ buffer: 0, byteOffset: original.length, byteLength: keys.byteLength }) - 1;
        const output = json.accessors!.push({ type: "VEC4", count: 2, bufferView, componentType: 5126 }) - 1;
        const clip = json.animations![0];
        const sampler = clip.samplers.push({ input: clip.samplers[0].input, output }) - 1;
        clip.channels.push({ sampler, target: { node: 2, path: "rotation" } });
    }
    const index = json.meshes![0].primitives[0].attributes.JOINTS_0;
    const offset = json.bufferViews![json.accessors![index].bufferView!].byteOffset;
    new Uint16Array(buffer.buffer, offset, 12)[4] = 1;
    const instances = parseGltf(json, buffer).instances;
    const motion = readGltfMotion(json, buffer, instances)!;
    const levels: SkeletalLodLevel[] = [{ joints: 1, pixels: 300, bones: [{ joint: 2, name: "Hand", mode: "collapse" }] }];
    const asset = { instances, motion, skeletalLods: prepareSkeletalLods(motion, levels) };
    const meshes = new Map([["rig", asset]]);
    const doc = gameplayFixture();
    doc.assets3d = [{ id: "rig", kind: "mesh", source: "actor.gltf", importSettings: { skeletalLods: levels } }];
    const collider = fitMeshCollider3D(instances, "bones", .03, undefined, undefined, motion);
    if (collider.kind !== "bones") throw new Error("Expected a skinned mesh.");
    collider.ragdoll = { ...DEFAULT_RAGDOLL };
    const spatial = doc.nodes.get(actor)!.spatial3d!;
    spatial.collider = collider;
    spatial.renderable = { meshAssetId: "rig" };
    spatial.animation = { clip: 0, fade: 1 };
    return { doc, collider, asset, meshes, json, buffer };
}

test("only the simulated placement retains the full rig through crossfades and camera LOD changes", () => {
    const { asset, doc, meshes } = level();
    const twin = doc.nodes.get("lever")!.spatial3d!;
    twin.renderable = { meshAssetId: "rig" };
    twin.animation = { clip: 0, fade: 1 };
    const world = world3DFrom(doc, meshes);
    const bodies = new Map(world.bodies), actor = bodies.get("player")!;
    const links = actor.ragdoll!.links!;
    const hand = nodeMatrix({ translation: [0, -.4, 0] });
    const physical = { ...actor.ragdoll!, links: [links[0], { ...links[1], matrix: hand }] };
    bodies.set("player", { ...actor, ragdoll: physical });
    const live = { ...world, bodies, time: .5, motionFades: new Map(["player", "lever"].map(id =>
        [id, { clip: 1, fromClip: 0, startedAt: 0, fade: 1 }])) };
    poseBoneBodies3D(doc, bodies, live);
    const projected = gameplayFrame3D(doc, live), displayed = projected.nodes.get("player")!.spatial3d!;
    const simulated = simulatedJoints(displayed);
    expect(simulated?.get(2)).toEqual(hand);
    expect(displayed.animation?.blend).toBe(.5);
    expect(simulatedJoints(doc.nodes.get("player")!.spatial3d)).toBeUndefined();
    expect(simulatedJoints(projected.nodes.get("lever")!.spatial3d)).toBeUndefined();
    const parts = bodies.get("player")!.boneParts!;
    const y = (parts[1].vertices[0][1] + parts[1].vertices[7][1]) / 2;
    expect(y).toBeCloseTo(-.4);
    const { motion, instances } = asset;
    const pose = sampleGltfPose(motion, .5, displayed.animation, simulated);
    const cpu = sampleGltfMotion(motion, instances, .5, displayed.animation, "cpu", pose);
    expect(cpu[0].primitive.positions[4]).toBeCloseTo(y);
    // A rigid attachment inherits the hand override through a non-simulated node.
    motion.nodes.push({ translation: [0, 2, 0] });
    motion.parents.push(2);
    expect(pose.world(3)[13]).toBeCloseTo(y + 2);
    for (const size of [256, 2048, 256]) {
        const frame = buildFrame3D(projected, meshes, size, size, new Map(), .5);
        expect(frame.diagnostics).toEqual([]);
        const skin = frame.draws.find(d => d.nodeId === "player")!.skin!;
        const twinSkin = frame.draws.find(d => d.nodeId === "lever")!.skin!;
        expect(skin.palette).toHaveLength(32);
        expect(skin.palette[29]).toBeCloseTo(y);
        expect(twinSkin.palette).toHaveLength(size === 256 ? 16 : 32);
        expect(twinSkin.palette[13]).toBeCloseTo(.5);
        const outline = meshColliderPath3D(projected, frame, "player", size, size, meshes, .5);
        expect(outline).not.toEqual(meshColliderPath3D(doc, frame, "player", size, size, meshes, .5));
    }
});

test("campaign v7 keeps both an activated spawn and an armed delay and checks the rig before adoption", () => {
    const { doc, meshes } = level("template");
    const spawned = interact3D(doc, world3DFrom(doc, meshes), "player");
    const progress = captureProgress3D(spawned, gameId, "arena", "player");
    expect(progress.version).toBe(7);
    expect(progress.ragdollTime).toBeUndefined();
    expect(progress.ragdolls![0].id).toBe("runtime-spawn-0");
    expect(progress.ragdolls![0].state.links![0].matrix).not.toBe(
        spawned.bodies.get("runtime-spawn-0")!.ragdoll!.links![0].matrix);
    const lobby = captureProgress3D(world3DFrom(gameplayFixture()), gameId, "lobby", "player");
    expect(lobby.version).toBe(5);
    const campaign = withCampaign(lobby, rememberLevel(emptyCampaign(), progress));
    const text = serializeProgress(campaign);
    const next = "b".repeat(64);
    expect(() => adoptProgress(text, next, "3d", [{ fromGameId: gameId, versions: [6] }])).toThrow(/not covered/);
    const adopted = adoptProgress(text, next, "3d", [{ fromGameId: gameId, versions: [7] }]);
    expect(adopted.version).toBe(7);
    expect(adopted.campaign?.levels[0].gameId).toBe(next);
    const resumed = openCampaignLevel(doc, campaignFromProgress(adopted), "arena", "3d", next, meshes);
    expect(resumed.world3d.bodies.get("runtime-spawn-0")!.ragdoll).toEqual(progress.ragdolls![0].state);
    const pending = level();
    pending.collider.ragdoll = { ...DEFAULT_RAGDOLL, delay: 1.25, onVelocity: true };
    const checkpoint = { playerId: "player", position: { x: 7, y: 4, z: -2 } };
    const saved = captureProgress3D({ ...world3DFrom(pending.doc, pending.meshes), checkpoint }, gameId, "wait", "player");
    const restore = () => restoreProgress3D(pending.doc, world3DFrom(pending.doc, pending.meshes),
        parseProgress(serializeProgress(saved), gameId, "3d"));
    const waiting = restore().bodies.get("player")!;
    expect(waiting.ragdoll).toEqual({ waiting: true, remaining: 1.25 });
    expect(waiting.transform.position).toEqual(checkpoint.position);
    pending.asset.motion.nodes[2].name = "Renamed";
    expect(restore).toThrow(/matching rig/);
    const broken = JSON.parse(text);
    broken.campaign.levels[0].campaign = { shared: [], levels: [] };
    expect(() => parseProgress(JSON.stringify(broken), gameId, "3d")).toThrow(/snapshot/);
    delete broken.campaign.levels[0].campaign;
    broken.version = 6;
    delete broken.ragdolls;
    expect(() => parseProgress(JSON.stringify(broken), gameId, "3d")).toThrow(/snapshot/);
    expect(() => parseProgress(JSON.stringify({ ...progress, profile: "2d" }), gameId, "2d")).toThrow(/ragdoll/);
    expect(() => serializeProgress({ ...progress, ragdolls: [...progress.ragdolls!, ...progress.ragdolls!] })).toThrow(/duplicate/);
});

test("a driven level restores its own clock, start event and pending delays across campaign visits", () => {
    const { doc, collider, meshes } = level();
    collider.ragdoll = { ...DEFAULT_RAGDOLL, drive: { ...DEFAULT_RAGDOLL_DRIVE } };
    doc.nodes.get("lever")!.entity = { behavior: { version: 2, enabled: true, nodes: [
        { id: "start", kind: "event", event: "start", other: "any", next: "count" },
        { id: "count", kind: "action", target: "self", action: { kind: "score", key: "starts" }, next: "pause" },
        { id: "pause", kind: "delay", seconds: .1, next: "finish" },
        { id: "finish", kind: "action", target: "self", action: { kind: "score", key: "done" }, next: null }
    ] } };
    const fresh = () => world3DFrom(doc, meshes);
    const initial = captureProgress3D(fresh(), gameId, "arena", "player");
    expect(initial.ragdollTime).toBe(0);
    let world = restoreProgress3D(doc, fresh(), initial);
    for (let i = 0; i < 4; i++) world = stepWorld3D(doc, world);
    expect(world.tallies?.get("starts")).toBe(1);
    const saved = captureProgress3D(world, gameId, "arena", "player");
    for (const ragdollTime of [-1, 1e9 + 1, NaN, null, "1"]) {
        expect(() => parseProgress(JSON.stringify({ ...saved, ragdollTime }), gameId, "3d")).toThrow(/ragdoll time/);
    }
    const lobby = captureProgress3D(world3DFrom(gameplayFixture()), gameId, "lobby", "player");
    const campaign = withCampaign(lobby, rememberLevel(emptyCampaign(), saved));
    expect(campaign.ragdollTime).toBeUndefined();
    expect(() => serializeProgress({ ...campaign, ragdollTime: 5 })).toThrow(/ragdoll time/);
    const progress = parseProgress(serializeProgress(campaign), gameId, "3d");
    let resumed = openCampaignLevel(doc, campaignFromProgress(progress), "arena", "3d", gameId, meshes).world3d;
    expect(resumed.time).toBe(world.time);
    for (let i = 0; i < 2; i++) resumed = stepWorld3D(doc, resumed);
    expect(resumed.tallies?.has("done")).toBe(false);
    resumed = stepWorld3D(doc, resumed);
    expect(resumed.tallies?.get("done")).toBe(1);
    expect(resumed.tallies?.get("starts")).toBe(1);
    // A migration may remove the drive or adopt a save from a version without this clock.
    expect(restoreProgress3D(doc, fresh(), { ...saved, ragdollTime: undefined }).time).toBe(FIXED_STEP_3D);
    collider.ragdoll = { ...DEFAULT_RAGDOLL };
    expect(restoreProgress3D(doc, fresh(), saved).time).toBe(FIXED_STEP_3D);
});

async function streamLevel({ doc, buffer, json }: ReturnType<typeof level>) {
    const dir = mkdtempSync(join(tmpdir(), "fogworks-ragdoll-"));
    try {
        json.buffers![0].uri = "actor.bin";
        const content = serializeDocument(doc), file = join(dir, "arena.vde");
        writeFileSync(file, content);
        writeFileSync(join(dir, "actor.gltf"), JSON.stringify(json));
        writeFileSync(join(dir, "actor.bin"), buffer);
        const manifest = await collectGamePackage(file, content, { cook: { target: "linux", maxTextureSize: 0, optimize: true } });
        const { serialized, chunks } = externalizePackageStreams(manifest);
        const build = { mode: "3d" as const, serialized, chunks }, id = gameBuildId(build);
        const reader = createPackageReader(serialized, { async read(id) {
            return new Uint8Array(chunks.find(c => c.id === id)!.bytes);
        } });
        return { player: new PlayerSession3D(reader, reader.entryKey, id), build };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test("a streamed powered hinge follows its clip within limits and continues at the same phase after load", async () => {
    const scene = level("player", true);
    const { collider } = scene;
    collider.ragdoll = { ...DEFAULT_RAGDOLL, gravity: 0, drive: { ...DEFAULT_RAGDOLL_DRIVE } };
    for (const bone of collider.bones) {
        bone.center = { x: 0, y: 0, z: 0 };
        bone.halfExtents = { x: .25, y: .25, z: .25 };
    }
    collider.bones[1].jointLimit = { axis: "z", swingDegrees: 0, twistMinDegrees: 0, twistMaxDegrees: 40 };
    collider.bones[1].driveWeight = .8;
    const { player, build } = await streamLevel(scene);
    const actor = () => player.world!.bodies.get("player")!;
    const twist = () => {
        const [root, hand] = actor().ragdoll!.links!.map(({ turn }) => 360 * Math.atan2(turn[2], turn[3]) / Math.PI);
        return hand - root;
    };
    try {
        expect(await player.start()).toBe(true);
        expect(actor().collider).toEqual(collider);
        for (let tick = 0; tick <= 24; tick++) player.advance(tick * 1000 / 60);
        const angle = twist();
        expect(angle).toBeGreaterThan(1);
        expect(angle).toBeLessThan(40);
        const text = player.saveProgress(), savedTime = player.world!.time;
        await expect(checkSaveCompatibility(build, text)).resolves.toMatchObject({ compatible: true, version: 7 });
        for (let tick = 25; tick <= 54; tick++) player.advance(tick * 1000 / 60);
        const expected = actor().ragdoll;
        expect(twist()).toBeGreaterThan(angle);
        expect(twist()).toBeLessThanOrEqual(40.0001);
        expect(await player.restoreProgress(text)).toBe(true);
        expect(player.world!.time).toBe(savedTime);
        player.resume();
        for (let tick = 0; tick <= 30; tick++) player.advance(tick * 1000 / 60);
        expect(actor().ragdoll).toEqual(expected);
    } finally {
        player.stop();
    }
});

test("a streamed get-up resumes with the same skin, collision boxes and live animation clock", async () => {
    const scene = level("player", true);
    // Live animation moves up at one unit per second. The get-up moves right
    // at two units per second while turning the hand through a quarter turn.
    scene.doc.nodes.get("player")!.spatial3d!.animation = { clip:1, speed:.5 };
    scene.doc.nodes.get("lever")!.entity = { rules:[{ event:"interact", other:"player", target:"other",
        range:10, action:{ kind:"velocity", x:3, y:0 } }] };
    scene.collider.ragdoll = { ...DEFAULT_RAGDOLL, blendIn:.2, blendWeight:.5, getUp:{ after:.2, blend:.1, clip:0 } };
    const { player, build } = await streamLevel(scene);
    const actor = () => player.world!.bodies.get("player")!;
    const palette = () => player.frame(160,160)!.draws.find(d => d.nodeId === "player")!.skin!.palette;
    const sample = () => ({ time:player.world!.time, palette:palette(), boxes:actor().boneParts,
        position:actor().transform.position, state:actor().ragdoll });
    const advance = (tick: number) => player.advance(tick * 1000 / 60);
    try {
        expect(await player.start()).toBe(true);
        player.checkpoint();
        for (let tick = 0; tick <= 6; tick++) advance(tick);
        // Halfway into the fall, the visual physics weight is .25. The solver is independent.
        expect(palette()[13]).toBeCloseTo(.075);
        expect(actor().ragdoll!.links![0].matrix[13]).toBeCloseTo(0);
        for (let tick = 7; tick <= 15; tick++) advance(tick);
        expect(palette()[13]).toBeCloseTo(.05);
        for (let tick = 16; tick <= 48; tick++) advance(tick);
        const midway = sample(), saved = player.saveProgress();
        expect(midway.state!.recovery!.clip).toBe(0);
        expect(midway.palette).toHaveLength(32);
        expect(midway.palette[12]).toBeCloseTo(1);
        expect(midway.palette[17]).toBeCloseTo(Math.SQRT1_2);
        const hand = midway.boxes![1].vertices;
        expect((hand[0][0] + hand[7][0]) / 2).toBeCloseTo(midway.palette[28] + midway.palette[16]);
        expect((hand[0][1] + hand[7][1]) / 2).toBeCloseTo(midway.palette[29] + midway.palette[17]);
        await expect(checkSaveCompatibility(build,saved)).resolves.toMatchObject({ compatible:true, version:7 });
        const remaining = () => Array.from({ length:42 }, (_,i) => { advance(49 + i); return sample(); });
        const expected = remaining();
        // Frame 81 crossfades the held final pose into the running clip. Normal LOD resumes at 84.
        expect(expected[81 - 49].palette[12]).toBeCloseTo(1);
        expect(expected[81 - 49].palette[13]).toBeCloseTo(.675);
        expect(expected[84 - 49].palette).toHaveLength(16);
        expect(expected[84 - 49].state).toEqual({ waiting:true, remaining:0 });
        expect(palette()[13]).toBeCloseTo(1.5);
        await player.restart();
        expect(await player.restoreProgress(saved)).toBe(true);
        expect(sample()).toEqual(midway);
        player.resume();
        advance(48);
        expect(remaining()).toEqual(expected);
        player.interact();
        advance(91);
        expect(actor().ragdoll!.links![0].velocity[0]).toBeGreaterThan(0);
    } finally {
        player.stop();
    }
});

test("a face-down get-up preserves the entry blend and rejects mismatched saved recovery data", async () => {
    const scene = level("player", true);
    const spatial = scene.doc.nodes.get("player")!.spatial3d!;
    spatial.transform.rotation = { x:Math.SQRT1_2, y:0, z:0, w:Math.SQRT1_2 };
    spatial.animation = { clip:1 };
    scene.collider.ragdoll = { ...DEFAULT_RAGDOLL, gravity:0, blendIn:.2,
        getUp:{ after:.1, blend:.2, clip:1, faceDownClip:0 } };
    const { player, build } = await streamLevel(scene);
    const actor = () => player.world!.bodies.get("player")!;
    const palette = () => player.frame(160,160)!.draws.find(d => d.nodeId === "player")!.skin!.palette;
    try {
        await player.start();
        for (let i = 0; i <= 12; i++) player.advance(i * 1000 / 60);
        const saved = player.saveProgress(), before = player.world;
        expect(actor().ragdoll!.recovery!.clip).toBe(0);
        const pose = palette(), boxes = actor().boneParts;
        expect(pose[13]).toBeCloseTo(.05);
        for (const patch of [{ clip:2 }, { time:2 }, { from:[] }]) {
            const damaged = JSON.parse(saved);
            Object.assign(damaged.ragdolls[0].state.recovery,patch);
            const text = JSON.stringify(damaged);
            await expect(checkSaveCompatibility(build,text)).resolves.toMatchObject({ compatible:false });
            await expect(player.restoreProgress(text)).rejects.toThrow(/ragdoll/i);
            expect(player.world).toBe(before);
        }
        expect(await player.restoreProgress(saved)).toBe(true);
        expect(palette()).toEqual(pose);
        expect(actor().boneParts).toEqual(boxes);
        player.resume();
        for (let i = 0; i <= 36; i++) player.advance(i * 1000 / 60);
        expect(palette()[12]).toBeCloseTo(1);
        expect(palette()[13]).toBeCloseTo(0);
    } finally {
        player.stop();
    }
});

test("a streamed player can push an opted-in ragdoll and resume its motion after loading a save", async () => {
    const scene = level("lever");
    const { collider } = scene;
    collider.ragdoll = { ...DEFAULT_RAGDOLL, gravity: 0, damping: 0, dynamicContacts: true, selfCollision: true };
    collider.bones[1].disabled = true;
    collider.bones[0].center = { x: 0, y: 0, z: 0 };
    collider.bones[0].halfExtents = { x: .25, y: .25, z: .25 };
    const { player } = await streamLevel(scene);
    try {
        expect(await player.start()).toBe(true);
        const actor = () => player.world!.bodies.get("lever")!;
        expect(actor().collider).toMatchObject({ ragdoll: collider.ragdoll });
        const initial = actor().transform.position.x;
        for (let i = 0; i <= 10; i++) player.advance(i * 17, { x: 1, y: 0, z: 0 });
        const pushed = actor();
        expect(pushed.transform.position.x).toBeGreaterThan(initial);
        expect(pushed.velocity.x).toBeGreaterThan(0);
        const progress = player.saveProgress();
        expect(await player.restoreProgress(progress)).toBe(true);
        expect(actor().ragdoll).toEqual(pushed.ragdoll);
        player.resume();
        player.advance(0); player.advance(17);
        expect(actor().transform.position.x).toBeGreaterThan(pushed.transform.position.x);
    } finally {
        player.stop();
    }
});

test("a streamed game resumes a fall with its pose, contacts, velocity and original checkpoint intact", async () => {
    const { player, build } = await streamLevel(level());
    try {
        await player.start();
        player.checkpoint();
        const initial = player.world!.checkpoint;
        for (let i = 0; i <= 20; i++) player.advance(i * 17);
        const actor = player.world!.bodies.get("player")!;
        expect(actor.transform.position.y).toBeLessThan(0);
        expect(actor.velocity.y).toBeLessThan(0);
        const text = player.saveProgress();
        const pose = player.frame(160, 160)!.draws.find(d => d.nodeId === "player")!;
        expect(pose.skin!.palette).toHaveLength(32);
        await expect(checkSaveCompatibility(build, text)).resolves.toMatchObject({ compatible: true, version: 7 });
        await player.restart();
        expect(await player.restoreProgress(text)).toBe(true);
        expect(player.world!.checkpoint).toEqual(initial);
        const resumed = player.world!.bodies.get("player")!;
        expect(resumed.transform.position).toEqual(actor.transform.position);
        expect(resumed.ragdoll).toEqual(actor.ragdoll);
        expect(resumed.velocity).toEqual(actor.velocity);
        expect(resumed.boneParts).toEqual(actor.boneParts);
        expect(player.frame(160,160)!.draws.find(d => d.nodeId === "player")!.skin).toEqual(pose.skin);
        const old = player.world;
        const bad = JSON.parse(text);
        bad.ragdolls[0].state.links[1].joint = 42;
        const damaged = JSON.stringify(bad);
        await expect(checkSaveCompatibility(build, damaged)).resolves.toMatchObject({ compatible: false });
        await expect(player.restoreProgress(damaged)).rejects.toThrow(/ragdoll/);
        const overflow = JSON.parse(text);
        overflow.ragdolls[0].state.links[1].matrix[12] = 1e9;
        await expect(player.restoreProgress(JSON.stringify(overflow))).rejects.toThrow(/ragdoll collision pose/);
        expect(player.world).toBe(old);
        player.resume();
        player.advance(0); player.advance(17);
        expect(player.world!.bodies.get("player")!.transform.position.y).toBeLessThan(actor.transform.position.y);
        player.respawn();
        expect(player.world!.bodies.get("player")!.transform.position).toEqual(initial!.position);
    } finally {
        player.stop();
    }
});
