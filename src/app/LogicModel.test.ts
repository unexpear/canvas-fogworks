/** @module LogicModel.test @description Graph authoring examples and typed edits exercised against both simulation paths. */
import { BehaviorGraph, behaviorGraphError, behaviorLinks } from "../core/document/BehaviorGraph";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { BehaviorFunction } from "../core/document/BehaviorFunctions";
import { behaviorDataBindingsError } from "../core/document/BehaviorDataBindings";
import { GameplayVariable } from "../core/document/GameplayData";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { worldFrom, NO_INPUT } from "../core/runtime/World";
import { world3DFrom, stepWorld3D } from "../core/runtime/World3D";
import { interactGameplay2D, stepGameplay } from "../core/runtime/GameplaySession";
import { interact3D } from "../core/runtime/Gameplay3D";
import {
    addLogicNode, connectLogic, removeLogicNode, removeLogicNodes, pasteLogicNodes,
    logicCatalog, logicPorts, logicPresets, logicTitle, logicSummary, logicVersion
} from "./LogicModel";

const variables: GameplayVariable[] = [{ id: "coins", type: "number", scope: "game", initial: 7 }];
const functions: BehaviorFunction[] = [{
    id: "first", name: "First", inputs: [], outputs: [{ id: "reward", type: "number" }], locals: [], entry: "award",
    nodes: [{ id: "award", kind: "return", values: [{ id: "reward", value: { kind: "literal", value: 1 } }] }]
}];
const empty: BehaviorGraph = { version: 1, enabled: true, nodes: [] };
const library = logicCatalog(variables, functions);
const item = (id: string) => library.find(i => i.id === id)!;
const preset = (id: string) => logicPresets.find(i => i.id === id)!.create();

test("every catalog item creates a valid typed node with the same pins and order as the execution model", () => {
    expect(new Set(library.map(item => item.id)).size).toBe(library.length);
    expect(new Set(library.map(item => item.kind))).toEqual(new Set([
        "event", "action", "branch", "delay", "repeat", "emit", "compare", "assign", "call"
    ]));
    for (const entry of library) {
        expect(entry.disabled).toBeUndefined();
        const { graph, id } = addLogicNode(empty, entry);
        const node = graph.nodes[0];
        expect(node).toMatchObject({ id, kind: entry.kind });
        expect(behaviorGraphError(graph)).toBeNull();
        expect(behaviorDataBindingsError(graph, variables, [], functions)).toBeNull();
        expect(logicPorts(node).map(port => port.target)).toEqual(behaviorLinks(node));
        expect(logicTitle(node)).toBe(entry.title);
        expect(logicSummary(node)).toBeTruthy();
    }
    expect(empty.nodes).toHaveLength(0);
});

test("data and function actions explain missing declarations and bind matching fields", () => {
    const basic = logicCatalog([], functions);
    expect(basic.find(i => i.id === "assign")?.disabled).toContain("variable");
    expect(basic.find(i => i.id === "call")?.disabled).toContain("matching");
    expect(logicCatalog().find(i => i.id === "call")?.disabled).toContain("function");
    expect(item("assign").create("a")).toMatchObject({ variable: "coins", value: { kind: "literal", value: 7 } });
    expect(item("call").create("f")).toMatchObject({ functionId: "first", outputs: [
        { id: "reward", target: { kind: "variable", scope: "game", id: "coins" } }
    ] });
});

test("a new node inserted on a wire preserves its destination and promotes the graph without mutating the input", () => {
    const input = preset("interact"), original = JSON.stringify(input);
    const delay = addLogicNode(input, item("delay"), { id: "check", port: "onFalse" });
    expect(delay.graph.version).toBe(2);
    expect(delay.graph.nodes.find(n => n.id === "check")).toMatchObject({ onTrue: "win", onFalse: delay.id });
    expect(delay.graph.nodes.find(n => n.id === delay.id)).toMatchObject({ next: "checkpoint" });
    const test = addLogicNode(delay.graph, item("branch"), { id: "check", port: "onTrue" });
    expect(test.graph.nodes.find(n => n.id === test.id)).toMatchObject({ onTrue: "win", onFalse: null });
    const signal = addLogicNode(test.graph, item("emit"), { id: delay.id, port: "next" });
    expect(signal.graph.version).toBe(3);
    const compare = addLogicNode(signal.graph, item("compare"));
    expect(compare.graph.version).toBe(4);
    const call = addLogicNode(compare.graph, item("call"));
    expect(call.graph.version).toBe(5);
    expect(behaviorGraphError(call.graph)).toBeNull();
    expect(logicVersion(removeLogicNode(call.graph, call.id))).toBe(5);
    expect(JSON.stringify(input)).toBe(original);
});

