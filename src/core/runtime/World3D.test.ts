/** @module World3D.test @description 3D projection, fixed-step, collision and lifecycle coverage. */

import { createEmptyDocument } from "../document/Document";
import { Node } from "../document/Node";
import { fitMeshCollider3D } from "../geometry/MeshCollision3D";
import { nodeMatrix } from "../import/Gltf";
import { bodyContact3D } from "./BodyContact3D";
import { controlBehavior } from "./BehaviorRuntime";
import { advanceWorld3D, applyWorld3D, digestWorld3D, queryCollisions3D, respawnRun3D, restartRun3D, takeWorldSounds } from "./World3D";

function node(id: string, x: number, dynamic = false): Node {
    return { id, type: "core.rectangle", parent: null, children: [], geometry: { x: 0, y: 0, width: 10, height: 10 },
        style: { fill: "#fff", opacity: 1 }, layout: {}, entity: { body: dynamic ? "dynamic" : "static" },
        spatial3d: { transform: { position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
            scale: { x: 1, y: 1, z: 1 } }, collider: { kind: "box", halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } } };
}

function thinHull() {
    // A slightly warped sheet has volume, but its inner radius is less than 0.0001.
    return fitMeshCollider3D([{ name: "sheet", matrix: nodeMatrix({}), primitive: {
        positions: new Float32Array([0,-2,-2, 0,2,-2, 0,2,2, .0002,-2,2]),
        indices: new Uint32Array([0,1,2, 0,2,3]), normals: null, uvs: null, material: null
    } }], "convex");
}

