/** @module SpawnHierarchy.test @description Runtime actor trees, instance-local commands and checkpoint reconstruction. */
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import type { BehaviorGraph } from "../document/BehaviorGraph";
import type { GameplayRule } from "../document/Gameplay";
import { dropHidden } from "../document/Components";
import { captureProgress2D, captureProgress3D, parseProgress, restoreProgress2D, restoreProgress3D, serializeProgress } from "../../runtime/PlayerProgress";
import { emptyCampaign, openCampaignLevel, rememberLevel } from "../../runtime/CampaignProgress";
import { applyCommands, applySpawns, applyWorld, NO_INPUT, worldFrom } from "./World";
import { stepGameplay } from "./GameplaySession";
import { applyRules3D, materializeGameplay3D } from "./Gameplay3D";
import { stepWorld3D, world3DFrom } from "./World3D";
import { bodyWorldPosition3D } from "./BodyContact3D";
import { planSpawn, spawnTemplateError } from "./SpawnHierarchy";

const hash = "a".repeat(64);
const context = { controlled: "player", input: NO_INPUT };
const start: GameplayRule = { event: "start", other: "any", target: "self", action: { kind: "spawn", templateId: "template" } };
const lifecycle: BehaviorGraph = { version: 3, enabled: true, nodes: [
    { id: "spawn", kind: "event", event: "spawn", other: "any", next: "point" },
    { id: "point", kind: "action", target: "self", action: { kind: "score", key: "births" }, next: null },
    { id: "remove", kind: "event", event: "despawn", other: "any", next: "gone" },
    { id: "gone", kind: "action", target: "self", action: { kind: "score", key: "removed" }, next: null }
] };

function fixture(profile: "2d" | "3d") {
    const doc = gameplayFixture(), lever = doc.nodes.get("lever")!, template = doc.nodes.get("template")!;
    lever.entity = { rules: [start] };
    lever.geometry.x = 50;
    template.children = ["arm", "ammo"];
    template.entity = { body: "dynamic", behavior: lifecycle, respawnAt: "arm" };
    for (const [index, id] of ["arm", "tip", "ammo", "inactive"].entries()) {
        const parent = id === "tip" ? "arm" : id === "inactive" ? "ammo" : "template";
        const children = id === "arm" ? ["tip"] : id === "ammo" ? ["inactive"] : [];
        const node = JSON.parse(JSON.stringify(template)) as typeof template;
        Object.assign(node, { id, parent, children, hidden: id === "ammo" });
        node.geometry.x = node.spatial3d!.transform.position.x = index + 2;
        node.entity = { behavior: lifecycle, ...(id === "arm" ? {} : { body: "dynamic" }) };
        doc.nodes.set(id, node);
    }
    if (profile === "2d") for (const node of doc.nodes.values()) delete node.spatial3d;
    return doc;
}

test("2D spawn places the root in world space and keeps local poses and references through a checkpoint", () => {
    const doc = fixture("2d");
    const world = stepGameplay(doc, worldFrom(doc), context).world;
    const all = applySpawns(doc, world);
    expect(all.rootNodeUuids.slice(doc.rootNodeUuids.length)).toEqual(["template#0"]);
    expect(all.nodes.get("template#0")).toMatchObject({ children: ["arm#1", "ammo#3"], parent: null, entity: { respawnAt: "arm#1" } });
    expect(all.nodes.get("tip#2")).toMatchObject({ parent: "arm#1", geometry: { x: 3 } });
    expect(world.bodies.get("tip#2")?.x).toBe(55);
    expect(world.tallies.get("births")).toBe(3);
    expect(dropHidden(all).nodes.has("inactive#4")).toBe(false);
    expect(world.bodies.has("inactive#4")).toBe(false);
    expect(doc.nodes.get("template")!.hidden).toBe(true);
    expect(doc.nodes.get("template")!.entity!.respawnAt).toBe("arm");

    world.bodies.get("template#0")!.x = 90;
    world.bodies.get("tip#2")!.x = 99;
    expect(applyWorld(all, world).nodes.get("tip#2")!.geometry.x).toBe(7);
    const saved = parseProgress(serializeProgress(captureProgress2D(world, hash, "level", "player")), hash, "2d");
    const restored = restoreProgress2D(doc, saved);
    expect(restored.bodies.get("tip#2")!.x).toBe(99);
    expect(restored.bodies.has("ammo#3")).toBe(false);
    expect(stepGameplay(doc, restored, context).world.tallies.get("births")).toBe(3);
    const removed = applyCommands(restored, [{ kind: "despawn", bodyId: "arm#1" }]);
    expect([...removed.despawned]).toEqual(["arm#1", "tip#2"]);
    expect(applySpawns(doc, removed).nodes.get("template#0")!.children).toEqual(["ammo#3"]);
    expect(removed.bodies.has("tip#2")).toBe(false);
    const cleared = applyCommands(removed, [{ kind: "despawn", bodyId: "template#0" }]);
    const final = stepGameplay(doc, stepGameplay(doc, cleared, context).world, context).world;
    expect(final.tallies.get("removed")).toBe(3);
    expect(applySpawns(doc, final).nodes.has("template#0")).toBe(false);
});

