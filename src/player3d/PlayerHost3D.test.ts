/** @jest-environment jsdom */
/** @module PlayerHost3D.test @description Browser player controls, key state, failure latching and disposal. */
import { mountPlayer3D, playerInput3D } from "./PlayerHost3D";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { RuntimeAudio } from "../runtime/RuntimeAudio";
import { disposeWebGL3D, emitWebGL3D } from "../renderer/emitWebGL3D";
import { createEmptyDocument } from "../core/document/Document";
import type { Node } from "../core/document/Node";
import { world3DFrom } from "../core/runtime/World3D";
jest.mock("../renderer/emitWebGL3D", () => ({ emitWebGL3D: jest.fn(() => true), disposeWebGL3D: jest.fn(), lastWebGL3DFailure: () => "GPU unavailable" }));
jest.mock("../runtime/RuntimeAudio", () => ({
    RuntimeAudio: jest.fn().mockImplementation(() => ({
        unlock: jest.fn(async () => true), play: jest.fn(async () => true), stop: jest.fn(), dispose: jest.fn()
    }))
}));
let session: any, tick: FrameRequestCallback, dispose: () => void;
beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks(); (emitWebGL3D as jest.Mock).mockReturnValue(true);
    document.body.innerHTML = '<button id="start"></button><button id="pause"></button><button id="stop"></button><button id="retry"></button><p id="status"></p><canvas id="scene"></canvas>';
    window.requestAnimationFrame = jest.fn(callback => { tick = callback; return 1; }); window.cancelAnimationFrame = jest.fn();
    session = { status: "running", filePath: "entry", error: null, world: { outcome: "running" },
        advance: jest.fn(), frame: jest.fn(() => ({})), start: jest.fn(async () => true), restart: jest.fn(async () => true),
        pause: jest.fn(() => { session.status = "paused"; }), resume: jest.fn(() => { session.status = "running"; }),
        stop: jest.fn(() => { session.status = "stopped"; }), followTransition: jest.fn(async () => true),
        takeSounds: jest.fn(() => []), document: null };
    dispose = mountPlayer3D(session as PlayerSession3D);
});
afterEach(() => dispose());
const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();
const key = (type: string, code: string) => window.dispatchEvent(new KeyboardEvent(type, { code }));

test("opposing keys cancel and duplicate aliases never exceed axis bounds", () => {
    expect(playerInput3D(new Set(["KeyD", "ArrowRight", "KeyW", "ShiftLeft"]))).toEqual({ x: 1, y: 0, z: -1, speed: 7 });
    expect(playerInput3D(new Set(["KeyA", "KeyD", "KeyQ", "KeyE"]))).toEqual({ x: 0, y: 0, z: 0, speed: 4 });
});
test("blur clears held keys and only an explicit Resume continues", () => {
    key("keydown", "KeyD"); tick(1); expect(session.advance.mock.calls.at(-1)[1].x).toBe(1);
    window.dispatchEvent(new Event("blur")); expect(session.pause).toHaveBeenCalled();
    window.dispatchEvent(new Event("focus")); expect(session.resume).not.toHaveBeenCalled();
    click("pause"); tick(2); expect(session.advance.mock.calls.at(-1)[1].x).toBe(0); expect(session.resume).toHaveBeenCalled();
});
test("pause, restart and stop clear input and release rendering resources", () => {
    key("keydown", "KeyW"); click("pause"); click("pause"); tick(1); expect(session.advance.mock.calls.at(-1)[1].z).toBe(0);
    click("start"); expect(session.restart).toHaveBeenCalled(); click("stop"); expect(session.stop).toHaveBeenCalled();
    expect(disposeWebGL3D).toHaveBeenCalled();
});
test("GPU failure latches a visible paused error until Restart", () => {
    (emitWebGL3D as jest.Mock).mockReturnValue(false); tick(1); tick(2);
    expect(emitWebGL3D).toHaveBeenCalledTimes(1); expect(session.pause).toHaveBeenCalled();
    expect(document.getElementById("status")!.textContent).toContain("GPU unavailable");
    (emitWebGL3D as jest.Mock).mockReturnValue(true); click("start"); tick(3); expect(emitWebGL3D).toHaveBeenCalledTimes(2);
});
test("failed transitions are not retried on every frame", async () => {
    session.world.transitionTo = "next.vde";
    session.followTransition.mockImplementation(async () => { session.error = new Error("Missing level"); session.status = "paused"; throw session.error; });
    tick(1); await Promise.resolve(); tick(2); tick(3);
    expect(session.followTransition).toHaveBeenCalledTimes(1);
    expect((document.getElementById("retry") as HTMLButtonElement).hidden).toBe(false);
    click("retry"); expect(session.followTransition).toHaveBeenCalledTimes(2);
});
test("pagehide disposes once, cancels frames and removes event listeners", () => {
    window.dispatchEvent(new Event("pagehide")); dispose();
    expect(session.stop).toHaveBeenCalledTimes(1); expect(window.cancelAnimationFrame).toHaveBeenCalled();
    click("start"); expect(session.restart).not.toHaveBeenCalled();
});

