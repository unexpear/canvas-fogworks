/** @module LogicPreview.test @description Isolated event trials, graph paths, virtual delay bounds and restart behavior. */
import { BehaviorGraph, BehaviorNode, starterBehaviorGraph } from "../core/document/BehaviorGraph";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { runLogicPreview } from "./LogicPreview";

function fixture(graph: BehaviorGraph) {
    const doc = gameReference();
    const owner = "goal";
    const actor = doc.nodes.get(owner)!;
    doc.nodes.set(owner, { ...actor, entity: { behavior: graph } });
    const event = graph.nodes.find((n): n is Extract<BehaviorNode, { kind: "event" }> => n.kind === "event")!;
    return { doc, owner, event };
}

test.each(["2d", "3d"] as const)("%s starter trial takes both branches, keeps its own counters and leaves no authored changes", profile => {
    const { doc, owner, event } = fixture(starterBehaviorGraph());
    const before = serializeDocument(doc);
    const first = runLogicPreview(doc, owner, event, undefined, profile);
    const second = runLogicPreview(doc, owner, event, first, profile);
    const third = runLogicPreview(doc, owner, event, second, profile);
    expect(first.nodeIds).toEqual(["interact", "count", "check", "checkpoint"]);
    expect(first.message).toBe("uses = 1 · Checkpoint");
    expect(first.tallies.get("uses")).toBe(1);
    expect(third.message).toBe("uses = 3 · Win");
    expect(third.nodeIds).toEqual(["interact", "count", "check", "win"]);
    expect(third.trace[2].detail).toBe("branch true");
    expect(third.runs).toBe(3);
    expect(runLogicPreview(doc, owner, event, undefined, profile).runs).toBe(1);
    expect(serializeDocument(doc)).toBe(before);
});

test("a shared graph on a hidden template can be tested and editing it resets trial state", () => {
    const graph = starterBehaviorGraph();
    const { doc, owner, event } = fixture(graph);
    doc.behaviorAssets = [{ id: "shared", name: "Shared", graph }];
    doc.nodes.set(owner, { ...doc.nodes.get(owner)!, hidden: true, entity: { behaviorAssetId: "shared" } });
    const first = runLogicPreview(doc, owner, event);
    expect(first.tallies.get("uses")).toBe(1);
    doc.behaviorAssets[0].graph = { ...graph, nodes: [ { ...event, next: "win" }, graph.nodes[3] ] };
    const after = runLogicPreview(doc, owner, event, first);
    expect(after.runs).toBe(1);
    expect(after.tallies.size).toBe(0);
    expect(after.message).toBe("Win");
    expect(doc.nodes.get(owner)?.hidden).toBe(true);
});

test("the preview advances virtual time through repeated delays without truncating the highlighted path", () => {
    const { doc, owner, event } = fixture({ version: 2, enabled: true, nodes: [
        { id: "play", kind: "event", event: "start", other: "any", next: "repeat" },
        { id: "repeat", kind: "repeat", count: 100, body: "wait", next: "finish" },
        { id: "wait", kind: "delay", seconds: 60, next: "score" },
        { id: "score", kind: "action", target: "self", action: { kind: "score", key: "points" }, next: null },
        { id: "finish", kind: "action", target: "self", action: { kind: "win" }, next: null }
    ] });
    const result = runLogicPreview(doc, owner, event);
    expect(result.error).toBeUndefined();
    expect(result.time).toBe(6000);
    expect(result.tallies.get("points")).toBe(100);
    expect(result.trace).toHaveLength(203);
    expect(result.nodeIds.slice(0, 4)).toEqual(["play", "repeat", "wait", "score"]);
    expect(result.nodeIds.slice(-3)).toEqual(["wait", "score", "finish"]);
});

test("a retired actor can fire a delayed event without triggering a different update handler", () => {
    const { doc, owner, event } = fixture({ version: 3, enabled: true, nodes: [
        { id: "removed", kind: "event", event: "despawn", other: "any", next: "wait" },
        { id: "wait", kind: "delay", seconds: 1, next: "score" },
        { id: "score", kind: "action", target: "self", action: { kind: "score", key: "removed" }, next: null },
        { id: "update", kind: "event", event: "update", other: "any", next: "score" }
    ] });
    const result = runLogicPreview(doc, owner, event);
    expect(result.nodeIds).toEqual(["removed", "wait", "score"]);
    expect(result.time).toBe(1);
    expect(result.tallies.get("removed")).toBe(1);
});

