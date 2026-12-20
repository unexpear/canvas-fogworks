/** @jest-environment jsdom */
/** @module PlayInput.test @description Editor Play owns bound keys across restart, rebind and focus changes. */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import * as editor from "../editor/EditorState";
import { App } from "./App";

jest.mock("../renderer/renderScene", () => ({ renderScene: jest.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("restarting Play and cancelling a rebind clear movement without sending arrow repeats to the editor", async () => {
    const state = editor.createEditorState();
    jest.spyOn(editor, "createEditorState").mockReturnValue(state);
    jest.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const click = (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
    const right = (repeat = false) => window.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowRight", code: "ArrowRight", repeat, cancelable: true
    }));
    try {
        await act(async () => { root.render(<App />); });
        await click('button[title^="Play the prototype"]');
        expect(right()).toBe(false);
        expect(state.input.right).toBe(true);
        await click('button[title^="Restart the level"]');
        expect(right(true)).toBe(false);
        expect(state.input.right).toBe(false);
        right();
        await click('button[aria-controls="editor-input-settings"]');
        await click('button[aria-label="Add a key for Jump"]');
        expect(state.input.right).toBe(false);
        await click('button[aria-controls="editor-input-settings"]');
        expect(document.body.dataset.inputCapturing).toBeUndefined();
        right();
        expect(state.input.right).toBe(true);
        window.dispatchEvent(new Event("blur"));
        expect(state.input.right).toBe(false);
    } finally {
        await act(async () => { root.unmount(); });
        jest.restoreAllMocks();
        host.remove();
    }
});

test("Play merges a controller and the on-screen buttons, then releases both on restart", async () => {
    const state = editor.createEditorState();
    jest.spyOn(editor, "createEditorState").mockReturnValue(state);
    let frame!: FrameRequestCallback;
    jest.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { frame = cb; return 1; });
    const axes = [0, 0];
    Object.defineProperty(navigator, "getGamepads", { configurable:true,
        value: () => [{ connected:true, mapping:"standard", axes, buttons: [] }] });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const click = (selector: string) => act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });
    try {
        await act(async () => { root.render(<App />); });
        await click('[aria-controls="editor-input-settings"]');
        await click('[data-device="Touch"]');
        await click('input[name="touch-mode"][value="on"]');
        await click('[aria-label="Close controls"]');
        expect(host.querySelector(".cf-touch")).toBeNull();
        await click('button[title^="Play the prototype"]');
        axes[0] = 1;
        await act(async () => { frame(16); });
        const jump = host.querySelector<HTMLElement>('[data-touch-control="jump"]')!;
        jump.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
        expect(state.input).toMatchObject({ right:true, jump:true });
        await click('button[title^="Restart the level"]');
        expect(state.input).toMatchObject({ right:false, jump:false });
        expect(jump.getAttribute("aria-pressed")).toBe("false");
    } finally {
        await act(async () => { root.unmount(); });
        jest.restoreAllMocks();
        Reflect.deleteProperty(navigator, "getGamepads");
        localStorage.clear();
        host.remove();
    }
});