describe("3D runtime world", () => {
    test("projects authored bodies and advances by deterministic bounded fixed steps", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true);
        doc.nodes.set(hero.id, hero); doc.rootNodeUuids = [hero.id];
        const input = new Map([["hero", { x: 1, y: 0, z: 0, speed: 6 }]]);
        const one = advanceWorld3D(doc, restartRun3D(doc), 1 / 30, input);
        const two = advanceWorld3D(doc, advanceWorld3D(doc, restartRun3D(doc), 1 / 60, input), 1 / 60, input);
        expect(digestWorld3D(one)).toBe(digestWorld3D(two));
        expect(one.bodies.get("hero")!.transform.position.x).toBeCloseTo(0.2);
        expect(applyWorld3D(doc, one).nodes.get("hero")!.spatial3d!.transform.position.x).toBeCloseTo(0.2);
        expect(doc.nodes.get("hero")!.spatial3d!.transform.position.x).toBe(0);
    });

    test("static colliders block movement and typed goals request transitions", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), wall = node("wall", 1.05);
        const goal = node("goal", -1.05); goal.entity = { body: "static", goal: true, transitionTo: "next.vde" };
        doc.nodes.set(hero.id, hero); doc.nodes.set(wall.id, wall); doc.nodes.set(goal.id, goal);
        doc.rootNodeUuids = [hero.id, wall.id, goal.id];
        const right = new Map([["hero", { x: 1, y: 0, z: 0, speed: 6 }]]);
        expect(advanceWorld3D(doc, restartRun3D(doc), 1 / 60, right).bodies.get("hero")!.transform.position.x).toBe(0);
        const left = new Map([["hero", { x: -1, y: 0, z: 0, speed: 6 }]]);
        expect(advanceWorld3D(doc, restartRun3D(doc), 1 / 60, left).transitionTo).toBe("next.vde");
    });

    test.each(["box", "sphere"] as const)("a fast %s cannot step through a thin wall without gravity", kind => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), wall = node("wall", 2);
        if (kind === "sphere") hero.spatial3d!.collider = { kind, radius: 0.5 };
        wall.spatial3d!.collider = { kind: "box", halfExtents: { x: 0.01, y: 3, z: 3 } };
        doc.nodes.set(hero.id, hero); doc.nodes.set(wall.id, wall);
        doc.rootNodeUuids = [hero.id, wall.id];
        const run = (speed: number) => advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed }]]));
        const blocked = run(300).bodies.get(hero.id)!;
        expect(blocked.transform.position.x).toBeGreaterThan(1);
        expect(blocked.transform.position.x).toBeLessThanOrEqual(1.49);
        expect(blocked.velocity.x).toBe(0);
        expect(run(6000).diagnostics).toContain("hero: movement limited to 64 collision substeps");
        // Running past a tall wall just outside the path must not throttle movement.
        wall.spatial3d!.transform.position.y = 3.6;
        const clear = run(6000);
        expect(clear.bodies.get(hero.id)!.transform.position.x).toBe(100);
        expect(clear.diagnostics).toEqual([]);
    });

    test.each(["rigid", "nested"] as const)("a thin fitted hull blocks the %s solver only within reach", mode => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), wall = node("wall", 1000);
        wall.spatial3d!.collider = thinHull();
        doc.nodes.set(hero.id, hero); doc.nodes.set(wall.id, wall);
        doc.rootNodeUuids = [hero.id, wall.id];
        if (mode === "rigid") hero.entity!.gravity3d = 9.8;
        else {
            const parent = node("parent", 0);
            delete parent.spatial3d!.collider;
            parent.children = [wall.id]; wall.parent = parent.id;
            doc.nodes.set(parent.id, parent); doc.rootNodeUuids = [hero.id, parent.id];
        }
        const run = (speed: number) => advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed }]]));
        const clear = run(4);
        expect(clear.bodies.get(hero.id)!.transform.position.x).toBeCloseTo(4 / 60, 8);
        expect(clear.diagnostics).toEqual([]);
        wall.spatial3d!.transform.position.x = 2;
        const stopped = run(300);
        expect(stopped.diagnostics).toEqual([]);
        const body = stopped.bodies.get(hero.id)!;
        expect(body.transform.position.x).toBeGreaterThan(1);
        expect(body.transform.position.x).toBeLessThanOrEqual(1.501);
        expect(body.velocity.x).toBeCloseTo(0, 3);
        expect(queryCollisions3D(stopped, hero.id)).toEqual([]);
    });

    test("a moving thin hull cannot cross another sheet between rigid contact checks", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), wall = node("wall", .00025);
        hero.entity!.gravity3d = 0;
        hero.spatial3d!.collider = thinHull(); wall.spatial3d!.collider = thinHull();
        doc.nodes.set(hero.id, hero); doc.nodes.set(wall.id, wall);
        doc.rootNodeUuids = [hero.id, wall.id];
        const moved = advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed: .03 }]]));
        const body = moved.bodies.get(hero.id)!;
        expect(moved.diagnostics).toEqual([]);
        expect(body.transform.position.x).toBeGreaterThan(0);
        expect(body.transform.position.x).toBeLessThan(.00025);
        expect(body.velocity.x).toBeCloseTo(0);
        expect(queryCollisions3D(moved, hero.id)).toEqual([]);
        wall.spatial3d!.transform.position.x = 1000;
        const clear = advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed: 4 }]]));
        expect(clear.bodies.get(hero.id)!.transform.position.x).toBeCloseTo(4 / 60, 8);
        expect(clear.diagnostics).toEqual([]);
    });

    test("a tiny body skimming a wide floor spends its entire motion along the surface", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), floor = node("floor", 0);
        hero.spatial3d!.collider = { kind: "sphere", radius: 0.01 };
        hero.spatial3d!.transform.position.y = 0.02;
        floor.spatial3d!.collider = { kind: "box", halfExtents: { x: 100, y: 0.01, z: 100 } };
        doc.nodes.set(hero.id, hero); doc.nodes.set(floor.id, floor);
        doc.rootNodeUuids = [hero.id, floor.id];
        const moved = advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed: 300 }]]));
        expect(moved.bodies.get(hero.id)!.transform.position.x).toBe(5);
        expect(moved.diagnostics).toEqual([]);
    });

    test("a rigid body trapped between opposing walls keeps the bounded solver fallback", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true);
        hero.entity!.gravity3d = 0;
        for (const entry of [hero, node("left", -0.95), node("right", 0.95)]) {
            doc.nodes.set(entry.id, entry); doc.rootNodeUuids.push(entry.id);
        }
        const moved = advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([[hero.id, { x: 1, y: 0, z: 0, speed: 2 }]]));
        expect(moved.bodies.get(hero.id)!.transform.position.x).toBe(0);
        expect(moved.bodies.get(hero.id)!.velocity.x).toBe(0);
        expect(moved.diagnostics).toContain("hero: unresolved contact; retained last safe position");
    });

    test("collision queries match exact contacts across rotated, reflected and nonuniform shapes", () => {
        const doc = createEmptyDocument();
        for (let i = 0; i < 32; i++) {
            const entry = node("shape" + i, (i % 8) * 2), shape = entry.spatial3d!;
            const angle = i * Math.PI / 7;
            shape.transform.rotation = { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) };
            shape.transform.position.y = Math.floor(i / 8) * 2;
            shape.transform.scale = { x: -0.25, y: 2, z: 0.5 };
            if (i % 7 === 0) {
                delete shape.collider;
                shape.blockout = { kind: "ramp", width: 2, height: 3, depth: 4 };
                shape.blockoutCollision = true;
            } else if (i % 3 === 0) shape.collider = { kind: "sphere", radius: 0.8 };
            else shape.collider = { kind: "box", halfExtents: { x: 1, y: 1.3, z: 0.1 } };
            doc.nodes.set(entry.id, entry); doc.rootNodeUuids.push(entry.id);
        }
        const world = restartRun3D(doc);
        for (const body of world.bodies.values()) {
            const exact = [...world.bodies.values()].filter(other => other !== body && bodyContact3D(world.bodies, body, other));
            expect(queryCollisions3D(world, body.nodeId)).toEqual(exact.map(other => other.nodeId).sort());
        }
    });

    test("restart and respawn restore authored transforms and use a typed anchor", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), checkpoint = node("checkpoint", 8);
        hero.entity = { body: "dynamic", player: true, respawnAt: "checkpoint" };
        doc.nodes.set(hero.id, hero); doc.nodes.set(checkpoint.id, checkpoint); doc.rootNodeUuids = [hero.id, checkpoint.id];
        const moved = advanceWorld3D(doc, restartRun3D(doc), 1 / 60,
            new Map([["hero", { x: 1, y: 0, z: 0, speed: 6 }]]));
        expect(respawnRun3D(doc, moved, "hero").bodies.get("hero")!.transform.position.x).toBe(8);
        expect(restartRun3D(doc).bodies.get("hero")!.transform.position.x).toBe(0);
    });

    test("queries typed colliders and moves the runtime camera with its controlled body", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), trigger = node("trigger", 0.5);
        const camera = node("camera", 5); delete camera.spatial3d!.collider;
        camera.spatial3d!.camera = { kind: "perspective", near: 0.1, far: 100, verticalFovDegrees: 60 };
        doc.nodes.set(hero.id, hero); doc.nodes.set(trigger.id, trigger); doc.nodes.set(camera.id, camera);
        doc.rootNodeUuids = [hero.id, trigger.id, camera.id];
        const start = restartRun3D(doc);
        expect(queryCollisions3D(start, "hero")).toEqual(["trigger"]);
        const moved = advanceWorld3D(doc, start, 1 / 60,
            new Map([["hero", { x: 1, y: 0, z: 0, speed: 6 }]]));
        // Trigger is a static obstacle here, so swap it out to prove camera following separately.
        const clearDoc = createEmptyDocument(); clearDoc.nodes.set(hero.id, hero); clearDoc.nodes.set(camera.id, camera);
        clearDoc.rootNodeUuids = [hero.id, camera.id];
        const followed = advanceWorld3D(clearDoc, restartRun3D(clearDoc), 1 / 60,
            new Map([["hero", { x: 1, y: 0, z: 0, speed: 6 }]]));
        expect(followed.bodies.get("camera")!.transform.position.x).toBeCloseTo(5.1);
        expect(moved.bodies.get("hero")!.transform.position.x).toBe(0);
    });

    test("an embedded start cue is emitted once and then leaves the world", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true);
        const source = "data:audio/wav;base64,AAAA";
        hero.entity = { body: "dynamic", player: true, rules: [{ event: "start", other: "any", target: "self",
            action: { kind: "sound", source, volume: 0.4 } }] };
        doc.nodes.set(hero.id, hero); doc.rootNodeUuids = [hero.id];
        const first = advanceWorld3D(doc, restartRun3D(doc), 1 / 60);
        expect(first.sounds).toEqual([{ source, volume: 0.4 }]);
        expect(first.diagnostics ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(/sound/)]));
        const taken = takeWorldSounds(first);
        expect(taken.world.sounds).toBeUndefined();
        expect(advanceWorld3D(doc, taken.world, 1 / 60).sounds).toBeUndefined();
    });

    test.each(["won", "lost", "transition"] as const)("catch-up emits the final cue once on %s", result => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), trigger = node("trigger", 0);
        const cue = { source: "data:audio/wav;base64,AAAA", volume: 0.4 };
        trigger.entity = {
            body: "static", goal: result !== "lost", deadly: result === "lost",
            ...(result === "transition" ? { transitionTo: "next.vde" } : {}),
            rules: [{ event: "enter", other: "any", target: "self", action: { kind: "sound", ...cue } }]
        };
        doc.nodes.set(hero.id, hero); doc.nodes.set(trigger.id, trigger);
        doc.rootNodeUuids = [hero.id, trigger.id];
        const first = advanceWorld3D(doc, restartRun3D(doc), 5 / 60);
        expect(first.outcome).toBe(result === "transition" ? "running" : result);
        expect(first.transitionTo).toBe(result === "transition" ? "next.vde" : null);
        expect(first.time).toBe(1 / 60);
        expect(first.sounds).toEqual([cue]);
        const later = advanceWorld3D(doc, first, 1 / 60);
        expect(later.sounds).toBeUndefined();
        expect(later.time).toBe(first.time);
    });

    test("identical cues from separate live simulation steps are preserved", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true), trigger = node("trigger", 0);
        const cue = { source: "data:audio/wav;base64,AAAA", volume: 0.4 };
        trigger.entity = { body: "static", rules: [
            { event: "contact", other: "any", target: "self", action: { kind: "sound", ...cue } }
        ] };
        doc.nodes.set(hero.id, hero); doc.nodes.set(trigger.id, trigger);
        doc.rootNodeUuids = [hero.id, trigger.id];
        expect(advanceWorld3D(doc, restartRun3D(doc), 3 / 60).sounds).toEqual([cue, cue, cue]);
    });

    test("a breakpoint drops unused catch-up time and preserves one copy of each real cue", () => {
        const doc = createEmptyDocument(), hero = node("hero", 0, true);
        const cue = { source: "data:audio/wav;base64,AAAA", volume: 0.4 };
        hero.entity = { body: "dynamic",
            rules: [{ event: "start", other: "any", target: "self", action: { kind: "sound", ...cue } }],
            behavior: { version: 2, enabled: true, nodes: [
                { id: "start", kind: "event", event: "start", other: "any", next: "continue" },
                { id: "continue", kind: "action", target: "self", action: { kind: "score", key: "resumed" }, next: null }
            ] } };
        doc.nodes.set(hero.id, hero); doc.rootNodeUuids = [hero.id];
        const initial = { ...restartRun3D(doc), behaviorState:
            controlBehavior(undefined, "enable", { owner: hero.id, node: "continue" }) };
        const stopped = advanceWorld3D(doc, initial, 3.5 / 60);
        expect(stopped.behaviorState?.debug.paused).toBe(true);
        expect(stopped.sounds).toEqual([cue]);
        const paused = advanceWorld3D(doc, stopped, 1.75 / 60);
        expect(paused.accumulator).toBe(0);
        expect(paused.sounds).toBeUndefined();
        const resumed = { ...paused, behaviorState: controlBehavior(paused.behaviorState, "continue") };
        const halfStep = advanceWorld3D(doc, resumed, 0.5 / 60);
        expect(halfStep.time).toBe(stopped.time);
        const complete = advanceWorld3D(doc, halfStep, 0.5 / 60);
        expect(complete.time).toBe(2 / 60);
        expect(complete.tallies?.get("resumed")).toBe(1);
    });
});
