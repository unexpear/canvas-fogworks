/** @module LogicLayout.test @description Graph layout, viewport and wire geometry on editable behavior graphs. */
import { BehaviorGraph, BehaviorNode, behaviorLinks, starterBehaviorGraph } from "../core/document/BehaviorGraph";
import { fitLogic, freeLogicPosition, layoutLogic, logicWire, LogicPoint, MAX_ZOOM, MIN_ZOOM,
    NODE_HEIGHT, NODE_WIDTH, placeLogicGroup, zoomLogic } from "./LogicLayout";

const step = (id: string, next: string | null = null): BehaviorNode => ({ id, kind: "delay", seconds: 1, next });
const event = (id: string, next: string): BehaviorNode => ({ id, kind: "event", event: "start", other: "any", next });
const branch = (id: string, onTrue: string, onFalse: string): BehaviorNode =>
    ({ id, kind: "branch", condition: { kind: "player" }, onTrue, onFalse });

function checkLayout(graph: BehaviorGraph) {
    const positions = layoutLogic(graph);
    expect(positions.size).toBe(graph.nodes.length);
    for (const node of graph.nodes) {
        const p = positions.get(node.id)!;
        for (const id of behaviorLinks(node)) {
            if (id) expect(positions.get(id)!.x).toBeGreaterThan(p.x + NODE_WIDTH);
        }
        for (const [id, other] of positions) {
            if (id === node.id) continue;
            if (Math.abs(other.x - p.x) < NODE_WIDTH && Math.abs(other.y - p.y) < NODE_HEIGHT) {
                throw new Error(`Overlapping nodes ${id} and ${node.id}`);
            }
        }
    }
    return (id: string) => positions.get(id)!;
}

test("the starter flows left to right with its branch centred between true and false", () => {
    const graph = starterBehaviorGraph();
    const pos = checkLayout(graph);
    expect(pos("check").y).toBe(pos("interact").y);
    expect(pos("check").y).toBe((pos("win").y + pos("checkpoint").y) / 2);
    expect(pos("win").y).toBeLessThan(pos("checkpoint").y);
    const view = fitLogic(layoutLogic(graph), 800, 440);
    expect(view.zoom).toBeGreaterThan(.8);
    expect(view.x).toBeCloseTo(36);
    expect(view.y + (pos("check").y + NODE_HEIGHT / 2) * view.zoom).toBeCloseTo(220);
});

test("a shared destination follows both branches, even with a shortcut from a second event", () => {
    const graph: BehaviorGraph = { enabled: true, version: 2, nodes: [
        step("end"), step("lower", "end"), event("second", "end"), branch("test", "upper", "lower"),
        step("upper", "end"), event("first", "test"), step("loose")
    ] };
    const pos = checkLayout(graph);
    expect(pos("upper").y).toBeLessThan(pos("lower").y);
    expect(pos("loose").y).toBeGreaterThan(pos("lower").y);
    expect(layoutLogic(graph)).toEqual(layoutLogic(graph));
});

test("two paths to one node are kept together and repeat body is above continuation", () => {
    const pos = checkLayout({ enabled: true, version: 2, nodes: [
        event("start", "choose"), branch("choose", "loop", "loop"),
        { id: "loop", kind: "repeat", count: 2, body: "body", next: "done" }, step("done"), step("body")
    ] });
    expect(pos("choose").y).toBe(pos("loop").y);
    expect(pos("body").y).toBeLessThan(pos("done").y);
    expect(pos("loop").y).toBe((pos("body").y + pos("done").y) / 2);
});

test("a full 64-node chain fits on screen and 64 loose nodes occupy a grid", () => {
    const graph: BehaviorGraph = { enabled: true, version: 2,
        nodes: Array.from({ length: 64 }, (_, i) => step("n" + i, i === 63 ? null : "n" + (i + 1))) };
    const pos = checkLayout(graph);
    const view = fitLogic(layoutLogic(graph), 800, 440);
    expect(view.x + (pos("n63").x + NODE_WIDTH) * view.zoom).toBeCloseTo(764);
    const loose = checkLayout({ ...graph, nodes: graph.nodes.map(n => step(n.id)) });
    expect(loose("n63").x).toBeGreaterThan(loose("n0").x);
    expect(loose("n63").y).toBeGreaterThan(loose("n0").y);
});

test("fit centres negative coordinates and handles a hidden or empty board", () => {
    const positions = new Map([["a", { x: -500, y: -200 }]]);
    const view = fitLogic(positions, 800, 440);
    expect(view.zoom).toBe(1.12);
    expect(view.x + (-500 + NODE_WIDTH / 2) * view.zoom).toBeCloseTo(400);
    expect(view.y + (-200 + NODE_HEIGHT / 2) * view.zoom).toBeCloseTo(220);
    expect(fitLogic(positions, 0, 0)).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(fitLogic(new Map(), 800, 440)).toEqual({ x: 0, y: 0, zoom: 1 });
});

test.each([[.8, .8], [10, MAX_ZOOM], [0, MIN_ZOOM]])("zooming to %s holds the cursor still", (requested, expected) => {
    const from = { x: 20, y: -40, zoom: .5 };
    const cursor = { x: 50, y: 70 };
    const next = zoomLogic(from, cursor, requested);
    expect(next.zoom).toBe(expected);
    expect((cursor.x - next.x) / next.zoom).toBeCloseTo(60);
    expect((cursor.y - next.y) / next.zoom).toBeCloseTo(220);
});

test("a wire starts and ends exactly on the pins and bends around a reversed horizontal pair", () => {
    expect(logicWire({ x: 4, y: 0 }, { x: 100, y: 50 })).toMatch(/^M 4 0 C .+ 100 50$/);
    expect(logicWire({ x: 100, y: 40 }, { x: 0, y: 40 })).toMatch(/^M 100 40 C .+ -\d+ H 0 C .+ 0 40$/);
});

test("free placement keeps an empty drop point and finds the closest gap near existing nodes", () => {
    const positions = new Map<string, LogicPoint>([["one", { x: 0, y: 0 }]]);
    const far = { x: 600, y: -134 };
    expect(freeLogicPosition(positions, far)).toEqual(far);
    const below = freeLogicPosition(positions, { x: 0, y: 1 });
    expect(below).toEqual({ x: 0, y: NODE_HEIGHT + 16 });
    positions.set("two", below);
    expect(freeLogicPosition(positions, { x: 0, y: 1 })).toEqual({ x: 0, y: -NODE_HEIGHT - 16 });
    expect(freeLogicPosition(positions, { x: -NODE_WIDTH, y: 1 })).toEqual({ x: -NODE_WIDTH - 16, y: 1 });
});

test("pasting preserves relative positions without overlaps, including negative or fractional coordinates", () => {
    const group = new Map([["a",{x:-310.5,y:200}],["b",{x:-60,y:-20.5}]]);
    const empty = placeLogicGroup(new Map(),group);
    expect(empty.get("a")).toEqual({x:0,y:220.5});
    expect(empty.get("b")).toEqual({x:250.5,y:0});
    const original = layoutLogic(starterBehaviorGraph());
    const pasted = placeLogicGroup(original,group);
    expect(pasted.size).toBe(original.size+2);
    const a = pasted.get("a")!, b = pasted.get("b")!;
    expect([b.x-a.x,b.y-a.y]).toEqual([250.5,-220.5]);
    for (const {x,y} of original.values()) for (const p of [a,b])
        expect(Math.abs(p.x-x)>=NODE_WIDTH+16 || Math.abs(p.y-y)>=NODE_HEIGHT+16).toBe(true);
});
