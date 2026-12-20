/** @jest-environment jsdom */
/** @module LogicCanvas.test @description Editing a visual script via canvas pins, pointer gestures and the node menu. */
import React, { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { behaviorGraphError, starterBehaviorGraph } from "../core/document/BehaviorGraph";
import { LogicCanvas, LogicCanvasHandle } from "./LogicCanvas";
import { addLogicNode, connectLogic, logicCatalog } from "./LogicModel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createBoard() {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const ref = createRef<LogicCanvasHandle>();
    const items = logicCatalog();
    let graph = starterBehaviorGraph();
    function Board({ name }: { name: string }) {
        const [selected, pick] = useState<string[]>([]);
        const [value, setValue] = useState(graph);
        const commit = (next: typeof graph) => {
            expect(behaviorGraphError(next)).toBeNull();
            graph = next;
            setValue(next);
        };
        return <LogicCanvas ref={ref} key={name} layoutKey={name} graph={value} items={items}
            selected={selected} onPick={pick} visited={[]}
            onConnect={({ id, port }, target) => commit(connectLogic(value, id, port, target))}
            onAdd={(item, from) => {
                const added = addLogicNode(value, item, from);
                commit(added.graph);
                pick([added.id]);
                return added.id;
            }}/>;
    }
    const get = (selector: string) => {
        const el = host.querySelector<HTMLElement>(selector);
        if (!el) throw new Error("Missing control " + selector);
        return el;
    };
    return {
        host, ref, get,
        node: (id: string) => graph.nodes.find(node => node.id === id),
        render: (name: string) => act(() => root.render(<Board name={name}/>)),
        dispose() { act(() => root.unmount()); host.remove(); }
    };
}

let board: ReturnType<typeof createBoard>;
beforeEach(() => {
    localStorage.clear();
    board = createBoard();
    board.render("goal");
});
afterEach(() => { board.dispose(); localStorage.clear(); });

// jsdom exposes pointer coordinates through MouseEvent and has no native hit testing.
function pointer(selector: string, type: string, x: number, y: number, shiftKey = false) {
    act(() => {
        board.get(selector).dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, button: type === "contextmenu" ? 2 : 0, clientX: x, clientY: y, shiftKey
        }));
    });
}
const canvas = "[data-logic-canvas]";
const card = (id: string) => `[data-logic-node="${id}"]`;
const pin = (port: string) => `[data-output="${port}"]`;
const wire = (port: string) => `[data-wire="${port}"]`;
const click = (selector: string) => act(() => board.get(selector).click());
const position = (id: string) => {
    const { left, top } = board.get(card(id)).style;
    return [parseFloat(left), parseFloat(top)];
};

test("dragging to an input rewires just that output, and the wire or pin menu can disconnect it", () => {
    const original = board.get(wire("check.onTrue")).getAttribute("d");
    pointer(pin("check.onTrue"), "pointerdown", 650, 130);
    pointer(canvas, "pointermove", 680, 190);
    expect(board.host.querySelector("path[stroke-dasharray]")).not.toBeNull();
    pointer('[data-input="checkpoint"]', "pointerup", 696, 216);
    expect(board.node("check")).toMatchObject({ onTrue: "checkpoint", onFalse: "checkpoint" });
    expect(board.get(wire("check.onTrue")).getAttribute("d")).not.toBe(original);
    expect(board.host.querySelector("path[stroke-dasharray]")).toBeNull();
    pointer(wire("check.onTrue"), "contextmenu", 680, 190);
    expect(board.node("check")).toMatchObject({ onTrue: null, onFalse: "checkpoint" });
    expect(board.host.querySelector(wire("check.onTrue"))).toBeNull();
    expect(board.host.querySelector(".lg-popup")).toBeNull();
    click(pin("check.onTrue"));
    click('[data-input="win"]');
    expect(board.node("check")).toMatchObject({ onTrue: "win" });
    pointer(pin("check.onTrue"), "contextmenu", 650, 130);
    expect(board.node("check")).toMatchObject({ onTrue: null });
});

test("dropping a wire on empty space inserts a compatible node and retains the existing path", () => {
    pointer(pin("check.onFalse"), "pointerdown", 650, 158);
    pointer(canvas, "pointerup", 600, 450);
    expect(board.get(".lg-popup").textContent).toContain("Connect new node");
    expect(board.host.querySelector('[data-logic-item="event-start"]')).toBeNull();
    click('[data-logic-item="delay"]');
    expect(board.node("check")).toMatchObject({ onTrue: "win", onFalse: "delay1" });
    expect(board.node("delay1")).toMatchObject({ next: "checkpoint" });
    expect(board.get(wire("delay1.next"))).toBeDefined();
    expect(board.host.querySelector(".lg-popup")).toBeNull();
    pointer(canvas, "contextmenu", 220, 430);
    click('[data-logic-item="event-start"]');
    expect(board.node("event1")).toMatchObject({ event: "start", next: null });
});