test("a new event starts an independent path and invalid connections are refused by graph validation", () => {
    const input = preset("interact");
    const { graph, id } = addLogicNode(input, item("event-custom"), { id: "count", port: "next" });
    expect(graph.version).toBe(3);
    expect(graph.nodes.find(n => n.id === "count")).toMatchObject({ next: "check" });
    expect(connectLogic(graph, "count", "body", "win")).toBe(graph);
    expect(connectLogic(graph, "count", "next", "check")).toBe(graph);
    expect(behaviorGraphError(connectLogic(graph, "count", "next", id))).toContain("event");
    expect(behaviorGraphError(connectLogic(graph, "check", "onTrue", "count"))).toContain("cycle");
    expect(behaviorGraphError(connectLogic(graph, "count", "next", "missing"))).toContain("missing");
    expect(connectLogic(graph, "count", "next", null).nodes.find(n => n.id === "count")).toMatchObject({ next: null });
    expect(behaviorGraphError(graph)).toBeNull();
});

test("removal clears all incoming repeat, branch and comparison wires and leaves other paths intact", () => {
    let graph = preset("interact");
    for (const key of ["repeat", "compare"]) {
        const added = addLogicNode(graph, item(key));
        graph = added.graph;
        const node = graph.nodes.find(n => n.id === added.id)!;
        for (const port of logicPorts(node)) graph = connectLogic(graph, node.id, port.key, "win");
    }
    const cleaned = removeLogicNode(graph, "win");
    expect(behaviorGraphError(cleaned)).toBeNull();
    for (const kind of ["repeat", "compare"]) {
        expect(behaviorLinks(cleaned.nodes.find(n => n.kind === kind)!)).toEqual([null, null]);
        expect(behaviorLinks(graph.nodes.find(n => n.kind === kind)!)).toEqual(["win", "win"]);
    }
    expect(cleaned.nodes.find(n => n.id === "check")).toMatchObject({ onTrue: null, onFalse: "checkpoint" });
});

test("paste maps forward and shared outputs, clears external targets even on ID collisions and preserves typed values", () => {
    const source: BehaviorGraph = { version: 5, enabled: true, nodes: [
        { id:"loop",kind:"repeat",count:2,body:"check",next:"delay1" },
        { id:"check",kind:"branch",condition:{kind:"counter",key:"delay1",atLeast:3},onTrue:"delay1",onFalse:"outside" },
        { id:"delay1",kind:"delay",seconds:2,next:"call" },
        item("call").create("call"),
        item("assign").create("coins")
    ] };
    const target: BehaviorGraph = { version: 2, enabled: false, nodes: [
        {id:"delay1",kind:"delay",seconds:1,next:"outside"},
        {id:"outside",kind:"delay",seconds:1,next:null}
    ] };
    const {graph, ids} = pasteLogicNodes(target, source.nodes);
    expect(behaviorGraphError(graph)).toBeNull();
    expect(behaviorDataBindingsError(graph,variables,[],functions)).toBeNull();
    expect(behaviorDataBindingsError(graph,[],[],functions)).toBeTruthy();
    expect(graph).toMatchObject({enabled:false,version:5});
    expect(graph.nodes.slice(0,2)).toEqual(target.nodes);
    expect(ids.get("delay1")).toBe("delay2");
    expect(graph.nodes[2]).toMatchObject({id:"repeat1",body:"branch1",next:"delay2"});
    expect(graph.nodes[3]).toMatchObject({onTrue:"delay2",onFalse:null,condition:{key:"delay1"}});
    expect(graph.nodes[4]).toMatchObject({next:"call1"});
    expect(graph.nodes[5]).toMatchObject({functionId:"first"});
    expect(graph.nodes[6]).toMatchObject({variable:"coins"});
    if (graph.nodes[3].kind==="branch" && source.nodes[1].kind==="branch")
        expect(graph.nodes[3].condition).not.toBe(source.nodes[1].condition);
    const cleaned = removeLogicNodes(graph,new Set(["delay2","branch1"]));
    expect(cleaned.nodes[2]).toMatchObject({body:null,next:null});
    expect(behaviorGraphError(cleaned)).toBeNull();
    expect(source.nodes[1]).toMatchObject({onTrue:"delay1",onFalse:"outside"});
});

