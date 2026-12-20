/** @jest-environment jsdom */
/** @module player.test @description Desktop keyboard events reaching the offline 2D simulation. */
import { gameReference } from "../core/examples/ReferenceProjects";
import { serializeDocument } from "../core/document/Serializer";
import * as gameplay from "../core/runtime/GameplaySession";
import * as renderer from "../renderer/RenderModel";

jest.mock("../renderer/emitCanvas", () => ({ emitCanvas: jest.fn() }));

const step = jest.spyOn(gameplay, "stepGameplay");
const interact = jest.spyOn(gameplay, "interactGameplay2D");
let frame: FrameRequestCallback;
let now = 0;
const click = (id: string) => document.getElementById(id)!.click();
const key = (code: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init }));
function input() {
    step.mockClear();
    frame(now += 20);
    expect(step).toHaveBeenCalled();
    return step.mock.calls[0][2].input;
}

beforeAll(() => {
    document.body.innerHTML = `<script id="project" type="application/json"></script><canvas id="game"></canvas>
        <span id="status"></span><button id="start"></button><button id="respawn"></button>
        <button id="input-settings"></button><div id="input-settings-panel" hidden></div><input>`;
    const doc = gameReference();
    Object.assign(doc.nodes.get("player")!, {
        type: "core.image", src: "data:image/png;base64,AA==", sourceRect: { x: 0, y: 0, width: 24, height: 24 },
        userData: { "vde.walk": { type: "string", value: "3" } }
    });
    doc.nodes.set("backdrop", { ...doc.nodes.get("floor")!, id: "backdrop", entity: undefined, depth: 1 });
    doc.rootNodeUuids.push("backdrop");
    document.getElementById("project")!.textContent = JSON.stringify({
        entry: "one", levels: { one: { content: serializeDocument(doc), links: {} } }
    });
    jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    jest.spyOn(performance, "now").mockImplementation(() => now);
    window.requestAnimationFrame = callback => { frame = callback; return 1; };
    require("./index");
});
beforeEach(() => { interact.mockClear(); click("start"); });

test("a hidden Controls panel cannot capture a key, and cancel leaves no movement held", () => {
    key("KeyD");
    expect(input()?.right).toBe(true);
    click("input-settings");
    document.querySelector<HTMLButtonElement>('[aria-label="Add a key for Move left"]')!.click();
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" }));
    click("input-settings");
    key("KeyF");
    expect(interact).toHaveBeenCalledTimes(1);
    expect(input()?.right).toBe(false);
    expect(localStorage.length).toBe(0);
});

test("respawn and visibility loss clear movement until another physical press", () => {
    key("KeyD");
    click("respawn");
    expect(key("KeyD", { repeat: true })).toBe(false);
    expect(input()?.right).toBe(false);
    key("KeyD");
    expect(input()?.right).toBe(true);
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(true);
    try { document.dispatchEvent(new Event("visibilitychange")); }
    finally { hidden.mockRestore(); }
    key("KeyD", { repeat: true });
    expect(input()?.right).toBe(false);
});

test("typing and browser shortcuts bypass gameplay but focused fields still release keys", () => {
    const field = document.querySelector("input")!;
    expect(key("KeyF", { ctrlKey: true })).toBe(true);
    expect(key("KeyF", {}, field)).toBe(true);
    expect(interact).not.toHaveBeenCalled();
    key("KeyD");
    expect(input()?.right).toBe(true);
    field.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD", ctrlKey: true, bubbles: true }));
    expect(input()?.right).toBe(false);
});

test("a jump tapped between simulation steps is delivered once, unless Play was reset", () => {
    const tap = () => {
        key("Space");
        window.dispatchEvent(new KeyboardEvent("keyup", { code:"Space" }));
    };
    tap();
    expect(input()?.jump).toBe(true);
    expect(input()?.jump).toBe(false);
    tap();
    click("respawn");
    expect(input()?.jump).toBe(false);
});


test("the offline player advances walk crops and positions each depth layer after following the player", () => {
    const frames = jest.spyOn(renderer, "buildRenderModel");
    try {
        key("KeyD");
        for (let i = 0; i < 30; i++) frame(now += 20);
        const crops = new Set(frames.mock.calls.map(([,doc]) => doc.nodes.get("player")?.sourceRect?.x));
        expect(crops).toEqual(new Set([0, 24, 48]));
        const [,visual,{viewport}] = frames.mock.calls[frames.mock.calls.length - 1];
        expect(viewport.x).toBeGreaterThan(0);
        expect(visual.nodes.get("backdrop")?.geometry.x).toBeCloseTo(viewport.x / 2);
        expect(visual.nodes.get("floor")?.geometry.x).toBe(0);
    } finally {
        window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" }));
        frames.mockRestore();
    }
});
