/**
 * @module AssetImportSettings.test
 * @description Model and HDR settings through validation, animation, skinning and standalone package hydration.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createEmptyDocument } from "../core/document/Document";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import {
    Asset3D, AssetImportSettings, assets3DError, IDENTITY_TRANSFORM_3D, importSettingsKey
} from "../core/document/Spatial3D";
import { SetAssets3DAction } from "../core/actions/SetAssets3DAction";
import { SetSpatial3DAction } from "../core/actions/SetSpatial3DAction";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { sampleGltfMotion } from "../core/import/GltfMotion";
import { loadAsset3D, loadEnvironment3D, rehydrateAssets3D, rehydrateEnvironments3D } from "./Asset3DLoader";
import { RuntimeProject } from "./RuntimeProject";
import { createPackageReader } from "./GamePackage";
import { collectGamePackage } from "../electron/GamePackageExport";
import { buildFrame3D } from "../renderer/Scene3D";

const hdr = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 3\n"),
    Buffer.from([128, 0, 0, 129, 0, 64, 0, 129, 0, 0, 32, 129])]);
const baseModel: Asset3D = { id: "signal", source: "signal.gltf", kind: "mesh" };
const baseSky: Asset3D = { id: "sky", source: "sky.hdr", kind: "texture" };
const conversion = { unitScale: 2, upAxis: "Z" as const };
const lighting = { exposureEV: 1, flipHorizontal: true };
const meshBytes = readFileSync(join(__dirname, "../core/tests/fixtures/triangle.gltf"));

function animation(skinned: boolean) {
    const { json, buffer } = animatedTriangle(skinned);
    json.buffers![0].uri = "data:application/octet-stream;base64," + Buffer.from(buffer).toString("base64");
    return { read3DFile: async () => Buffer.from(JSON.stringify(json)).toString("base64"), read3DSidecar: jest.fn() };
}

test("default settings compare equal across aliases, incompatible and unknown settings fail load and edit", () => {
    const doc = createEmptyDocument();
    doc.assets3d = [baseModel, { ...baseModel, id: "copy", importSettings: { upAxis: "Y", animations: true, unitScale: 1 } }];
    expect(assets3DError(doc.assets3d)).toBeNull();
    expect(importSettingsKey()).toEqual(importSettingsKey(doc.assets3d[1].importSettings));
    const alias = { ...baseModel, id: "copy", importSettings: conversion };
    expect(assets3DError([baseModel, alias])).toMatch(/same import settings/);
    for (const asset of [
        ...[null, [], { unitScale: -1 }, { unitScale: 0 }, { unitScale: 10001 }, { upAxis: "X" },
            { animations: 0 }, { foo: {} }, lighting].map(importSettings => ({ ...baseModel, importSettings })),
        ...[{ unitScale: 1 }, { flipHorizontal: 1 }, { exposureEV: 16.1 }, { exposureEV: -17 }]
            .map(importSettings => ({ ...baseSky, importSettings })),
        { ...baseModel, kind: "material", importSettings: conversion },
        { ...baseSky, source: "foo.png", importSettings: lighting }
    ]) {
        const assets = [asset] as Asset3D[];
        expect(new SetAssets3DAction(doc, assets).validate()).toBe(false);
        expect(() => deserializeDocument(serializeDocument({ ...doc, assets3d: assets }))).toThrow(/assets3d/);
    }
    expect(assets3DError([{ ...baseSky, importSettings: { exposureEV: Number.NaN } }])).toBeTruthy();
    expect(assets3DError([{ ...baseModel, importSettings: { unitScale: Infinity } }])).toBeTruthy();
});

test("model detail overrides survive save and reject invalid recipes and conflicting aliases", () => {
    const doc = createEmptyDocument();
    const near = { ratio: 60, pixels: 220, error: 0.01 }, far = { ratio: 25, error: 0.05, pixels: 75 };
    const settings = { meshRatio: 100 as const, lodLevels: [near, far] };
    doc.assets3d = [{ ...baseModel, importSettings: settings },
        { ...baseModel, id: "duplicate", importSettings: { lodLevels: [{ error: 0.01, pixels: 220, ratio: 60 }, far], meshRatio: 100 } },
        { ...baseModel, id: "hero", source: "hero.glb", importSettings: { lodLevels: false } }];
    expect(assets3DError(doc.assets3d)).toBeNull();
    expect(deserializeDocument(serializeDocument(doc)).assets3d).toEqual(doc.assets3d);
    expect(importSettingsKey(doc.assets3d[0].importSettings)).toEqual(importSettingsKey(doc.assets3d[1].importSettings));
    expect(importSettingsKey({ meshRatio: 100 })).not.toBe(importSettingsKey());
    expect(importSettingsKey({ lodLevels: false })).not.toBe(importSettingsKey());
    expect(assets3DError([baseModel, doc.assets3d[1]])).toMatch(/same import settings/);
    for (const importSettings of [
        { meshRatio: "100" }, { meshRatio: 95 }, { meshRatio: null },
        ...[null, true, [], [far, near], [{ ...near, pixels: 0 }], [near, far, far],
            [near, { ...far, error: 0 }], [{ ...near, unknown: true }]].map(lodLevels => ({ lodLevels }))
    ]) {
        const assets = [{ ...baseModel, importSettings }] as Asset3D[];
        expect(new SetAssets3DAction(doc, assets).validate()).toBe(false);
        expect(() => deserializeDocument(serializeDocument({ ...doc, assets3d: assets }))).toThrow(/assets3d/);
    }
    expect(assets3DError([{ ...baseSky, importSettings: settings }])).toMatch(/HDR/);
});

test("the document and both edit paths guard animation bindings when import clips are disabled", () => {
    const doc = gameplayFixture();
    const spatial = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: baseModel.id }, animation: { clip: 0 } };
    const assets = [{ ...baseModel, importSettings: { animations: false } }];
    doc.assets3d = assets;
    expect(new SetSpatial3DAction(doc, "lever", spatial).validate()).toBe(false);
    doc.nodes.get("lever")!.spatial3d = spatial;
    expect(new SetAssets3DAction(doc, assets).validate()).toBe(false);
    expect(() => deserializeDocument(serializeDocument(doc))).toThrow(/Import animations/);
    doc.assets3d = [baseModel];
    expect(new SetSpatial3DAction(doc, "lever", spatial).validate()).toBe(true);
});

test("animated source translations and authored matrix offsets use the imported axis and scale once", async () => {
    const { mesh } = await loadAsset3D(animation(false), "folder", baseModel.source, conversion);
    const motion = mesh.motion!;
    const moved = sampleGltfMotion(motion, mesh.instances, 0.5, { clip: 1 })[0];
    expect(moved.matrix.slice(12, 15)).toEqual([0, 0, -2]);
    expect(moved.matrix[0]).toBe(2);
    const mixed = sampleGltfMotion(motion, mesh.instances, 0.5, { clip: 0, secondaryClip: 1, blend: .5 })[0];
    expect(mixed.matrix.slice(12, 15)).toEqual([1, 0, -1]);
    const bind = await loadAsset3D(animation(false), "folder", baseModel.source, { ...conversion, animations: false });
    expect(bind.mesh.motion).toBeUndefined();
    expect(bind.mesh.instances[0].matrix).toEqual(mesh.instances[0].matrix);
});

test("unit conversion transforms a skinned source outside its CPU vertices and GPU palette", async () => {
    const source = animation(true);
    const original = (await loadAsset3D(source, "folder", baseModel.source)).mesh;
    for (const settings of [conversion, { unitScale: .0001 }]) {
        const imported = (await loadAsset3D(source, "folder", baseModel.source, settings)).mesh;
        for (const mode of ["gpu", "cpu"] as const) {
            const sample = (mesh: typeof original) => sampleGltfMotion(mesh.motion!, mesh.instances, .5, { clip: 1 }, mode)[0];
            const base = sample(original), scaled = sample(imported);
            expect(scaled.matrix[0]).toBe(settings.unitScale);
            expect(scaled.primitive.positions).toEqual(base.primitive.positions);
            expect(scaled.skin?.palette).toEqual(base.skin?.palette);
        }
    }
    const bind = (await loadAsset3D(source, "folder", baseModel.source, { animations: false })).mesh;
    expect(bind.motion?.clips).toEqual([]);
    expect(bind.motion?.skins.length).toBe(1);
});

test("aliases share converted data and source clipping or HDR overflow cannot yield invalid previews", async () => {
    const readProject3DFile = jest.fn(async () => meshBytes.toString("base64"));
    const readProjectEnvironmentFile = jest.fn(async () => hdr.toString("base64"));
    const model = { ...baseModel, importSettings: conversion }, sky = { ...baseSky, importSettings: lighting };
    const { meshes, failures } = await rehydrateAssets3D({ readProject3DFile, readProject3DSidecar: jest.fn() }, "test",
        [model, { ...model, id: "copy" }, { ...baseModel, id: "conflict" }]);
    expect(failures.map(f => f.assetId)).toEqual(["conflict"]);
    expect(meshes.get(model.id)).toBe(meshes.get("copy"));
    expect(readProject3DFile).toHaveBeenCalledTimes(1);
    const { environments } = await rehydrateEnvironments3D({ readProjectEnvironmentFile }, "test", [sky, { ...sky, id: "copy" }]);
    expect(environments.get(sky.id)).toBe(environments.get("copy"));
    expect(Array.from(environments.get(sky.id)!.rgb)).toEqual([0, 0, .5, 0, 1, 0, 2, 0, 0]);
    expect(readProjectEnvironmentFile).toHaveBeenCalledTimes(1);
    const bright = Buffer.from(hdr);
    bright[bright.length - 1] = 255;
    await expect(loadEnvironment3D({ readEnvironmentFile: async () => bright.toString("base64") }, ".", "over.hdr",
        { exposureEV: 16 })).rejects.toThrow(/brightness/);
});

test("an exported player applies saved settings after the source directory has gone, preserving the actor placement", async () => {
    const doc = gameplayFixture();
    const model: AssetImportSettings = { ...conversion, animations: false };
    doc.assets3d = [{ ...baseModel, importSettings: model }, { ...baseSky, importSettings: lighting }];
    const lever = doc.nodes.get("lever")!.spatial3d!;
    lever.renderable = { meshAssetId: baseModel.id };
    lever.environment = { textureAssetId: baseSky.id, rotationDegrees: 0, intensity: 1 };
    lever.transform.position = { x: 50, y: 10, z: 8 };
    const root = mkdtempSync(join(tmpdir(), "fogworks-settings-"));
    let serialized: string;
    try {
        const scene = join(root, "test.vde"), content = serializeDocument(doc);
        writeFileSync(scene, content);
        writeFileSync(join(root, baseModel.source), meshBytes);
        writeFileSync(join(root, baseSky.source), hdr);
        serialized = await collectGamePackage(scene, content);
    } finally { rmSync(root, { recursive: true, force: true }); }
    const reader = createPackageReader(serialized), runtime = new RuntimeProject();
    expect(await runtime.open(reader, reader.entryKey)).toBe(true);
    expect(runtime.document!.assets3d).toEqual(doc.assets3d);
    expect(Array.from(runtime.environments.get(baseSky.id)!.rgb)).toEqual([0, 0, .5, 0, 1, 0, 2, 0, 0]);
    const frame = buildFrame3D(runtime.document!, runtime.meshes, 400, 300, runtime.environments);
    expect(frame.draws.find(d => d.nodeId === "lever")?.model.slice(12, 15)).toEqual([52, 16, 4]);
    expect(runtime.document!.nodes.get("lever")!.spatial3d!.transform.position).toEqual({ x: 50, y: 10, z: 8 });
});