test("self-signals use the scheduler's named-event matching and typed values persist until reset", () => {
    const { doc, owner, event } = fixture({ version: 4, enabled: true, nodes: [
        { id: "begin", kind: "event", event: "start", other: "any", next: "send" },
        { id: "send", kind: "emit", target: "self", name: "ping", next: null },
        { id: "ping", kind: "event", event: "custom", name: "ping", other: "any", next: "increment" },
        { id: "increment", kind: "assign", scope: "game", variable: "health", operation: "add", value: { kind: "literal", value: 1 }, next: "check" },
        { id: "check", kind: "compare", operator: "equal", left: { kind: "variable", scope: "game", id: "health" },
            right: { kind: "literal", value: 2 }, onTrue: "success", onFalse: null },
        { id: "success", kind: "action", target: "self", action: { kind: "win" }, next: null }
    ] });
    doc.gameplayVariables = [{ id: "health", scope: "game", type: "number", initial: 0 }];
    const first = runLogicPreview(doc, owner, event);
    const second = runLogicPreview(doc, owner, event, first);
    expect(first.data?.game.get("health")).toBe(1);
    expect(first.message).toBe("game.health = 1");
    expect(second.data?.game.get("health")).toBe(2);
    expect(first.nodeIds).toEqual(["begin", "send", "ping", "increment", "check"]);
    expect(second.nodeIds).toContain("success");
});

test("bounded trials report runaway repeats and validation failures in the editor", () => {
    const { doc, owner, event } = fixture({ version: 2, enabled: true, nodes: [
        { id: "play", kind: "event", event: "start", other: "any", next: "outer" },
        { id: "outer", kind: "repeat", count: 100, body: "inner", next: null },
        { id: "inner", kind: "repeat", count: 100, body: "delay", next: null },
        { id: "delay", kind: "delay", seconds: 1, next: null }
    ] });
    const result = runLogicPreview(doc, owner, event);
    expect(result.error).toContain("512 steps");
    expect(result.trace).toHaveLength(512);
    doc.nodes.get(owner)!.entity!.behavior = { version: 1, enabled: true, nodes: [event] };
    expect(runLogicPreview(doc, owner, event).error).toContain("missing destination");
    doc.nodes.get(owner)!.entity!.behavior = { ...starterBehaviorGraph(), enabled: false };
    expect(runLogicPreview(doc, owner, event).error).toContain("Enable");
});

test("a function trial shows the call on the canvas, preserves the nested trace and stops time at victory", () => {
    const { doc, owner, event } = fixture({ version: 5, enabled: true, nodes: [
        { id: "play", kind: "event", event: "start", other: "any", next: "call" },
        { id: "call", kind: "call", functionId: "finish", inputs: [], outputs: [], next: "win" },
        { id: "win", kind: "action", target: "self", action: { kind: "win" }, next: "wait" },
        { id: "wait", kind: "delay", seconds: 3, next: "late" },
        { id: "late", kind: "action", target: "self", action: { kind: "score", key: "late" }, next: null }
    ] });
    doc.behaviorFunctions = [{ id: "finish", name: "Finish", inputs: [], outputs: [], locals: [], entry: "hold", nodes: [
        { id: "hold", kind: "delay", seconds: 2, next: "return" },
        { id: "return", kind: "return", values: [] }
    ] }];
    const result = runLogicPreview(doc, owner, event);
    expect(result.message).toBe("Win");
    expect(result.time).toBe(2);
    expect(result.trace.map(point => point.node)).toContain("finish/hold");
    expect(result.nodeIds).toEqual(["play", "call", "win", "wait"]);
    expect(result.tallies.size).toBe(0);
});

test.each(["2d", "3d"] as const)("%s cannot simulate a player interacting with itself, including shared graphs", profile => {
    const graph = starterBehaviorGraph();
    const { doc, event } = fixture(graph);
    const entity = doc.nodes.get("player")!.entity!;
    doc.behaviorAssets = [{ id: "shared", name: "Shared", graph }];
    entity.behaviorAssetId = "shared";
    let preview = runLogicPreview(doc, "player", event, undefined, profile);
    for (let i=0; i<2; i++) preview = runLogicPreview(doc, "player", event, preview, profile);
    expect(preview.error).toContain("nearby object");
    expect(preview.tallies.size).toBe(0);
    expect(preview.nodeIds).toEqual([]);
    expect(preview.message).not.toContain("Win");
});