test("F is edge-triggered across repeated keydown events", () => {
    session.interact=jest.fn();key("keydown","KeyF");key("keydown","KeyF");expect(session.interact).toHaveBeenCalledTimes(1);
    key("keyup","KeyF");key("keydown","KeyF");expect(session.interact).toHaveBeenCalledTimes(2);
});
test("repeats after a paused interval cannot move or interact until a fresh press", () => {
    session.interact = jest.fn();
    key("keydown", "KeyD");
    key("keydown", "KeyF");
    click("pause");
    click("pause");
    for (const code of ["KeyD", "KeyF"]) {
        window.dispatchEvent(new KeyboardEvent("keydown", { code, repeat: true }));
    }
    tick(1);
    expect(session.advance.mock.calls.at(-1)[1].x).toBe(0);
    expect(session.interact).toHaveBeenCalledTimes(1);
    key("keyup", "KeyF");
    key("keydown", "KeyF");
    expect(session.interact).toHaveBeenCalledTimes(2);
});
test("closing Controls cancels a pending capture and releases movement without changing bindings", () => {
    dispose();
    session.status = "running";
    document.body.insertAdjacentHTML("beforeend", '<button id="input-settings"></button><div id="input-settings-panel" hidden></div>');
    dispose = mountPlayer3D(session);
    key("keydown", "KeyD");
    click("input-settings");
    document.querySelector<HTMLButtonElement>('[aria-label="Add a key for Move left"]')!.click();
    tick(1);
    expect(session.advance.mock.calls.at(-1)[1].x).toBe(0);
    click("input-settings");
    expect(document.body.dataset.inputCapturing).toBeUndefined();
    expect(document.getElementById("input-settings")!.getAttribute("aria-expanded")).toBe("false");
    key("keydown", "KeyW");
    tick(2);
    expect(session.advance.mock.calls.at(-1)[1].z).toBe(-1);
    expect(localStorage.length).toBe(0);
});
test("rebinding a named action replaces that key and blur still clears it", () => {
    dispose();
    session.status = "running";
    document.body.insertAdjacentHTML("beforeend", '<button id="input-settings" type="button" aria-expanded="false"></button><div id="input-settings-panel" hidden></div><p id="input-summary"></p>');
    dispose = mountPlayer3D(session as PlayerSession3D);
    (document.getElementById("input-settings") as HTMLButtonElement).click();
    expect((document.getElementById("input-settings-panel") as HTMLElement).hidden).toBe(false);
    (document.querySelector('[aria-label="Add a key for Move right"]') as HTMLButtonElement).click();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyL", bubbles: true, cancelable: true }));
    (document.querySelector('[aria-label="Remove D from Move right"]') as HTMLButtonElement).click();
    (document.querySelector('[aria-label="Remove Right from Move right"]') as HTMLButtonElement).click();
    key("keydown", "KeyD"); tick(1); expect(session.advance.mock.calls.at(-1)[1].x).toBe(0);
    key("keydown", "KeyL"); tick(2); expect(session.advance.mock.calls.at(-1)[1].x).toBe(1);
    window.dispatchEvent(new Event("blur")); tick(3);
    expect(session.pause).toHaveBeenCalled();
    expect(session.advance.mock.calls.at(-1)[1].x).toBe(0);
    expect(document.getElementById("input-summary")!.textContent).toContain("Move right: L");
});
test("late storage reads cannot restore after Stop, and write failures are visible", async () => {
    dispose();
    document.body.insertAdjacentHTML("beforeend",'<button id="load-progress"></button><button id="save-progress"></button><span id="progress-note"></span>');
    let resolve!: (text:string)=>void;
    const store={read:jest.fn(()=>new Promise<string>(done=>{resolve=done;})),write:jest.fn(async()=>{throw new Error("disk full");})};
    session.restoreProgress=jest.fn();session.saveProgress=jest.fn(()=>"snapshot");session.status="running";
    dispose=mountPlayer3D(session,store);
    click("load-progress");click("stop");resolve("late");await Promise.resolve();await Promise.resolve();
    expect(session.restoreProgress).not.toHaveBeenCalled();
    click("save-progress");await Promise.resolve();await Promise.resolve();
    expect(document.getElementById("progress-note")!.textContent).toContain("disk full");
});
test("embedded cues are played and screen-space text is marked on the overlay", async () => {
    dispose();
    document.body.insertAdjacentHTML("beforeend", '<p id="audio"></p><canvas id="text"></canvas>');
    const scene = document.getElementById("scene")!;
    Object.defineProperty(scene, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(scene, "clientHeight", { configurable: true, value: 300 });
    const doc = createEmptyDocument();
    const label: Node = { id: "label", type: "core.text", parent: null, children: [],
        geometry: { x: 8, y: 8, width: 80, height: 40 },
        style: { fill: "#ffffff", opacity: 1, fontFamily: "\"Owned Face\", sans-serif", fontSize: 32 },
        layout: {}, text: "A" };
    doc.nodes.set(label.id, label); doc.rootNodeUuids = [label.id];
    const cue = { source: "data:audio/wav;base64,AAAA", volume: 0.4 };
    session.takeSounds.mockReturnValue([cue]);
    session.document = doc; session.world = world3DFrom(doc);
    dispose = mountPlayer3D(session as PlayerSession3D);
    (document.getElementById("text") as HTMLCanvasElement).getContext = (() => null) as HTMLCanvasElement["getContext"];
    tick(16);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const results = (RuntimeAudio as unknown as jest.Mock).mock.results;
    const audio = results[results.length - 1]!.value;
    expect(audio.play).toHaveBeenCalledWith(cue);
    expect(document.getElementById("audio")!.dataset.played).toBe("1");
    const overlay = document.getElementById("text")!;
    expect(overlay.dataset.presented).toBe("true");
    expect(overlay.dataset.text).toBe("A");
    expect(overlay.dataset.font).toContain("Owned Face");
});

test.each(["stop", "start"])("%s cancels the remainder of a batch during audio decoding", async button => {
    const results = (RuntimeAudio as unknown as jest.Mock).mock.results;
    const audio = results[results.length - 1]!.value;
    let finish!: (played: boolean) => void;
    audio.play.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    const cue = { source: "data:audio/wav;base64,AAAA", volume: 0.5 };
    session.takeSounds.mockReturnValueOnce([cue, cue]);
    tick(1);
    await Promise.resolve();
    expect(audio.play).toHaveBeenCalledTimes(1);
    click(button);
    finish(false);
    await Promise.resolve();
    expect(audio.play).toHaveBeenCalledTimes(1);
});

test("standard controller drives all three spatial axes, interacts once and waits for neutral after pause", () => {
    const buttons = Array.from({length:16}, () => ({ pressed:false }));
    const axes = [0,0];
    session.interact = jest.fn();
    Object.defineProperty(navigator, "getGamepads", { configurable:true,
        value: () => [{ connected:true, mapping:"standard", axes, buttons }] });
    try {
        tick(1);
        axes[0] = 1;
        axes[1] = -1;
        buttons[5].pressed = buttons[7].pressed = buttons[2].pressed = true;
        tick(2);
        tick(3);
        expect(session.advance.mock.calls.at(-1)[1]).toEqual({ x:1, y:1, z:-1, speed:7 });
        expect(session.interact).toHaveBeenCalledTimes(1);
        click("pause");
        click("pause");
        tick(4);
        expect(session.advance.mock.calls.at(-1)[1]).toEqual({ x:0, y:0, z:0, speed:4 });
        expect(session.interact).toHaveBeenCalledTimes(1);
        axes.fill(0);
        buttons.forEach(button => { button.pressed = false; });
        tick(5);
        buttons[2].pressed = true;
        tick(6);
        expect(session.interact).toHaveBeenCalledTimes(2);
    } finally { Reflect.deleteProperty(navigator, "getGamepads"); }
});