function scene(id: string) {
    const doc2 = gameReference(), actor = doc2.nodes.get("goal")!, player = doc2.nodes.get("player")!;
    doc2.nodes.set("goal", { ...actor, geometry: { ...player.geometry, width: 100, height: 100 },
        entity: { behavior: preset(id) } });
    const doc3 = gameplayFixture(), lever = doc3.nodes.get("lever")!;
    doc3.nodes.set("lever", { ...lever, entity: { behavior: preset(id) }, spatial3d: { ...lever.spatial3d!,
        transform: { ...lever.spatial3d!.transform, position: { x: 0, y: 0, z: 0 } },
        collider: { kind: "box", halfExtents: { x: 1, y: 1, z: 1 } } } });
    return { doc2, doc3 };
}

const input = { controlled: "player", input: NO_INPUT };
test("the pickup and checkpoint recipes work in both physics engines", () => {
    for (const recipe of ["pickup", "checkpoint"]) {
        const { doc2, doc3 } = scene(recipe);
        const world2 = stepGameplay(doc2, worldFrom(doc2), input).world;
        const world3 = stepWorld3D(doc3, world3DFrom(doc3));
        if (recipe === "pickup") {
            expect(world2.tallies.get("points")).toBe(1);
            expect(world3.tallies?.get("points")).toBe(1);
            expect(world2.despawned.has("goal")).toBe(true);
            expect(world3.despawned?.has("lever")).toBe(true);
        } else {
            expect(world2.checkpoint?.playerId).toBe("player");
            expect(world3.checkpoint?.playerId).toBe("player");
        }
    }
});

test("the interaction recipe wins on the third use in 2D and 3D", () => {
    const { doc2, doc3 } = scene("interact");
    let world2 = worldFrom(doc2), world3 = world3DFrom(doc3);
    for (let i = 1; i <= 3; i++) {
        world2 = interactGameplay2D(doc2, world2, "player").world;
        world3 = interact3D(doc3, world3, "player");
        expect(world2.tallies.get("uses")).toBe(i);
        expect(world2.outcome).toBe(i === 3 ? "won" : "running");
        expect(world3.outcome).toBe(world2.outcome);
    }
});

test("the timer recipe waits three seconds of simulation time", () => {
    const { doc2, doc3 } = scene("timer");
    let world2 = worldFrom(doc2), world3 = world3DFrom(doc3);
    for (let i = 0; i < 180; i++) {
        world2 = stepGameplay(doc2, world2, input).world;
        world3 = stepWorld3D(doc3, world3);
    }
    expect(world2.outcome).toBe("running");
    expect(world3.outcome).toBe("running");
    expect(stepGameplay(doc2, world2, input).world.outcome).toBe("won");
    expect(stepWorld3D(doc3, world3).outcome).toBe("won");
});

test("a graph wired from a blank canvas scores inside a loop and branches after completion in a saved game", () => {
    const start = addLogicNode(empty, item("event-start"));
    const loop = addLogicNode(start.graph, item("repeat"), { id: start.id, port: "next" });
    const score = addLogicNode(loop.graph, item("action-score"), { id: loop.id, port: "body" });
    const check = addLogicNode(score.graph, item("branch-counter"), { id: loop.id, port: "next" });
    const win = addLogicNode(check.graph, item("action-win"), { id: check.id, port: "onTrue" });
    const lose = addLogicNode(win.graph, item("action-lose"), { id: check.id, port: "onFalse" });
    expect(lose.id).not.toBe(win.id);
    const scene = gameReference();
    scene.nodes.get("goal")!.entity = { behavior: lose.graph };
    const doc = deserializeDocument(serializeDocument(scene));
    const world = stepGameplay(doc, worldFrom(doc), input).world;
    expect(world.tallies.get("uses")).toBe(3);
    expect(world.outcome).toBe("won");
});
