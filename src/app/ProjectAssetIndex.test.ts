/**
 * @module ProjectAssetIndexTest
 * @description Dependencies of prefabs, indirect material users, placements and source validation.
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { TransactionAction } from "../core/actions/TransactionAction";
import { createEmptyDocument } from "../core/document/Document";
import { Node } from "../core/document/Node";
import { IDENTITY_TRANSFORM_3D } from "../core/document/Spatial3D";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_GET_UP } from "../core/geometry/BoneCollision3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { meshPlacementActions, prepareAssetReload, projectAssetIndex, unusedAssetIds } from "./ProjectAssetIndex";

const fixture = readFileSync(resolve(__dirname, "../core/tests/fixtures/triangle.gltf"), "utf8");
const hdr = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"),
    Buffer.from([128, 64, 32, 129])]).toString("base64");
const project = "/game/project.vde";
const readers = () => ({
    project3DSource: jest.fn().mockResolvedValue("models/new.gltf"),
    projectEnvironmentSource: jest.fn().mockResolvedValue("sky/new.hdr"),
    readProject3DFile: jest.fn().mockResolvedValue(Buffer.from(fixture).toString("base64")),
    readProject3DSidecar: jest.fn().mockRejectedValue(new Error("Missing sidecar.")),
    readProjectEnvironmentFile: jest.fn().mockResolvedValue(hdr)
});

function node(id: string): Node {
    return { id, name: id, type: "core.rectangle", children: [], layout: {},
        style: { fill: "none", opacity: 1 }, geometry: { x: 0, y: 0, width: 1, height: 1 } };
}

function catalog() {
    const doc = createEmptyDocument();
    doc.assets3d = [
        { id: "lamp", kind: "mesh", source: "lamp.gltf", name: "Lamp" },
        { id: "lamp-copy", kind: "mesh", source: "lamp.gltf" },
        { id: "paint", kind: "material", source: "lamp.gltf#material-0", name: "Red paint" },
        { id: "crate", kind: "mesh", source: "crate.glb" },
        { id: "sky", kind: "texture", source: "night.HDR" }
    ];
    return doc;
}

it("protects indirect material donors, hidden nodes and detached prefabs while keeping template ids unselectable", () => {
    const doc = catalog();
    const crate = node("box");
    crate.hidden = true;
    crate.spatial3d = { transform: IDENTITY_TRANSFORM_3D,
        renderable: { meshAssetId: "crate", materialAssetIds: ["paint", "paint"] } };
    doc.prefabs = [{ name: "Cargo", id: "prefab", rootId: crate.id, nodes: [crate], instances: [] }];
    const rows = projectAssetIndex(doc, new Map([["lamp", "Could not open lamp.gltf"]]));
    expect(unusedAssetIds(rows)).toEqual(new Set(["sky"]));
    for (const row of rows.slice(0, 4)) expect(row.owners).toEqual([{ label: "Prefab · Cargo / box" }]);
    expect(rows[2]).toMatchObject({ donorId: "lamp", error: "Could not open lamp.gltf" });

    doc.nodes.set("box", { ...crate, spatial3d: { ...crate.spatial3d,
        environment: { intensity: 1, rotationDegrees: 0, textureAssetId: "sky" } } });
    const withLive = projectAssetIndex(doc, undefined, new Set(["lamp"]));
    expect(unusedAssetIds(withLive)).toEqual(new Set());
    expect(withLive[2].owners).toHaveLength(2);
    expect(withLive[2].owners[0].nodeId).toBe("box");
    expect(withLive[2].cached).toBe(true);
});

it("exposes missing and wrong-kind references without deleting mismatched records", () => {
    const doc = catalog();
    doc.nodes.set("door", { ...node("door"), spatial3d: { transform: IDENTITY_TRANSFORM_3D,
        renderable: { meshAssetId: "sky", materialAssetIds: ["rust", "rust"] } } });
    const rows = projectAssetIndex(doc);
    const broken = rows.filter(row => row.brokenReference);
    expect(broken.map(row => row.kind)).toEqual(["mesh", "material"]);
    expect(broken[0].error).toContain("belongs to a texture");
    expect(broken[1].error).toContain("Missing material");
    expect(broken[1].owners).toEqual([{ label: "door", nodeId: "door" }]);
    expect(unusedAssetIds(rows).has("sky")).toBe(false);
});

it("deduplicates image uses across states, overrides, frames, channels, prefab nodes and tilesets", () => {
    const doc = createEmptyDocument();
    const src = "data:image/png;base64,AA==";
    doc.nodes.set("icon", { ...node("icon"), type: "core.image", src, states: { hover: { src } },
        track: [{ frame: 1, values: { src } }], channels: { idle: [{ frame: 0, values: { src: "idle.png" } }] } });
    doc.prefabs = [{ id: "ui", name: "UI", rootId: "menu",
        nodes: [{ ...node("menu"), overrides: { icon: { src } } }], instances: [] }];
    doc.tilesets = [{ id: "t", name: "T", src: null, sheet: null, tiles: [{ id: 0, src }], offsetX: 0, offsetY: 0 }];
    const rows = projectAssetIndex(doc);
    expect(rows).toHaveLength(2);
    expect(rows[0].owners).toEqual([
        { label: "icon", nodeId: "icon" }, { label: "Prefab · UI / menu" }, { label: "Tileset · T" }
    ]);
    expect(rows[1].source).toBe("idle.png");
});

it("places an existing model with its material bindings and only one first camera without duplicating records", () => {
    const doc = catalog(), before = doc.assets3d;
    let count = 0;
    const next = () => `instance-${++count}`;
    const dispatcher = new ActionDispatcher(doc);
    const first = meshPlacementActions(doc, "lamp", next);
    expect(dispatcher.dispatchAction(new TransactionAction(doc, "Place", first.actions)).success).toBe(true);
    expect(doc.assets3d).toBe(before);
    expect(doc.nodes.get(first.modelId)?.spatial3d?.renderable).toEqual({ meshAssetId: "lamp", materialAssetIds: ["paint"] });
    expect(doc.nodes.get(first.cameraId!)?.spatial3d?.camera).toBeDefined();
    expect(meshPlacementActions(doc, "lamp-copy", next).cameraId).toBeNull();
    expect(() => meshPlacementActions(doc, "paint", next)).toThrow("mesh");
    dispatcher.undo();
    expect(dispatcher.getDocument().nodes.size).toBe(0);
});

it("decodes through project readers once for all model aliases and moves their material slots together", async () => {
    const doc = catalog(), api = readers();
    const result = await prepareAssetReload(doc, "lamp", api, project, "/game/models/new.gltf");
    expect(api.project3DSource).toHaveBeenCalledWith(project, "/game/models/new.gltf");
    expect(api.readProject3DFile).toHaveBeenCalledTimes(1);
    expect(api.readProject3DFile).toHaveBeenCalledWith(project, "models/new.gltf");
    expect(result.assets?.slice(0, 3)).toEqual([
        { id: "lamp", kind: "mesh", name: "Lamp", source: "models/new.gltf" },
        { id: "lamp-copy", kind: "mesh", source: "models/new.gltf" },
        { id: "paint", kind: "material", name: "Red paint", source: "models/new.gltf#material-0" }
    ]);
    expect(result.assets?.slice(3)).toEqual(doc.assets3d?.slice(3));
    expect(result.reload).toMatchObject({ kind: "mesh", ids: ["lamp", "lamp-copy"], source: "models/new.gltf" });
    expect(doc.assets3d![0].source).toBe("lamp.gltf");
    expect((await prepareAssetReload(doc, "lamp", api, project)).assets).toBeUndefined();
    expect(api.project3DSource).toHaveBeenCalledTimes(1);
});

it("relinks HDR environments with validated project-relative paths", async () => {
    const doc = catalog(), api = readers();
    const result = await prepareAssetReload(doc, "sky", api, project, "/game/sky/new.hdr");
    expect(api.projectEnvironmentSource).toHaveBeenCalledWith(project, "/game/sky/new.hdr");
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledWith(project, "sky/new.hdr");
    expect(result.assets![4]).toEqual({ id: "sky", kind: "texture", source: "sky/new.hdr" });
    expect(result.reload).toMatchObject({ kind: "texture", ids: ["sky"], image: { width: 1, height: 1 } });
});

it("refuses invalid paths, group collisions, missing sidecars and insufficient material slots or animation clips", async () => {
    const doc = catalog(), api = readers();
    const relink = () => prepareAssetReload(doc, "lamp", api, project, "/replacement.gltf");
    api.project3DSource.mockResolvedValueOnce("../outside.gltf").mockResolvedValueOnce("crate.glb");
    await expect(relink()).rejects.toThrow("project-relative");
    await expect(relink()).rejects.toThrow("different asset");
    expect(api.readProject3DFile).not.toHaveBeenCalled();
    const model = JSON.parse(fixture);
    model.buffers[0].uri = "missing.bin";
    api.readProject3DFile.mockResolvedValueOnce(Buffer.from(JSON.stringify(model)).toString("base64"));
    await expect(relink()).rejects.toThrow("Missing sidecar");
    expect(api.readProject3DSidecar).toHaveBeenCalledWith(project, "models/new.gltf", "missing.bin");
    doc.assets3d![2].source = "lamp.gltf#material-1";
    await expect(relink()).rejects.toThrow("Red paint");
    doc.assets3d![2].source = "lamp.gltf#material-0";
    const light = node("light");
    light.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "lamp-copy" }, animation: { clip: 0 } };
    doc.prefabs = [{ name: "Camp", id: "camp", nodes: [light], rootId: light.id, instances: [] }];
    await expect(relink()).rejects.toThrow("animation clip used by light");
    expect(doc.assets3d).toEqual(catalog().assets3d);
});

it("changes all source aliases in one settings plan, preserving materials through relink and reset", async () => {
    const doc = catalog(), api = readers();
    const options = { unitScale: .01, upAxis: "Z" as const };
    const update = await prepareAssetReload(doc, "lamp-copy", api, project, undefined, { ...options, animations: true });
    expect(update.assets?.slice(0, 2).map(record => record.importSettings)).toEqual([options, options]);
    expect(update.assets?.slice(2)).toEqual(doc.assets3d?.slice(2));
    expect(update.reload).toMatchObject({ kind: "mesh", importSettings: options, ids: ["lamp", "lamp-copy"] });
    if (update.reload.kind !== "mesh") throw new Error("Expected model.");
    expect(update.reload.mesh.instances[0].matrix.slice(12, 15)).toEqual([.01, .03, -.02]);
    expect(doc.assets3d![0].importSettings).toBeUndefined();
    doc.assets3d = update.assets;
    const relinked = await prepareAssetReload(doc, "lamp", api, project, "/game/models/new.gltf");
    expect(relinked.assets?.[1]).toMatchObject({ source: "models/new.gltf", importSettings: options });
    expect(relinked.reload).toMatchObject({ source: "models/new.gltf", importSettings: options });
    const reset = await prepareAssetReload(doc, "lamp-copy", api, project, undefined, {});
    expect(reset.assets).toEqual(catalog().assets3d);
    expect(reset.reload).not.toHaveProperty("importSettings");
});

it("refuses invalid settings and disabled clips used by unplaced prefab owners before reading", async () => {
    const doc = catalog(), api = readers();
    const light = node("light");
    light.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "lamp-copy" }, animation: { clip: 0 } };
    doc.prefabs = [{ id: "fixture", name: "Lamp fixture", rootId: light.id, nodes: [light], instances: [] }];
    await expect(prepareAssetReload(doc, "lamp", api, project, undefined, { unitScale: -1 })).rejects.toThrow(/scale/);
    await expect(prepareAssetReload(doc, "lamp", api, project, undefined, { animations: false })).rejects.toThrow(/Lamp fixture/);
    expect(api.readProject3DFile).not.toHaveBeenCalled();
    expect(doc.assets3d).toEqual(catalog().assets3d);
});

it("protects get-up clips on an unplaced prefab when relinking or reimporting an alias", async () => {
    const doc = catalog(), api = readers(), actor = node("actor");
    doc.assets3d = doc.assets3d!.slice(0, 2);
    const { json, buffer, instances, motion } = animatedTriangle();
    json.buffers![0].uri = "rig.bin";
    api.readProject3DFile.mockResolvedValue(Buffer.from(JSON.stringify(json)).toString("base64"));
    api.readProject3DSidecar.mockResolvedValue(Buffer.from(buffer).toString("base64"));
    const collider = fitMeshCollider3D(instances, "bones", 0, undefined, undefined, motion);
    if (collider.kind !== "bones") throw new Error("Missing bone boxes.");
    collider.ragdoll = { ...DEFAULT_RAGDOLL, getUp: { ...DEFAULT_RAGDOLL_GET_UP, clip: 0, faceDownClip: 1 } };
    actor.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "lamp-copy" }, collider };
    doc.prefabs = [{ id: "actor", name: "Actor", rootId: actor.id, nodes: [actor], instances: [] }];
    const disable = () => prepareAssetReload(doc, "lamp", api, project, undefined, { animations: false });
    await expect(disable()).rejects.toThrow(/get-up clip/);
    expect(api.readProject3DFile).not.toHaveBeenCalled();
    await expect(prepareAssetReload(doc, "lamp", api, project)).resolves.toMatchObject({ reload: { kind: "mesh" } });
    collider.ragdoll.getUp = { ...DEFAULT_RAGDOLL_GET_UP, clip: 0, faceDownClip: 2 };
    await expect(prepareAssetReload(doc, "lamp", api, project)).rejects.toThrow("get-up clip used by actor");
    collider.ragdoll.getUp = { ...DEFAULT_RAGDOLL_GET_UP, clip: 2 };
    await expect(prepareAssetReload(doc, "lamp", api, project, "/replacement.gltf")).rejects.toThrow("get-up clip used by actor");
    collider.ragdoll.getUp = DEFAULT_RAGDOLL_GET_UP;
    await expect(disable()).resolves.toMatchObject({ reload: { importSettings: { animations: false } } });
});