test("3D spawn retains scaled local transforms, hidden descendants, body ancestry and recursive despawn", () => {
    const doc = fixture("3d");
    doc.nodes.get("template")!.spatial3d!.transform.scale.x = 2;
    const world = stepWorld3D(doc, world3DFrom(doc));
    const all = materializeGameplay3D(doc, world);
    expect(all.rootNodeUuids.slice(doc.rootNodeUuids.length)).toEqual(["runtime-spawn-0"]);
    expect(all.nodes.get("runtime-spawn-0")!.entity!.respawnAt).toBe("runtime-spawn-1");
    expect(world.tallies!.get("births")).toBe(3);
    expect(world.bodies.has("runtime-spawn-4")).toBe(false);
    const tip = world.bodies.get("runtime-spawn-2")!;
    expect(tip.parentBodyId).toBe("runtime-spawn-1");
    expect(bodyWorldPosition3D(world.bodies, tip).x).toBe(11);
    tip.transform.position.x = 8;
    const saved = parseProgress(serializeProgress(captureProgress3D(world, hash, "level", "player")), hash, "3d");
    const restored = restoreProgress3D(doc, world3DFrom(doc), saved);
    expect(bodyWorldPosition3D(restored.bodies, restored.bodies.get(tip.nodeId)!).x).toBe(21);
    expect(restored.bodies.has("runtime-spawn-4")).toBe(false);
    const gone = applyRules3D(doc, restored, [{ self: "runtime-spawn-0", event: "start", other: null,
        rules: [{ ...start, action: { kind: "despawn" } }] }]);
    expect(gone.despawned!.size).toBe(5);
    expect(gone.bodies.has(tip.nodeId)).toBe(false);
    expect(stepWorld3D(doc, stepWorld3D(doc, gone)).tallies!.get("removed")).toBe(3);
});

