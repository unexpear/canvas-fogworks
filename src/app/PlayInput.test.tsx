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
