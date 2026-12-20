/** @jest-environment jsdom */
/** @module Play3D.test @description A mounted editor must have a single simulation, HUD and audio source during 3D Play. */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import * as editor from "../editor/EditorState";
import * as gameplay from "../core/runtime/GameplaySession";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { serializeDocument } from "../core/document/Serializer";
import { RuntimeAudio } from "../runtime/RuntimeAudio";
import { App } from "./App";
import type { ElectronAPI } from "./ElectronAPI";

jest.mock("../renderer/renderScene", () => ({ renderScene: jest.fn() }));
jest.mock("../renderer/emitWebGL3D", () => ({ emitWebGL3D: () => true, disposeWebGL3D: jest.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
    let open!: (payload: { filePath: string; content: string }) => void;
    const readLevelFile = jest.fn();
    const api: Partial<ElectronAPI> = {
        onMenuCommand: () => () => {},
        onFileOpened: fn => { open = fn; return () => {}; },
        onRequestSave: () => () => {},
        readRecovery: async () => null, reportProjectOpened: jest.fn(),
        readLevelFile
    };
    window.electronAPI = api as ElectronAPI;
    const state = editor.createEditorState();
    jest.spyOn(editor, "createEditorState").mockReturnValueOnce(state);
    const step2D = jest.spyOn(gameplay, "stepGameplay");
    const sound = jest.spyOn(RuntimeAudio.prototype, "play").mockResolvedValue(true);
    let now = 0;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    let frame!: FrameRequestCallback;
    jest.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { frame = cb; return 1; });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const click = (title: string) => act(async () => { host.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)!.click(); });
    const tick = () => act(async () => { frame(now += 20); });
    const play = async (doc: ReturnType<typeof gameplayFixture>) => {
        await act(async () => { root.render(<App />); });
        await act(async () => { open({filePath:"entry.vde",content:serializeDocument(doc)}); });
        await click("3D workspace");
        await click("Play the prototype");
    };
    return { root, host, click, tick, play, state, sound, step2D, readLevelFile };
}

let view: ReturnType<typeof mount>;
beforeEach(() => { view = mount(); });
afterEach(async () => {
    await act(async () => { view.root.unmount(); });
    delete window.electronAPI;
    jest.restoreAllMocks();
    localStorage.clear();
    view.host.remove();
});

test("3D Play, interact and restart use 3D tallies and emit one Start cue per run", async () => {
    const doc = gameplayFixture();
    doc.nodes.get("player")!.entity!.rules = [
        { event: "start", other: "any", target: "self", action: { kind: "sound", volume: 1, source: "data:audio/wav;base64,AAAA" } }
    ];
    const { play, tick, sound, state, host, click, step2D } = view;
    await play(doc);
    await tick();
    expect(sound).toHaveBeenCalledTimes(1);
    expect(state.world).toBeNull();
    expect(state.worldClock).toBeNull();
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", key: "f", cancelable: true }));
        window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyF", key: "f" }));
    });
    await tick();
    expect(host.querySelector('[data-hud-tally="uses"]')?.textContent).toBe("uses ×1");
    await click("Restart the level");
    await tick();
    expect(host.querySelector("[data-run-hud]")).toBeNull();
    expect(sound).toHaveBeenCalledTimes(2);
    expect(step2D).not.toHaveBeenCalled();
    await click("Design workspace");
    expect(state.playing).toBe(false);
    await click("Play the prototype");
    await tick();
    expect(step2D).toHaveBeenCalled();
});

test("a 3D goal loads one next level and displays its score without starting a 2D simulation", async () => {
    const doc = gameplayFixture();
    const goal = doc.nodes.get("lever")!;
    goal.entity = { goal: true, transitionTo: "next.vde" };
    goal.spatial3d!.collider = { kind:"box", halfExtents: {x:1,y:1,z:1} };
    const next = gameplayFixture();
    next.nodes.get("player")!.entity!.rules = [
        { event:"start",other:"any",target:"self",action:{kind:"score",key:"arrival"} }
    ];
    const { play, tick, state, host, step2D, readLevelFile } = view;
    readLevelFile.mockResolvedValue({filePath:"next.vde",content:serializeDocument(next)});
    await play(doc);
    await tick();
    await tick();
    await tick();
    expect(readLevelFile).toHaveBeenCalledTimes(1);
    expect(readLevelFile).toHaveBeenCalledWith("entry.vde", "next.vde");
    expect(host.querySelector('[data-hud-tally="arrival"]')?.textContent).toBe("arrival ×1");
    expect(state.world).toBeNull();
    expect(step2D).not.toHaveBeenCalled();
});