test.each(["2d", "3d"] as const)("%s shared graphs and delayed functions address each actor's hidden child after campaign restore", profile => {
    const doc = fixture(profile);
    doc.nodes.get("lever")!.entity!.rules = [start, start];
    doc.nodes.get("template")!.entity = { behaviorAssetId: "shared" };
    doc.behaviorAssets = [{ id: "shared", name: "Copies", graph: { version: 5, enabled: true, nodes: [
        { id: "spawn", kind: "event", event: "spawn", other: "any", next: "first" },
        { id: "first", kind: "action", target: "self", action: { kind: "spawn", templateId: "ammo" }, next: "wait" },
        { id: "wait", kind: "delay", seconds: 0.05, next: "again" },
        { id: "again", kind: "call", functionId: "fire", inputs: [], outputs: [], next: null }
    ] } }];
    doc.behaviorFunctions = [{ id: "fire", name: "Fire", inputs: [], outputs: [], locals: [], entry: "fire", nodes: [
        { id: "fire", kind: "action", target: "self", action: { kind: "spawn", templateId: "ammo" }, next: "done" },
        { id: "done", kind: "return", values: [] }
    ] }];
    const saved = profile === "2d"
        ? captureProgress2D(stepGameplay(doc, worldFrom(doc), context).world, hash, "level", "player")
        : captureProgress3D(stepWorld3D(doc, world3DFrom(doc)), hash, "level", "player");
    const ids = saved.spawns.map(s => s.id);
    const templates = [ids[3], ids[4], ids[8], ids[9]];
    expect(saved.spawns.slice(10).map(s => s.templateId)).toEqual(templates);
    const campaign = rememberLevel(emptyCampaign(), saved);
    const opened = openCampaignLevel(doc, campaign, "level", profile, hash);
    if (opened.world3d) {
        let world = opened.world3d;
        for (let i = 0; i < 10; i++) world = stepWorld3D(doc, world);
        expect(world.spawns!.slice(14).map(s => s.templateId)).toEqual(templates);
        expect(world.bodies.has("runtime-spawn-15")).toBe(true);
        const restored = restoreProgress3D(doc, world3DFrom(doc), captureProgress3D(world, hash, "level", "player"));
        expect(restored.spawns).toHaveLength(18);
    } else {
        let world = opened.world2d;
        for (let i = 0; i < 10; i++) world = stepGameplay(doc, world, context).world;
        expect(world.spawns.slice(14).map(s => s.templateId)).toEqual(templates);
        expect(world.bodies.has("inactive#4#15")).toBe(true);
        const restored = restoreProgress2D(doc, captureProgress2D(world, hash, "level", "player"));
        expect(restored.spawns).toHaveLength(18);
    }
});

test.each(["2d", "3d"] as const)("%s refuses malformed, incomplete, oversized or conflicting trees atomically", profile => {
    const doc = fixture(profile);
    expect(spawnTemplateError(doc, "template", profile)).toBeNull();
    expect(() => planSpawn(doc, "template", profile, 252, { x: 0, y: 0, z: 0 })).toThrow("256");
    const saved = profile === "2d"
        ? captureProgress2D(stepGameplay(doc, worldFrom(doc), context).world, hash, "level", "player")
        : captureProgress3D(stepWorld3D(doc, world3DFrom(doc)), hash, "level", "player");
    const restore = () => profile === "2d" ? restoreProgress2D(doc, saved) : restoreProgress3D(doc, world3DFrom(doc), saved);
    saved.despawned = [saved.spawns[1].id];
    expect(restore).toThrow("hierarchy");
    saved.despawned = [];
    saved.spawns.pop();
    expect(restore).toThrow("reference");
    const conflict = saved.spawns[2].id;
    doc.nodes.set(conflict, { ...doc.nodes.get("lever")!, id: conflict, entity: undefined });
    if (profile === "2d") expect(stepGameplay(doc, worldFrom(doc), context).world.spawns).toEqual([]);
    else expect(stepWorld3D(doc, world3DFrom(doc)).spawns).toBeUndefined();
    doc.nodes.get("tip")!.parent = "template";
    expect(spawnTemplateError(doc, "template", profile)).toMatch(/parent/);
});

test("3D nested primitive collision uses a spawned wall's world position", () => {
    const doc = fixture("3d");
    doc.nodes.get("template")!.entity = {};
    const arm = doc.nodes.get("arm")!;
    arm.spatial3d!.collider = { kind: "box", halfExtents: { x: 0.5, y: 1, z: 1 } };
    let world = stepWorld3D(doc, world3DFrom(doc));
    const input = new Map([["player", { x: 1, y: 0, z: 0, speed: 6 }]]);
    for (let i = 0; i < 40; i++) world = stepWorld3D(doc, world, input);
    const x = world.bodies.get("player")!.transform.position.x;
    expect(x).toBeGreaterThan(1.85);
    expect(x).toBeLessThanOrEqual(2.01);
});

test("template validation checks the whole subtree including invisible descendants", () => {
    const doc = fixture("3d");
    doc.nodes.get("inactive")!.spatial3d!.camera = doc.nodes.get("camera")!.spatial3d!.camera;
    expect(spawnTemplateError(doc, "template", "3d")).toMatch(/camera/);
    expect(spawnTemplateError(doc, "template", "2d")).toMatch(/3D/);
    const flat = fixture("2d");
    flat.nodes.get("arm")!.transform = { scaleX: 2 };
    expect(spawnTemplateError(flat, "template", "2d")).toMatch(/scaled/);
    expect(spawnTemplateError(flat, "template", "3d")).toMatch(/3D root/);
});

