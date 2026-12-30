/**
 * @module Asset3DImportWorkflowTest
 * @description Pins embedded and external-buffer glTF loading into the transient viewport cache.
 */

import { readFileSync } from "fs";
import { resolve } from "path";
import { loadAsset3D, rehydrateAssets3D, environment3DImportActions, loadEnvironment3D,
    rehydrateEnvironments3D } from "./Asset3DImportWorkflow";
import { asset3DImportActions } from "./Asset3DImportWorkflow";
import { createEmptyDocument } from "../core/document/Document";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { IDENTITY_TRANSFORM_3D, Spatial3D } from "../core/document/Spatial3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { serializeDocument, deserializeDocument } from "../core/document/Serializer";
import { solidLeaf3D } from "../core/geometry/SolidTree3D";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { TransactionAction } from "../core/actions/TransactionAction";

const fixture = readFileSync(resolve(__dirname, "../core/tests/fixtures/triangle.gltf"), "utf8");
const asBase64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("3D asset import workflow", () => {
    const hdrBase64 = () => Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"),
        Buffer.from([128, 64, 32, 129])]).toString("base64");
    test("authors asset, model and first camera atomically and undoes them together", () => {
        const doc = createEmptyDocument();
        let id = 0;
        const plan = asset3DImportActions(doc, "models/triangle.gltf", "Triangle", () => `3d-${++id}`);
        expect(plan.cameraId).toBe("3d-3");
        const dispatcher = new ActionDispatcher(doc);
        expect(dispatcher.dispatchAction(new TransactionAction(doc, "import-3d", plan.actions)).success).toBe(true);
        expect(dispatcher.getDocument().assets3d?.[0].id).toBe(plan.assetId);
        expect(dispatcher.getDocument().nodes.get(plan.modelId)?.spatial3d?.renderable?.meshAssetId).toBe(plan.assetId);
        expect(dispatcher.getDocument().nodes.get(plan.cameraId!)?.spatial3d?.camera?.kind).toBe("perspective");
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d).toBeUndefined();
        expect(dispatcher.getDocument().nodes.size).toBe(0);
    });

    test("folder import fits per-bone boxes in the existing project units in one undoable edit", () => {
        const doc = createEmptyDocument();
        doc.assets3d = [{ id:"existing", kind:"mesh", source:"actor.glb", importSettings:{ unitScale:2, upAxis:"Z" } }];
        const source = animatedTriangle();
        let id = 0;
        const plan = asset3DImportActions(doc,"actor.glb","Actor",() => "rig-" + ++id,[],
            { kind:"bones", sourceInstances:source.instances, motion:source.motion });
        const editor = new ActionDispatcher(doc);
        expect(editor.dispatchAction(new TransactionAction(doc,"import-3d",plan.actions)).success).toBe(true);
        const collider = editor.getDocument().nodes.get(plan.modelId)!.spatial3d!.collider;
        expect(collider).toMatchObject({ kind:"bones", bones:[{ joint:1,
            rest:[2,0,0,0, 0,0,-2,0, 0,2,0,0, 0,0,0,1], halfExtents:{x:.5,y:.5,z:.005}
        }] });
        editor.undo();
        expect(editor.getDocument().nodes.size).toBe(0);
    });

    test("authors stable glTF material records and assigns them to primitive slots", () => {
        const doc = createEmptyDocument();
        let id = 0;
        const plan = asset3DImportActions(doc, "models/triangle.gltf", "Triangle", () => `3d-${++id}`,
            [{ name: "Red" }, { name: "" }]);
        const dispatcher = new ActionDispatcher(doc);
        expect(dispatcher.dispatchAction(new TransactionAction(doc, "import-3d", plan.actions)).success).toBe(true);
        const current = dispatcher.getDocument();
        expect(plan.materialIds).toEqual(["3d-3", "3d-4"]);
        expect(current.assets3d?.slice(1)).toEqual([
            { id: "3d-3", kind: "material", source: "models/triangle.gltf#material-0", name: "Red" },
            { id: "3d-4", kind: "material", source: "models/triangle.gltf#material-1", name: "Material 2" }
        ]);
        expect(current.nodes.get(plan.modelId)?.spatial3d?.renderable?.materialAssetIds).toEqual(plan.materialIds);
    });

    test.each(["box", "convex", "compound"] as const)("import and %s collision are one edit including existing source units and axis settings", async kind => {
        const settings = { unitScale: 2, upAxis: "Z" as const };
        const doc = createEmptyDocument();
        doc.assets3d = [{ id: "existing", kind: "mesh", source: "triangle.gltf", importSettings: settings }];
        const reader = { read3DFile: async () => asBase64(fixture), read3DSidecar: async () => "" };
        const source = await loadAsset3D(reader, "folder", "triangle.gltf");
        const hydrated = await loadAsset3D(reader, "folder", "triangle.gltf", settings);
        let id = 0;
        const plan = asset3DImportActions(doc, "triangle.gltf", "Triangle", () => `model-${++id}`, source.materials,
            { kind, sourceInstances: source.mesh.instances });
        const dispatcher = new ActionDispatcher(doc);
        expect(dispatcher.dispatchAction(new TransactionAction(doc, "import-3d", plan.actions)).success).toBe(true);
        const model = () => dispatcher.getDocument().nodes.get(plan.modelId)?.spatial3d;
        expect(model()?.collider).toMatchObject({ kind, center: { x: 3, y: 6, z: -5 } });
        if (kind === "box") expect(model()?.collider).toMatchObject({ halfExtents: { x: 1, y: .01, z: 1 } });
        expect(model()?.collider).toEqual(fitMeshCollider3D(hydrated.mesh.instances, kind));
        expect(model()?.transform).toEqual(IDENTITY_TRANSFORM_3D);
        expect(source.mesh.instances[0].matrix.slice(12, 15)).toEqual([1, 2, 3]);
        const saved = serializeDocument(dispatcher.getDocument());
        expect(deserializeDocument(saved).nodes.get(plan.modelId)?.spatial3d?.collider).toEqual(model()?.collider);
        dispatcher.undo();
        expect(model()).toBeUndefined();
        expect(dispatcher.getDocument().assets3d).toHaveLength(1);
        dispatcher.redo();
        expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
        expect(() => asset3DImportActions(doc, "empty.gltf", "Empty", () => `model-${++id}`, [],
            { kind: "sphere", sourceInstances: [] })).toThrow(/triangles/);
        expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
    });

    test("authors and rehydrates a project-relative HDR environment without persisting pixels", async () => {
        const doc = createEmptyDocument(); let id = 0;
        const plan = environment3DImportActions(doc, "environment/studio.hdr", "Studio", () => `env-${++id}`);
        const dispatcher = new ActionDispatcher(doc);
        expect(dispatcher.dispatchAction(new TransactionAction(doc, "environment", plan.actions)).success).toBe(true);
        const current = dispatcher.getDocument();
        expect(current.assets3d).toEqual([{ id: plan.assetId, kind: "texture",
            source: "environment/studio.hdr", name: "Studio" }]);
        expect(current.nodes.get(plan.nodeId)?.spatial3d?.environment).toEqual({
            textureAssetId: plan.assetId, intensity: 1, rotationDegrees: 0 });
        expect(JSON.stringify(current)).not.toContain("128,64,32,129");
        expect((await loadEnvironment3D({ readEnvironmentFile: async () => hdrBase64() }, "folder", "studio.hdr"))
            .rgb[0]).toBe(1);
        const hydrated = await rehydrateEnvironments3D({ readProjectEnvironmentFile: async () => hdrBase64() },
            "scene.vde", current.assets3d ?? []);
        expect(hydrated.environments.get(plan.assetId)?.rgb[1]).toBe(0.5);
        expect(hydrated.failures).toEqual([]);
        const broken = await rehydrateEnvironments3D({ readProjectEnvironmentFile: async () => "AA==" },
            "scene.vde", current.assets3d ?? []);
        expect(broken.environments.size).toBe(0);
        expect(broken.failures[0]).toMatchObject({ assetId: plan.assetId, source: "environment/studio.hdr" });
    });

    test.each<[string, Omit<Spatial3D, "transform">]>([
        ["solid collision", { solidTree: solidLeaf3D("wall", { kind: "wall", width: 5, height: 3, depth: 1 }),
            blockoutCollision: true }],
        ["blockout", { blockout: { kind: "ramp", width: 3, height: 2, depth: 1 }, blockoutCollision: false }],
        ["animation", { renderable: { meshAssetId: "model" }, animation: { clip: 2, speed: 1.5, loop: false } }],
        ["composed sprite", { composition2d: { mode: "billboard", pixelsPerUnit: 24, lit: true } }]
    ])("replacing an HDR environment preserves %s on its node through undo and redo", (_, components) => {
        const doc = createEmptyDocument();
        const environment = { textureAssetId: "old", intensity: 0.6, rotationDegrees: 30 };
        const spatial3d = { transform: IDENTITY_TRANSFORM_3D, ...components, environment };
        doc.assets3d = [{ id: "old", kind: "texture", source: "old.hdr" },
            { id: "model", kind: "mesh", source: "triangle.gltf" }];
        doc.nodes.set("sky", { id: "sky", type: "core.rectangle", parent: null, children: [],
            geometry: { x: 0, y: 0, width: 5, height: 5 }, style: { fill: "none", opacity: 1 }, layout: {}, spatial3d });
        doc.rootNodeUuids.push("sky");
        const dispatcher = new ActionDispatcher(doc);
        const plan = environment3DImportActions(doc, "new.hdr", "New", () => "new");
        expect(plan.nodeId).toBe("sky");
        expect(dispatcher.dispatchAction(new TransactionAction(doc, "replace HDR", plan.actions)).success).toBe(true);
        const current = () => dispatcher.getDocument().nodes.get("sky")!.spatial3d;
        const expected = { ...spatial3d, environment: { ...environment, textureAssetId: "new" } };
        expect(current()).toEqual(expected);
        expect(environment.textureAssetId).toBe("old");
        dispatcher.undo();
        expect(current()).toEqual(spatial3d);
        dispatcher.redo();
        expect(current()).toEqual(expected);
    });

    test("one HDR read per exact source in a load, with errors attributed to every id", async () => {
        const readProjectEnvironmentFile = jest.fn(async (_project: string, source: string) =>
            source === "bad.hdr" ? "AA==" : hdrBase64());
        const assets = ["sky.hdr", "bad.hdr", "sky.hdr", "sky.HDR", "bad.hdr", "skip.png"]
            .map((source, index) => ({ kind: "texture" as const, id: String(index), source }));
        const { environments, failures } = await rehydrateEnvironments3D({ readProjectEnvironmentFile }, "a.vde", assets);
        expect(readProjectEnvironmentFile.mock.calls).toEqual([
            ["a.vde", "sky.hdr"], ["a.vde", "bad.hdr"], ["a.vde", "sky.HDR"]
        ]);
        expect([...environments.keys()]).toEqual(["0", "2", "3"]);
        expect(environments.get("0")).toBe(environments.get("2"));
        expect(failures.map(f => f.assetId)).toEqual(["1", "4"]);
        const again = await rehydrateEnvironments3D({ readProjectEnvironmentFile }, "b.vde", assets);
        expect(readProjectEnvironmentFile).toHaveBeenCalledTimes(6);
        expect(again.environments.get("0")).not.toBe(environments.get("0"));
    });

    test("one mesh decode per source includes its sidecars and retries failed reads on the next load", async () => {
        const model = JSON.parse(fixture);
        const buffer = model.buffers[0].uri.split(",")[1];
        model.buffers[0].uri = "mesh.bin";
        const reader = {
            readProject3DFile: jest.fn(async (_project: string, _source: string) => asBase64(JSON.stringify(model)))
                .mockRejectedValueOnce("unavailable"),
            readProject3DSidecar: jest.fn(async () => buffer)
        };
        const assets = ["a.gltf", "b.gltf", "a.gltf", "b.gltf"]
            .map((source, index) => ({ kind: "mesh" as const, id: String(index), source }));
        const { meshes, failures } = await rehydrateAssets3D(reader, "scene.vde", assets);
        expect(reader.readProject3DFile.mock.calls).toEqual([["scene.vde", "a.gltf"], ["scene.vde", "b.gltf"]]);
        expect(reader.readProject3DSidecar).toHaveBeenCalledTimes(1);
        expect(reader.readProject3DSidecar).toHaveBeenCalledWith("scene.vde", "b.gltf", "mesh.bin");
        expect(failures.map(f => [f.assetId, f.error.message])).toEqual([["0", "unavailable"], ["2", "unavailable"]]);
        expect([...meshes.keys()]).toEqual(["1", "3"]);
        expect(meshes.get("1")).toBe(meshes.get("3"));
        const restored = await rehydrateAssets3D(reader, "scene.vde", assets);
        expect(restored.failures).toEqual([]);
        expect([...restored.meshes.keys()]).toEqual(["0", "1", "2", "3"]);
        expect(restored.meshes.get("1")).not.toBe(meshes.get("1"));
        expect(restored.meshes.get("0")).not.toBe(restored.meshes.get("1"));
        expect(reader.readProject3DSidecar).toHaveBeenCalledTimes(3);
    });

    test("reuses an existing authored camera", () => {
        const doc = createEmptyDocument();
        let id = 0;
        const first = asset3DImportActions(doc, "a.gltf", "A", () => `first-${++id}`);
        const dispatcher = new ActionDispatcher(doc);
        dispatcher.dispatchAction(new TransactionAction(doc, "first", first.actions));
        const current = dispatcher.getDocument();
        const second = asset3DImportActions(current, "b.glb", "B", () => `second-${++id}`);
        expect(second.cameraId).toBeNull();
        expect(second.actions).toHaveLength(3);
    });

    test("loads the owned embedded-buffer glTF without requesting a sidecar", async () => {
        const sidecar = jest.fn();
        const loaded = await loadAsset3D({
            read3DFile: async () => asBase64(fixture),
            read3DSidecar: sidecar
        }, "chosen", "triangle.gltf");
        expect(sidecar).not.toHaveBeenCalled();
        expect(loaded.mesh.instances).toHaveLength(1);
        expect(Array.from(loaded.mesh.instances[0].primitive.indices)).toEqual([0, 1, 2]);
        expect(loaded.mesh.materialColors?.[0]).toEqual([1, 1, 1, 1]);
        expect(loaded.mesh.materialUnlit?.[0]).toBe(false);
        expect(loaded.mesh.materials?.[0]).toMatchObject({ metallic: 0, roughness: 1,
            emissive: [0, 0, 0], baseColorTexture: null, metallicRoughnessTexture: null, doubleSided: false });
        expect(loaded.materials).toEqual([{ name: "White" }]);
    });

    test("resolves embedded and confined sidecar base-color textures into transient data URLs", async () => {
        const embedded = JSON.parse(fixture);
        embedded.images = [{ uri: "data:image/png;base64,AQID" }];
        embedded.textures = [{ source: 0 }];
        embedded.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
        embedded.materials[0].pbrMetallicRoughness.metallicRoughnessTexture = { index: 0 };
        embedded.materials[0].normalTexture = { index: 0, scale: 0.4 };
        embedded.materials[0].emissiveTexture = { index: 0 };
        embedded.materials[0].alphaMode = "MASK";
        embedded.materials[0].alphaCutoff = 0.25;
        embedded.samplers = [{ magFilter: 9728, wrapS: 33071 }];
        embedded.textures[0].sampler = 0;
        embedded.materials[0].pbrMetallicRoughness.baseColorTexture.extensions = {
            KHR_texture_transform: { offset: [0.2, 0.3], scale: [2, 2] }
        };
        const loadedEmbedded = await loadAsset3D({
            read3DFile: async () => asBase64(JSON.stringify(embedded)), read3DSidecar: jest.fn()
        }, "chosen", "triangle.gltf");
        expect(loadedEmbedded.mesh.materials?.[0].baseColorTexture).toBe("data:image/png;base64,AQID");
        expect(loadedEmbedded.mesh.materials?.[0].metallicRoughnessTexture).toBe("data:image/png;base64,AQID");
        expect(loadedEmbedded.mesh.materials?.[0]).toMatchObject({
            normalTexture: "data:image/png;base64,AQID", normalScale: 0.4,
            emissiveTexture: "data:image/png;base64,AQID", alphaMode: "MASK", alphaCutoff: 0.25,
            baseColorTextureInfo: { sampler: { magFilter: 9728, wrapS: 33071 },
                transform: { offset: [0.2, 0.3], scale: [2, 2] } }
        });

        embedded.images = [{ uri: "albedo.jpg" }];
        const sidecar = jest.fn(async () => "BAUG");
        const loadedExternal = await loadAsset3D({
            read3DFile: async () => asBase64(JSON.stringify(embedded)), read3DSidecar: sidecar
        }, "chosen", "models/triangle.gltf");
        expect(sidecar).toHaveBeenCalledTimes(1);
        expect(sidecar).toHaveBeenCalledWith("chosen", "models/triangle.gltf", "albedo.jpg");
        expect(loadedExternal.mesh.materials?.[0].baseColorTexture).toBe("data:image/jpeg;base64,BAUG");
    });

    test("an embedded texture reads only its byte range across the base64 chunk boundary", async () => {
        const json = JSON.parse(fixture);
        const image = Buffer.alloc(32771, 0xfa);
        image[0] = 0xff;
        image[1] = 0xd8;
        image[2] = 0xff;
        const vertices = Buffer.from(json.buffers[0].uri.split(",")[1], "base64");
        const payload = Buffer.concat([vertices, Buffer.alloc(2), image, Buffer.alloc(3)]);
        json.buffers = [{ uri: "mesh.bin", byteLength: payload.byteLength }];
        const bufferView = json.bufferViews.length;
        json.bufferViews.push({ buffer: 0, byteOffset: vertices.length + 2, byteLength: image.length });
        json.images = [{ bufferView }];
        json.textures = [{ source: 0 }];
        json.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
        const sidecar = jest.fn(async () => payload.toString("base64"));
        const result = await loadAsset3D({
            read3DFile: async () => asBase64(JSON.stringify(json)), read3DSidecar: sidecar
        }, "chosen", "model.gltf");
        expect(sidecar).toHaveBeenCalledTimes(1);
        expect(result.mesh.materials?.[0].baseColorTexture).toBe("data:image/jpeg;base64," + image.toString("base64"));
    });

    test("invalid base64 cannot silently load as a shorter valid model", async () => {
        await expect(loadAsset3D({ read3DFile: async () => asBase64(fixture) + "!", read3DSidecar: jest.fn() },
            "chosen", "model.gltf")).rejects.toThrow();
    });

    test("resolves an external buffer through the confined sidecar channel", async () => {
        const json = JSON.parse(fixture);
        const uri = json.buffers[0].uri as string;
        const payload = uri.slice(uri.indexOf(",") + 1);
        json.buffers[0].uri = "mesh.bin";
        const sidecar = jest.fn(async () => payload);
        const loaded = await loadAsset3D({
            read3DFile: async () => asBase64(JSON.stringify(json)),
            read3DSidecar: sidecar
        }, "chosen", "models/triangle.gltf");
        expect(sidecar).toHaveBeenCalledWith("chosen", "models/triangle.gltf", "mesh.bin");
        expect(loaded.mesh.instances[0].matrix.slice(12, 15)).toEqual([1, 2, 3]);
    });

    test("reports malformed JSON without attempting a buffer read", async () => {
        const sidecar = jest.fn();
        await expect(loadAsset3D({ read3DFile: async () => asBase64("{"), read3DSidecar: sidecar },
            "chosen", "broken.gltf")).rejects.toThrow(/Invalid glTF JSON/);
        expect(sidecar).not.toHaveBeenCalled();
    });

    test("rehydrates persisted mesh ids from project-relative sources", async () => {
        const read = jest.fn(async () => asBase64(fixture));
        const sidecar = jest.fn();
        const result = await rehydrateAssets3D({
            readProject3DFile: read,
            readProject3DSidecar: sidecar
        }, "C:\\project\\scene.vde", [
            { id: "mesh-1", kind: "mesh", source: "models/triangle.gltf" },
            { id: "material-1", kind: "material", source: "materials/white.json" }
        ]);
        expect(read).toHaveBeenCalledWith("C:\\project\\scene.vde", "models/triangle.gltf");
        expect(sidecar).not.toHaveBeenCalled();
        expect(result.meshes.get("mesh-1")?.instances).toHaveLength(1);
        expect(result.meshes.has("material-1")).toBe(false);
        expect(result.failures).toEqual([]);
    });

    test("one missing persisted mesh does not prevent the others from rehydrating", async () => {
        const result = await rehydrateAssets3D({
            readProject3DFile: async (_project, source) => {
                if (source === "missing.glb") throw new Error("ENOENT");
                return asBase64(fixture);
            },
            readProject3DSidecar: jest.fn()
        }, "C:\\project\\scene.vde", [
            { id: "missing", kind: "mesh", source: "missing.glb" },
            { id: "present", kind: "mesh", source: "triangle.gltf" }
        ]);
        expect(result.meshes.has("present")).toBe(true);
        expect(result.meshes.has("missing")).toBe(false);
        expect(result.failures).toHaveLength(1);
        expect(result.failures[0]).toMatchObject({ assetId: "missing", source: "missing.glb" });
    });
});

test("another folder import of the same source inherits the current settings for its new asset ID", () => {
    const doc = createEmptyDocument();
    let count = 0;
    const id = () => "new-" + ++count;
    const mesh = { unitScale: 2 }, sky = { exposureEV: 1 };
    doc.assets3d = [{ id: "model", kind: "mesh", source: "vase.glb", importSettings: mesh },
        { id: "sun", kind: "texture", source: "sun.hdr", importSettings: sky }];
    const dispatcher = new ActionDispatcher(doc);
    const model = asset3DImportActions(doc, "vase.glb", "Vase", id);
    expect(model.importSettings).toEqual(mesh);
    expect(dispatcher.dispatchAction(new TransactionAction(doc, "repeat import", model.actions)).success).toBe(true);
    const environment = environment3DImportActions(dispatcher.getDocument(), "sun.hdr", "Sun", id);
    expect(environment.importSettings).toEqual(sky);
    expect(dispatcher.dispatchAction(new TransactionAction(doc, "repeat import", environment.actions)).success).toBe(true);
    expect(dispatcher.getDocument().assets3d?.map(record => record.importSettings)).toEqual([mesh, sky, mesh, sky]);
});
