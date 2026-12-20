/** @module Gameplay3D.test @description World-space interactions, event edges and overlap-only areas. */
import type { BehaviorGraph, BehaviorNode } from "../document/BehaviorGraph";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { interact3D } from "./Gameplay3D";
import { queryCollisions3D, stepWorld3D, world3DFrom } from "./World3D";

function nestedLever(localX: number) {
    const doc = gameplayFixture(), lever = doc.nodes.get("lever")!;
    lever.parent = "group";
    lever.spatial3d!.transform.position.x = localX;
    doc.nodes.set("group", { ...lever, id: "group", parent: null, children: ["lever"], entity: undefined,
        spatial3d: { transform: { ...lever.spatial3d!.transform, position: { x: 100, y: 0, z: 0 } } } });
    doc.rootNodeUuids = doc.rootNodeUuids.map(id => id === "lever" ? "group" : id);
    lever.entity!.behavior = { version: 1, enabled: true, nodes: [
        { id: "use", kind: "event", event: "interact", other: "player", next: "score", range: 1.5 },
        { id: "score", kind: "action", target: "self", action: { kind: "score", key: "graph" }, next: null }
    ] };
    return deserializeDocument(serializeDocument(doc));
}

test("interaction selection, independent rule and graph ranges, and root spawning use world positions", () => {
    const far = nestedLever(1), initial = world3DFrom(far);
    expect(interact3D(far, initial, "player")).toBe(initial);

    const near = nestedLever(-99), world = world3DFrom(near);
    const used = interact3D(near, world, "player");
    expect(used.tallies?.get("uses")).toBe(1);
    expect(used.tallies?.get("graph")).toBe(1);
    expect(used.spawns?.[0].position).toEqual({ x: 1, y: 0, z: 0 });
    expect(used.bodies.get(used.spawns![0].id)?.parentBodyId).toBeNull();

    // Only the native rule with range 2 can reach the lever after the parent moves.
    world.bodies.get("group")!.transform.position.x += 1;
    const moved = interact3D(near, world, "player");
    expect(moved.tallies?.get("uses")).toBe(1);
    expect(moved.tallies?.has("graph")).toBe(false);
    expect(moved.spawns?.[0].position.x).toBe(2);
});

test("a rotated, scaled parent places a spawn at the transformed target", () => {
    const doc = nestedLever(0.5), group = doc.nodes.get("group")!.spatial3d!.transform;
    group.position.x = 0;
    group.rotation = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
    group.scale.x = 2;
    const spawn = interact3D(doc, world3DFrom(doc), "player").spawns![0];
    expect(spawn.position.x).toBeCloseTo(0);
    expect(spawn.position.z).toBeCloseTo(-1);
});

function countEdges(): BehaviorGraph {
    const nodes: BehaviorNode[] = [];
    for (const event of ["contact", "enter", "separate", "leave"] as const) {
        nodes.push({ id: event, kind: "event", event, other: "player", next: event + "Score" },
            { id: event + "Score", kind: "action", target: "self", action: { kind: "score", key: event }, next: null });
    }
    return { version: 1, enabled: true, nodes };
}

test("a held contact fires once in Logic, ends once and re-arms on re-entry", () => {
    const doc = gameplayFixture(), actor = doc.nodes.get("lever")!;
    actor.spatial3d!.collider = { kind: "sphere", radius: 1 };
    actor.entity = { body: "dynamic", behavior: countEdges(),
        rules: [{ event: "contact", target: "self", other: "player", action: { kind: "score", key: "legacy" } }] };
    let world = world3DFrom(doc);
    for (let i = 0; i < 60; i++) world = stepWorld3D(doc, world);
    expect(Object.fromEntries(world.tallies!)).toEqual({ contact: 1, enter: 1, legacy: 60 });
    world.bodies.get("player")!.transform.position.x = 4;
    world = stepWorld3D(doc, stepWorld3D(doc, world));
    expect(Object.fromEntries(world.tallies!)).toEqual({ contact: 1, enter: 1, separate: 1, leave: 1, legacy: 60 });
    world.bodies.get("player")!.transform.position.x = 0;
    world = stepWorld3D(doc, world);
    expect(Object.fromEntries(world.tallies!)).toEqual({ contact: 2, enter: 2, separate: 1, leave: 1, legacy: 61 });
});

test("a shared graph detects a nested area on approach, in world space", () => {
    const doc = nestedLever(-97), actor = doc.nodes.get("lever")!;
    actor.spatial3d!.collider = { kind: "sphere", radius: 1 };
    actor.entity = { behaviorAssetId: "counter" };
    doc.behaviorAssets = [{ id: "counter", name: "Counter", graph: countEdges() }];
    const move = new Map([["player", { x: 1, y: 0, z: 0, speed: 6 }]]);
    let world = world3DFrom(doc);
    for (let i = 0; i < 30; i++) world = stepWorld3D(doc, world, move);
    expect(queryCollisions3D(world, "player")).toContain("lever");
    for (let i = 0; i < 30; i++) world = stepWorld3D(doc, world, move);
    expect(world.bodies.get("player")!.transform.position.x).toBeCloseTo(6);
    expect(Object.fromEntries(world.tallies!)).toEqual({ enter: 1, leave: 1, contact: 1, separate: 1 });
});

test("goal triggers and area rules see the same nested actor", () => {
    const doc = nestedLever(-99), actor = doc.nodes.get("lever")!;
    actor.spatial3d!.collider = { kind: "sphere", radius: 1 };
    actor.entity = { goal: true, rules: [{ event: "enter", other: "player", target: "self", action: { kind: "score", key: "hit" } }] };
    const world = stepWorld3D(doc, world3DFrom(doc));
    expect(world.outcome).toBe("won");
    expect(world.tallies?.get("hit")).toBe(1);
});

test("a disabled graph cannot turn a wall into a sensor", () => {
    const doc = gameplayFixture(), actor = doc.nodes.get("lever")!;
    actor.spatial3d!.collider = { kind: "sphere", radius: 0.5 };
    actor.entity = { behavior: { ...countEdges(), enabled: false } };
    const move = new Map([["player", { x: 1, y: 0, z: 0 }]]);
    const world = stepWorld3D(doc, world3DFrom(doc), move);
    expect(world.bodies.get("player")!.transform.position.x).toBe(0);
});