test.each(["2d", "3d"] as const)("%s copying a live actor restores its complete template after a partial despawn", profile => {
    const doc = fixture(profile);
    doc.nodes.get("template")!.entity = { behavior: { version: 3, enabled: true, nodes: [
        { id: "born", kind: "event", event: "spawn", other: "any", next: "pause" },
        { id: "pause", kind: "delay", seconds: 0.05, next: "copy" },
        { id: "copy", kind: "action", target: "self", action: { kind: "spawn", templateId: "template" }, next: null }
    ] } };
    doc.nodes.get("arm")!.entity = { behavior: { version: 3, enabled: true, nodes: [
        { id: "born", kind: "event", event: "spawn", other: "any", next: "remove" },
        { id: "remove", kind: "action", target: "self", action: { kind: "despawn" }, next: null }
    ] } };
    if (profile === "2d") {
        let world = worldFrom(doc);
        for (let i = 0; i < 4; i++) world = stepGameplay(doc, world, context).world;
        expect(world.despawned.has("tip#2")).toBe(true);
        const restored = restoreProgress2D(doc, captureProgress2D(world, hash, "level", "player"));
        expect(restored.spawns).toHaveLength(10);
        expect(restored.bodies.has("tip#2#7")).toBe(true);
        expect(applySpawns(doc, restored).nodes.get("template#0#5")!.children).toEqual(["arm#1#6", "ammo#3#8"]);
    } else {
        let world = world3DFrom(doc);
        for (let i = 0; i < 4; i++) world = stepWorld3D(doc, world);
        expect(world.despawned!.has("runtime-spawn-2")).toBe(true);
        const restored = restoreProgress3D(doc, world3DFrom(doc), captureProgress3D(world, hash, "level", "player"));
        expect(restored.spawns).toHaveLength(10);
        expect(restored.bodies.has("runtime-spawn-7")).toBe(true);
        expect(materializeGameplay3D(doc, restored).nodes.get("runtime-spawn-5")!.children).toEqual(["runtime-spawn-6", "runtime-spawn-8"]);
    }
});

test("2D sensors and their spawn anchors follow a moving parent", () => {
    const doc = fixture("2d");
    doc.nodes.get("arm")!.entity = { rules: [
        { event: "enter", other: "player", target: "self", action: { kind: "spawn", templateId: "ammo" } }
    ] };
    const world = stepGameplay(doc, worldFrom(doc), context).world;
    world.bodies.get("template#0")!.x = 2;
    const next = stepGameplay(doc, world, context).world;
    expect(next.bodies.get("ammo#3#5")?.x).toBe(4);
    expect(next.bodies.get("inactive#4#6")?.x).toBe(9);
});

test("3D Logic on a plain grouping node spawns at its spatial parent and can retire its subtree", () => {
    const doc = fixture("3d"), arm = doc.nodes.get("arm")!;
    delete arm.spatial3d;
    arm.entity = { behavior: { version: 3, enabled: true, nodes: [
        { id: "born", kind: "event", event: "spawn", other: "any", next: "fire" },
        { id: "fire", kind: "action", target: "self", action: { kind: "spawn", templateId: "ammo" }, next: "remove" },
        { id: "remove", kind: "action", target: "self", action: { kind: "despawn" }, next: null }
    ] } };
    const world = stepWorld3D(doc, world3DFrom(doc));
    expect(world.bodies.has("runtime-spawn-1")).toBe(false);
    expect(world.despawned).toEqual(new Set(["runtime-spawn-1", "runtime-spawn-2"]));
    expect(world.bodies.get("runtime-spawn-5")?.transform.position.x).toBe(1);
    const saved = captureProgress3D(world, hash, "level", "player");
    expect(restoreProgress3D(doc, world3DFrom(doc), saved).bodies.has("runtime-spawn-6")).toBe(true);
});
