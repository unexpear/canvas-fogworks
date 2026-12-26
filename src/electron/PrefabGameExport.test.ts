/**
 * @module PrefabGameExport.test
 * @description A nested prefab travels from the authoring commands to both offline players and progress saves.
 */
import { createHash } from "crypto";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { PrefabAction, PrefabCommand } from "../core/actions/PrefabAction";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { prepareGameLevel } from "../core/export/GameExport";
import { stepGameplay } from "../core/runtime/GameplaySession";
import { applySpawns, NO_INPUT, worldFrom } from "../core/runtime/World";
import { captureProgress2D, restoreProgress2D } from "../runtime/PlayerProgress";
import { createPackageReader } from "../runtime/GamePackage";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { collectGamePackage } from "./GamePackageExport";

function authored(spatial: boolean) {
    const doc = gameplayFixture();
    if (!spatial) for (const n of doc.nodes.values()) delete n.spatial3d;
    const child = doc.nodes.get("lever")!;
    child.entity = { body: "dynamic" };
    if (child.spatial3d) {
        child.spatial3d.blockout = { kind: "box", width: .4, height: .4, depth: .4 };
        child.spatial3d.blockoutCollision = true;
    }
    const editor = new ActionDispatcher(doc);
    const run = (command: PrefabCommand) => {
        const action = new PrefabAction(editor.getDocument(), command);
        if (!editor.dispatchAction(action).success) throw new Error(action.getError()!);
        return action;
    };
    const id = run({ kind: "capture", rootId: "template", name: "Robot" }).getPrefabId();
    const part = run({ kind: "capture", rootId: "lever", name: "Gripper" }).getPrefabId();
    const offset = { x: 0, y: 0, z: 0 };
    run({ kind: "place", parentId: "template", id: part, offset });
    const templateId = run({ kind: "place", spawnTemplate: true, id, offset }).getCreatedRootId()!;
    const saved = deserializeDocument(serializeDocument(editor.getDocument()));
    saved.prefabs![1].source = { path: "sources/gripper.vde", digest: "a".repeat(64) };
    saved.nodes.get("player")!.entity!.rules = [
        { event: "start", other: "any", target: "self", action: { kind: "spawn", templateId } }
    ];
    return { content: serializeDocument(saved), templateId, childId: saved.nodes.get(templateId)!.children[0] };
}

test("HTML export spawns a saved linked hierarchy without its editor library or source file", () => {
    const { content, templateId, childId } = authored(false);
    const level = prepareGameLevel(content);
    expect(level.content).not.toContain("gripper.vde");
    const doc = deserializeDocument(level.content);
    expect(doc.prefabs).toBeUndefined();
    const world = stepGameplay(doc, worldFrom(doc), { controlled: "player", input: NO_INPUT }).world;
    expect(world.bodies.has(childId)).toBe(false);
    expect(world.bodies.has(childId + "#1")).toBe(true);
    const progress = captureProgress2D(world, "b".repeat(64), "entry", "player");
    const restored = applySpawns(doc, restoreProgress2D(doc, progress));
    expect(restored.nodes.get(templateId + "#0")?.children).toEqual([childId + "#1"]);
    expect(restored.nodes.get(childId + "#1")?.parent).toBe(templateId + "#0");
});

test("offline 3D package renders the spawned child after a fresh player restores progress", async () => {
    const { content, childId } = authored(true);
    const root = mkdtempSync(join(tmpdir(), "fogworks-prefab-export-"));
    try {
        const file = join(root, "robot.vde");
        writeFileSync(file, content);
        const serialized = await collectGamePackage(file, content);
        expect(serialized).not.toContain("gripper.vde");
        const game = createPackageReader(serialized);
        const open = () => new PlayerSession3D(game, game.entryKey, createHash("sha256").update(serialized).digest("hex"));
        const session = open();
        await session.start();
        session.advance(0);
        session.advance(34);
        expect(session.world!.bodies.has(childId)).toBe(false);
        expect(session.world!.bodies.has("runtime-spawn-1")).toBe(true);
        const restored = open();
        expect(await restored.restoreProgress(session.saveProgress())).toBe(true);
        const draws = restored.frame(320, 240)!.draws;
        expect(draws.some(draw => draw.nodeId === "runtime-spawn-1")).toBe(true);
        expect(draws.some(draw => draw.nodeId === childId)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
});
