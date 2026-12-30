/**
 * @module SkeletalLod.test
 * @description Check pose sharing, hierarchy-aware palette reduction, morph bounds, collision and game hydration.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmptyDocument, SCHEMA_VERSION } from "../document/Document";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { assets3DError, importSettingsKey, type SkeletalLodLevel } from "../document/Spatial3D";
import { animatedTriangle } from "../examples/AnimatedTriangle";
import { boneSampler3D, fitBoneBoxes } from "../geometry/BoneCollision3D";
import { parseGltf } from "./Gltf";
import { readGltfMotion, sampleGltfMotion, sampleGltfPose } from "./GltfMotion";
import { MESH_IDENTITY } from "./MeshData";
import { prepareSkeletalLods } from "./SkeletalLod";
import { buildFrame3D, captureFrame3D, pickCapture3D } from "../../renderer/Scene3D";
import { collectGamePackage, externalizePackageStreams } from "../../electron/GamePackageExport";
import { createPackageReader } from "../../runtime/GamePackage";
import { RuntimeProject } from "../../runtime/RuntimeProject";

const levels = [{ pixels: 60, joints: 2 }, { pixels: 25, joints: 1 }];

// A moving root, an arm with a hand, and a second branch. The hand's clip
// must still drive collision when its visual weights move to the arm.
function rig() {
    const { json, buffer } = animatedTriangle();
    json.nodes![1].children = [2, 4];
    json.nodes!.push({ children: [3] }, {}, {});
    json.skins![0].joints = [1, 2, 3, 4];
    const [x, y] = json.animations!;
    x.samplers.push(y.samplers[0]);
    x.channels.push({ sampler: 1, target: { node: 3, path: "translation" } });
    const { JOINTS_0, WEIGHTS_0 } = json.meshes![0].primitives[0].attributes;
    const at = (id: number) => json.bufferViews![json.accessors![id].bufferView!].byteOffset!;
    new Uint16Array(buffer.buffer, at(JOINTS_0), 12).set([0,3,3,3, 1,2,0,0, 3,0,0,0]);
    new Float32Array(buffer.buffer, at(WEIGHTS_0), 12).set([1,0,0,0, .25,.75,0,0, .5,.5,0,0]);
    const instances = parseGltf(json, buffer).instances;
    const motion = readGltfMotion(json, buffer, instances)!;
    return { json, buffer, instances, motion };
}

test("collapse weights into retained ancestors without altering rest, clip blends, or original influences", () => {
    const { motion, instances } = rig();
    const [mid, far] = prepareSkeletalLods(motion, levels)!.levels;
    const original = motion.influences.get(instances[0])!;
    expect(mid.motion.skins[0].joints).toEqual([1, 2]);
    expect(far.motion.skins[0].joints).toEqual([1]);
    expect(motion.skins[0].joints).toEqual([1, 2, 3, 4]);
    expect([...original.weights.slice(4, 8)]).toEqual([.25, .75, 0, 0]);
    const reduced = mid.motion.influences.get(instances[0])!;
    expect([...reduced.joints]).toEqual([0,0,0,0, 1,0,0,0, 0,0,0,0]);
    expect([...reduced.weights]).toEqual([1,0,0,0, 1,0,0,0, 1,0,0,0]);
    for (const variant of [mid.motion, far.motion]) {
        expect(sampleGltfMotion(variant, instances, 0)[0].primitive.positions).toEqual(instances[0].primitive.positions);
        const playback = { clip: 0, secondaryClip: 1, blend: .25, loop: false, speed: 2 };
        const cpu = sampleGltfMotion(variant, instances, .25, playback)[0];
        expect([...cpu.primitive.positions]).toEqual([.75,.25,0, 1.75,.25,0, .75,1.25,0]);
        const gpu = sampleGltfMotion(variant, instances, .25, playback, "gpu")[0].skin!;
        expect(gpu.palette.length).toBe(variant.skins[0].joints.length * 16);
        expect([...gpu.palette.slice(12, 15)]).toEqual([.75,.25,0]);
        expect(gpu.joints.every(id => id < gpu.palette.length / 16)).toBe(true);
    }
    expect(sampleGltfMotion(motion, instances, .5, { clip: 0 })[0].primitive.positions[4]).toBe(.75);
});

test("the far draw skips unused tracks but its hand collider follows the full pose", () => {
    const { motion, instances } = rig();
    const collider = fitBoneBoxes(instances, motion, 0, undefined, .05, 1e6);
    const lods = prepareSkeletalLods(motion, levels)!;
    const playback = { clip: 0 };
    const values = motion.clips[0].channels[1].values;
    const read = jest.spyOn(values, "subarray");
    const pose = sampleGltfPose(motion, .5, playback);
    expect([...lods.bounds(pose)]).toEqual([1,0,0,2,1,0]);
    sampleGltfMotion(lods.levels[1].motion, instances, .5, playback, "gpu", pose);
    expect(read).not.toHaveBeenCalled();
    const { parts, fallback } = boneSampler3D(.5, 1e6)(collider, motion, playback);
    expect(read).toHaveBeenCalled();
    expect(fallback).toBe(false);
    const hand = parts[collider.bones.findIndex(b => b.joint === 3)];
    expect(Math.min(...hand.vertices.map(v => v[1]))).toBeCloseTo(.95);
    expect(Math.max(...hand.vertices.map(v => v[0]))).toBeCloseTo(2.05);
    read.mockRestore();
});

test("independent roots and incompatible bind spaces survive even a one-joint target", () => {
    const { motion, instances } = rig();
    motion.parents[4] = -1;
    motion.nodes[2].translation = [5,0,0];
    const rest = sampleGltfMotion(motion, instances, 0)[0].primitive;
    const safe = prepareSkeletalLods(motion, [levels[1]])!.levels[0].motion;
    expect(safe.skins[0].joints).toEqual([1, 2, 4]);
    expect(sampleGltfMotion(safe, instances, 0)[0].primitive.positions).toEqual(rest.positions);
    // Matching inverse binds make the child compatible again.
    motion.skins[0].inverseBind[1][12] = -5;
    motion.skins[0].inverseBind[2][12] = -5;
    const joined = prepareSkeletalLods(motion, [levels[1]])!.levels[0].motion;
    expect(joined.skins[0].joints).toEqual([1, 4]);
    expect(sampleGltfMotion(joined, instances, 0)[0].primitive.positions).toEqual(instances[0].primitive.positions);
    motion.parents.fill(-1);
    expect(prepareSkeletalLods(motion, levels)).toBeUndefined();
});

test("a large CPU rig can move to a compact GPU skin, and oversized budgets keep all active bones", () => {
    const { motion, instances } = rig();
    for (let i = 0; i < 20; i++) {
        motion.skins[0].joints.push(motion.nodes.length);
        motion.skins[0].inverseBind.push([...MESH_IDENTITY]);
        motion.nodes.push({});
        motion.parents.push(1);
    }
    const [mid, far] = prepareSkeletalLods(motion, [{ pixels: 160, joints: 16 }, levels[1]])!.levels;
    const draw = (which: typeof motion) => sampleGltfMotion(which, instances, .5, { clip: 0 }, "gpu")[0];
    expect(draw(motion).skin).toBeUndefined();
    expect(draw(mid.motion).skin!.palette.length).toBe(64);
    expect(draw(far.motion).skin!.palette.length).toBe(16);
    expect(sampleGltfMotion(mid.motion, instances, .5, { clip: 0 })[0].primitive.positions).toEqual(draw(motion).primitive.positions);
});

test("bounds include animated root motion and weighted morph offsets with negative weights", () => {
    const { motion, instances } = rig();
    motion.morphs.set(instances[0], { node: 0, base: Float64Array.of(-.5),
        targets: [{ positions: Float32Array.of(0,0,10, 0,0,10, 0,0,10), normals: null }] });
    const lods = prepareSkeletalLods(motion, levels)!;
    const pose = sampleGltfPose(motion, .5, { clip: 0 });
    expect([...lods.bounds(pose)]).toEqual([1,0,-5, 2,1,-5]);
    expect(sampleGltfMotion(lods.levels[1].motion, instances, .5, { clip: 0 })[0].primitive.positions[2]).toBe(-5);
});

test("reject malformed palettes and preserve canonical settings across project save", () => {
    const asset = { id: "rig", source: "rig.glb", kind: "mesh" as const, importSettings: { skeletalLods: levels } };
    const doc = createEmptyDocument();
    doc.assets3d = [asset];
    expect(deserializeDocument(serializeDocument(doc)).assets3d).toEqual(doc.assets3d);
    const key = importSettingsKey({ skeletalLods: levels });
    expect(importSettingsKey({ skeletalLods: levels.map(({ joints, pixels }) => ({ joints, pixels })) })).toBe(key);
    expect(assets3DError([asset, { ...asset, id: "second", importSettings: {} }])).toMatch(/same import settings/);
    for (const value of [null, false, [], [null], [1], new Array(1), {}, levels.concat(levels), levels.slice().reverse(),
        [levels[0], { pixels: 60, joints: 1 }], [levels[0], { pixels: 25, joints: 2 }],
        [{ pixels: 16385, joints: 1 }], [{ pixels: 10, joints: 0 }], [{ pixels: 10, joints: 129 }],
        [{ pixels: 0, joints: 1 }], [{ pixels: 10.5, joints: 1 }], [{ pixels: 10, joints: 2, injected: true }]]) {
        const importSettings = { skeletalLods: value as SkeletalLodLevel[] };
        expect(assets3DError([{ ...asset, importSettings }])).toBeTruthy();
    }
});

test("a streamed game chooses independent skeletons per placement and retains settings without the source", async () => {
    const { json, buffer } = rig();
    json.buffers![0].uri = "triangle.bin";
    const scene = JSON.parse(readFileSync(join(__dirname, "../../../reference-projects/animated-3d.vde"), "utf8"));
    scene.version = SCHEMA_VERSION;
    const settings = { skeletalLods: levels, meshRatio: 100, lodLevels: false };
    scene.document.assets3d[0].importSettings = settings;
    scene.document.nodes.triangle.spatial3d.animation = { clip: 0, loop: false };
    scene.document.nodes.camera.spatial3d.transform.position = { x: .5, y: .5, z: 5 };
    const folder = mkdtempSync(join(tmpdir(), "fogworks-skeletal-"));
    const game = async () => {
        const project = join(folder, "actor.vde"), content = JSON.stringify(scene);
        writeFileSync(project, content);
        writeFileSync(join(folder, "triangle.gltf"), JSON.stringify(json));
        writeFileSync(join(folder, "triangle.bin"), buffer);
        return externalizePackageStreams(await collectGamePackage(project, content, {
            cook: { target: "linux", optimize: true, maxTextureSize: 0, autoLod: true }
        }));
    };
    const { serialized, chunks } = await game().finally(() => rmSync(folder, { recursive: true, force: true }));
    const reader = createPackageReader(serialized, { async read(id) {
        return new Uint8Array(chunks.find(chunk => chunk.id === id)!.bytes);
    } });
    const runtime = new RuntimeProject();
    expect(await runtime.open(reader, reader.entryKey)).toBe(true);
    const doc = runtime.document!;
    expect(doc.assets3d![0].importSettings).toEqual({ skeletalLods: levels });
    const source = doc.nodes.get("triangle")!;
    for (const [id, z] of [["mid", -4], ["far", -14], ["distant", -30]] as const) {
        const copy = structuredClone(source);
        copy.id = id;
        copy.spatial3d!.transform.position.z = z;
        doc.nodes.set(id, copy);
        doc.rootNodeUuids.push(id);
    }
    const render = (h = 256) => buildFrame3D(doc, runtime.meshes, h, h, new Map(), 0);
    const frame = render();
    expect(frame.draws.map(d => d.skin!.palette.length / 16)).toEqual([4,2,1,1]);
    expect(frame.draws[2].skin).toBe(frame.draws[3].skin);
    expect(frame.draws[1].skin).not.toBe(frame.draws[0].skin);
    expect(pickCapture3D(captureFrame3D(frame, 256, 256), 120, 136)).toBe("triangle");
    expect(render(512).draws.map(d => d.skin!.palette.length / 16)).toEqual([4,4,2,1]);
    expect(render().draws.map(d => d.skin!.palette.length / 16)).toEqual([4,2,1,1]);
    const camera = doc.nodes.get("camera")!.spatial3d!;
    camera.camera = { kind: "orthographic", near: .1, far: 100, verticalSize: 8 };
    expect(render().draws.map(d => d.skin!.palette.length / 16)).toEqual([2,2,2,2]);
    source.spatial3d!.transform.scale.x = 2;
    expect(render().draws.map(d => d.skin!.palette.length / 16)).toEqual([4,2,2,2]);
    camera.camera.verticalSize = 20;
    expect(render().draws.map(d => d.skin!.palette.length / 16)).toEqual([2,1,1,1]);
    source.spatial3d!.transform.position.z = 4.95;
    expect(render().draws.map(d => d.skin!.palette.length / 16)).toEqual([4,1,1,1]);
}, 60000);
