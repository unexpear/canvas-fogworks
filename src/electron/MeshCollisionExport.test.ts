/**
 * @module MeshCollisionExport.test
 * @description Exercise fitted model collisions in placed prefabs and the offline player through a save and reopen.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { PrefabAction, PrefabCommand } from "../core/actions/PrefabAction";
import { SetSpatial3DAction } from "../core/actions/SetSpatial3DAction";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { findPrefabInstance, prefabOverrides } from "../core/document/PrefabInstances";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { queryCollisions3D } from "../core/runtime/World3D";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { copySpatial3D } from "../renderer/Gizmo3D";
import { createPackageReader } from "../runtime/GamePackage";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { loadAsset3D } from "../runtime/Asset3DLoader";
import { collectGamePackage } from "./GamePackageExport";

test.each(["sphere", "convex", "compound"] as const)("a %s override survives a prefab update and package reload with save progress", async shape => {
    const bytes = readFileSync(join(__dirname, "../core/tests/fixtures/triangle.gltf"));
    const model = await loadAsset3D({ read3DFile: async () => bytes.toString("base64"), read3DSidecar: async () => "" },
        "models", "triangle.gltf");
    const doc = gameplayFixture();
    doc.assets3d = [{ id: "mesh", kind: "mesh", source: "triangle.gltf" }];
    const lever = doc.nodes.get("lever")!;
    delete lever.entity;
    const base = lever.spatial3d!;
    base.renderable = { meshAssetId: "mesh" };
    base.collider = fitMeshCollider3D(model.mesh.instances, "box");
    base.transform.position = { x: -1.5, y: -2.5, z: -3 };
    const editor = new ActionDispatcher(doc);
    const live = () => editor.getDocument();
    const run = (command: PrefabCommand) => {
        const action = new PrefabAction(live(), command);
        expect(editor.dispatchAction(action).success).toBe(true);
        return action;
    };
    const id = run({ kind: "capture", name: "Model", rootId: "lever" }).getPrefabId();
    const copy = run({ kind: "place", id, offset: { x: 8, y: 0, z: 0 } }).getCreatedRootId()!;
    const edit = (target: string, kind: "box" | "sphere" | "convex" | "compound") => {
        const spatial = copySpatial3D(live().nodes.get(target)!.spatial3d!);
        spatial.collider = fitMeshCollider3D(model.mesh.instances, kind, .25);
        expect(editor.dispatchAction(new SetSpatial3DAction(live(), target, spatial)).success).toBe(true);
    };
    edit(copy, shape);
    edit("lever", "box");
    run({ kind: "apply", rootId: "lever", id });
    const saved = serializeDocument(live());
    const restored = deserializeDocument(saved);
    const { prefab, binding } = findPrefabInstance(restored, copy)!;
    expect(prefabOverrides(restored, prefab, binding).map(change => change.path.join("."))).toEqual(["spatial3d.collider"]);
    expect(restored.nodes.get(copy)!.spatial3d!.collider?.kind).toBe(shape);

    const folder = mkdtempSync(join(tmpdir(), "fogworks-mesh-collision-"));
    try {
        const file = join(folder, "entry.vde");
        writeFileSync(file, saved);
        writeFileSync(join(folder, "triangle.gltf"), bytes);
        const manifest = await collectGamePackage(file, saved, {
            cook: { target: "web", autoLod: true, maxTextureSize: 0, optimize: true }
        });
        const reader = createPackageReader(manifest);
        const open = () => new PlayerSession3D(reader, reader.entryKey, createHash("sha256").update(manifest).digest("hex"));
        const player = open(), resumed = open();
        expect(await player.start()).toBe(true);
        expect(queryCollisions3D(player.world!, "player")).toEqual(["lever"]);
        expect(await resumed.restoreProgress(player.saveProgress())).toBe(true);
        expect(queryCollisions3D(resumed.world!, "player")).toEqual(["lever"]);
        expect(resumed.world!.bodies.get(copy)!.collider).toMatchObject({ kind: shape, center: { x: 1.5, y: 2.5, z: 3 } });
        expect(resumed.world!.bodies.get(copy)!.collider).toEqual(restored.nodes.get(copy)!.spatial3d!.collider);
        const bodies = new Map(resumed.world!.bodies);
        const hero = bodies.get("player")!;
        bodies.set("player", { ...hero, transform: { ...hero.transform, position: { x:8, y:0, z:0 } } });
        expect(queryCollisions3D({ ...resumed.world!, bodies }, "player")).toEqual([copy]);
        player.stop();
        resumed.stop();
    } finally { rmSync(folder, { recursive: true, force: true }); }
});