test("keyboard search inserts an enabled result and leaves an unavailable assignment untouched", () => {
    pointer(canvas, "contextmenu", 500, 400);
    const input = board.get('[aria-label="Search compatible nodes"]');
    const search = (value: string) => {
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    };
    search("Set variable");
    expect(board.node("assign1")).toBeUndefined();
    expect(board.host.contains(input)).toBe(true);
    search("on start");
    expect(board.node("event1")).toMatchObject({ kind: "event", event: "start" });
    expect(board.host.contains(input)).toBe(false);
});

test("dragging a card at 2× zoom moves its wire and saves only this actor's layout", () => {
    const original = board.node("count");
    const wireBefore = board.get(wire("interact.next")).getAttribute("d");
    const [x, y] = position("count");
    act(() => board.ref.current!.zoom(2));
    pointer(card("count"), "pointerdown", 500, 160);
    pointer(canvas, "pointermove", 540, 80);
    pointer(canvas, "pointerup", 540, 80);
    expect(position("count")).toEqual([x + 20, y - 40]);
    expect(board.get(wire("interact.next")).getAttribute("d")).not.toBe(wireBefore);
    expect(board.node("count")).toBe(original);
    board.render("door");
    expect(position("count")).toEqual([x, y]);
    board.render("goal");
    expect(position("count")).toEqual([x + 20, y - 40]);
    click('[title="Arrange nodes from left to right"]');
    expect(position("count")).toEqual([x, y]);
});

test("a final pointer move batched with release persists the same position shown on screen", () => {
    const [x, y] = position("count");
    pointer(card("count"), "pointerdown", 250, 100);
    act(() => {
        pointer(canvas, "pointermove", 325, 220);
        pointer(canvas, "pointerup", 325, 220);
    });
    const moved = position("count");
    expect(moved).toEqual([x + 75, y + 120]);
    board.render("door");
    board.render("goal");
    expect(position("count")).toEqual(moved);
});

test("Shift-drag selects cards in either direction at zoom, then a drag moves the entire selection", () => {
    const selected = () => [...board.host.querySelectorAll<HTMLElement>(".lg-card.chosen")].map(el=>el.dataset.logicNode);
    const before = ["count","check","win"].map(position);
    act(()=>board.ref.current!.zoom(2));
    pointer(canvas, "pointerdown", 1320, 405, true);
    pointer(canvas, "pointermove", 440, 95);
    expect(board.get(".lg-marquee").style.width).toBe("880px");
    expect(selected()).toEqual(["count","check"]);
    pointer(canvas,"pointerup",440,95);
    expect(board.host.querySelector(".lg-marquee")).toBeNull();
    expect(selected()).toEqual(["count","check"]);
    pointer(card("count"), "pointerdown", 550, 220);
    pointer(canvas,"pointermove",630,270);
    expect(position("count")).toEqual([before[0][0]+40,before[0][1]+25]);
    expect(position("check")).toEqual([before[1][0]+40,before[1][1]+25]);
    expect(position("win")).toEqual(before[2]);
    act(()=>board.ref.current!.cancel());
    expect(["count","check","win"].map(position)).toEqual(before);
    pointer(card("check"),"pointerdown",940,220);
    pointer(canvas,"pointerup",990,320);
    expect(position("count")).toEqual([before[0][0]+25,before[0][1]+50]);
    expect(position("check")).toEqual([before[1][0]+25,before[1][1]+50]);
    expect(selected()).toEqual(["count","check"]);
    pointer(card("check"),"pointerdown",990,320,true);
    expect(selected()).toEqual(["count"]);
    pointer(canvas,"pointerdown",990,320,true);
    pointer(canvas,"pointermove",1990,520);
    act(()=>board.ref.current!.cancel());
    expect(selected()).toEqual(["count"]);
    pointer(canvas,"pointerdown",1500,800);
    pointer(canvas,"pointerup",1500,800);
    expect(selected()).toEqual([]);
    board.render("other");
    board.render("goal");
    expect(position("count")).toEqual([before[0][0]+25,before[0][1]+50]);
    expect(position("check")).toEqual([before[1][0]+25,before[1][1]+50]);
});

test("Escape cancels wire, menu and move gestures, leaving a later pointer release harmless", () => {
    const cancel = (expected: boolean) => act(() => { expect(board.ref.current!.cancel()).toBe(expected); });
    cancel(false);
    pointer(pin("count.next"), "pointerdown", 420, 144);
    cancel(true);
    pointer('[data-input="win"]', "pointerup", 696, 72);
    expect(board.node("count")).toMatchObject({ next: "check" });
    pointer(canvas, "contextmenu", 200, 400);
    cancel(true);
    expect(board.host.querySelector(".lg-popup")).toBeNull();
    const before = position("count");
    pointer(card("count"), "pointerdown", 250, 100);
    pointer(canvas, "pointermove", 300, 120);
    expect(position("count")).not.toEqual(before);
    cancel(true);
    pointer(canvas, "pointerup", 300, 120);
    expect(position("count")).toEqual(before);
    cancel(false);
});
