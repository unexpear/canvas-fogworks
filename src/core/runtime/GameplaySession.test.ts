/**
 * @module GameplaySession.test
 * @description Authored gameplay conditions, deterministic start events and sound requests never mutate the authored document.
 */
import { createEmptyDocument } from "../document/Document";
import { ActionDispatcher } from "../actions/ActionDispatcher";
import { AddNodeAction } from "../actions/AddNodeAction";
import { UpdateNodeContentAction } from "../actions/UpdateNodeContentAction";
import { serializeDocument, deserializeDocument } from "../document/Serializer";
import { gameplayRulesError, GameplayRule } from "../document/Gameplay";
import { authoredCommands, stepGameplay } from "./GameplaySession";
import { applyCommands, worldFrom, NO_INPUT } from "./World";

function fixture(rules: GameplayRule[]) {
    const d = new ActionDispatcher(createEmptyDocument());
    d.dispatchAction(new AddNodeAction(d.getDocument(), "core.rectangle", 0, 0, 20, 20, "red", "actor"));
    d.dispatchAction(new UpdateNodeContentAction(d.getDocument(), "actor", { entity: { player: true, body: "dynamic", rulePolicy: "authored", rules } }));
    return d;
}
test("start commands execute once per run, persist through reload and never touch undo history", () => {
    const d = fixture([{ event: "start", other: "any", target: "self", action: { kind: "score", key: "visits" } }]);
    const before = serializeDocument(d.getDocument()), doc = deserializeDocument(before);
    const first = stepGameplay(doc, worldFrom(doc), { controlled: "actor", input: NO_INPUT });
    const second = stepGameplay(doc, first.world, { controlled: "actor", input: NO_INPUT });
    expect(first.world.tallies.get("visits")).toBe(1); expect(second.world.tallies.get("visits")).toBe(1);
    expect(serializeDocument(d.getDocument())).toBe(before);
    expect(d.undo()?.nodes.get("actor")?.entity).toBeUndefined();
});
test("a shared graph starts on the first step before any runtime state exists", () => {
    const doc = deserializeDocument(serializeDocument(fixture([]).getDocument()));
    const actor = doc.nodes.get("actor")!;
    doc.behaviorAssets = [{ id: "shared", name: "Start", graph: { version: 1, enabled: true, nodes: [
        { id: "entry", kind: "event", event: "start", other: "any", next: "score" },
        { id: "score", kind: "action", target: "self", action: { kind: "score", key: "starts" }, next: null }
    ] } }];
    doc.nodes.set(actor.id, { ...actor, entity: { ...actor.entity, behaviorAssetId: "shared" } });
    const context = { controlled: actor.id, input: NO_INPUT };
    const first = stepGameplay(doc, worldFrom(doc), context).world;
    expect(first.tallies.get("starts")).toBe(1);
    expect(stepGameplay(doc, first, context).world.tallies.get("starts")).toBe(1);
});
test.each(["win", "lose"] as const)("an authored %s action ends the frame at the triggering step", kind => {
    const doc = fixture([{ event: "start", other: "any", target: "self", action: { kind } }]).getDocument();
    const context = { controlled: "actor", input: NO_INPUT };
    const first = stepGameplay(doc, worldFrom(doc), context);
    expect(first.world.outcome).toBe(kind === "win" ? "won" : "lost");
    const extra = stepGameplay(doc, first.world, context);
    expect(extra.world).toBe(first.world);
    expect(extra.commands).toEqual([]);
    expect(extra.sounds).toEqual([]);
});
test("a pending transition freezes the outgoing level before physics and authored effects", () => {
    const doc = fixture([{ event: "start", other: "any", target: "self", action: { kind: "score", key: "visits" } }]).getDocument();
    const leaving = applyCommands(worldFrom(doc), [{ kind: "transition", target: "next.vde" }]);
    const next = stepGameplay(doc, leaving, { controlled: "actor", input: NO_INPUT });
    expect(next.commands).toEqual([]);
    expect(next.world).toBe(leaving);
});
test("a despawned platform stops supporting the player on the very next step", () => {
    const doc = deserializeDocument(serializeDocument(fixture([]).getDocument()));
    const actor = doc.nodes.get("actor")!;
    doc.nodes.set("floor", { ...actor, id: "floor", geometry: { ...actor.geometry, y: 20 },
        entity: { body: "static", rules: [{ event: "start", other: "any", target: "self", action: { kind: "despawn" } }] } });
    doc.rootNodeUuids.push("floor");
    const context = { controlled: actor.id, input: NO_INPUT };
    const first = stepGameplay(doc, worldFrom(doc), context).world;
    expect(first.bodies.get(actor.id)?.onGround).toBe(true);
    expect(first.despawned.has("floor")).toBe(true);
    const second = stepGameplay(doc, first, context).world;
    expect(second.bodies.get(actor.id)?.y).toBeGreaterThan(0);
    expect(doc.nodes.get("floor")!.hidden).toBeFalsy();
});
test("hidden templates and hidden descendants stay inactive while their copies can spawn", () => {
    const doc = deserializeDocument(serializeDocument(fixture([
        { event: "start", other: "any", target: "self", action: { kind: "spawn", templateId: "template" } }
    ]).getDocument()));
    const actor = doc.nodes.get("actor")!;
    const rules: GameplayRule[] = [{ event: "start", other: "any", target: "self", action: { kind: "lose" } }];
    doc.nodes.set("template", { ...actor, id: "template", hidden: true, entity: { body: "dynamic", rules } });
    doc.nodes.set("group", { ...actor, id: "group", hidden: true, children: ["nested"], entity: undefined });
    doc.nodes.set("nested", { ...actor, id: "nested", parent: "group", entity: { body: "dynamic", rules } });
    doc.rootNodeUuids.push("template", "group");
    const first = stepGameplay(doc, worldFrom(doc), { controlled: actor.id, input: NO_INPUT }).world;
    expect(first.outcome).toBe("running");
    expect([...first.bodies.keys()]).toEqual(["actor", "template#0"]);
    expect(first.behaviorState?.spawned).toEqual(["template#0"]);
});
test("removing a group retires its sensors without firing a stale leave action", () => {
    const doc = deserializeDocument(serializeDocument(fixture([]).getDocument()));
    const actor = doc.nodes.get("actor")!;
    doc.nodes.set("group", { ...actor, id: "group", children: ["sensor"], entity: undefined });
    doc.nodes.set("sensor", { ...actor, id: "sensor", parent: "group", entity: { rules: [
        { event: "leave", other: "player", target: "self", action: { kind: "lose" } }
    ] } });
    doc.rootNodeUuids.push("group");
    const context = { controlled: actor.id, input: NO_INPUT };
    const first = stepGameplay(doc, worldFrom(doc), context).world;
    expect(first.overlaps.size).toBe(1);
    const removed = applyCommands(first, [{ kind: "despawn", bodyId: "group" }]);
    const next = stepGameplay(doc, removed, context).world;
    expect(next.overlaps.size).toBe(0);
    expect(next.outcome).toBe("running");
});
test("player condition and event owner route commands and audio deterministically", () => {
    const sound = "data:audio/wav;base64,AA==";
    const d = fixture([{ event: "enter", other: "player", target: "other", action: { kind: "velocity", x: 20, y: -30 } },
        { event: "enter", other: "player", target: "self", action: { kind: "sound", source: sound, volume: .5 } }]);
    const world = { ...worldFrom(d.getDocument()), events: [{ kind: "enter" as const, bodyId: "visitor", nodeId: "actor", className: "" }] };
    expect(authoredCommands(d.getDocument(), world, "different", false)).toEqual({ commands: [], sounds: [] });
    expect(authoredCommands(d.getDocument(), world, "visitor", false)).toEqual({
        commands: [{ kind: "setVelocity", bodyId: "visitor", vx: 20, vy: -30 }], sounds: [{ source: sound, volume: .5 }] });
});
test("invalid rules, nonfinite commands and external audio never enter persisted state", () => {
    expect(gameplayRulesError([{ event: "eval", action: { kind: "win" } }])).not.toBeNull();
    expect(gameplayRulesError([{ event: "start", other: "any", target: "self", action: { kind: "velocity", x: NaN, y: 1 } }])).not.toBeNull();
    expect(gameplayRulesError([{ event: "start", other: "any", target: "self", action: { kind: "sound", source: "https://example.com/audio.wav", volume: 1 } }])).not.toBeNull();
});
