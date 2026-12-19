/** @jest-environment jsdom */
/** @module ProjectSwitch.test @description Project switches protect work and discard old gestures in the mounted editor. */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createEmptyDocument } from "../core/document/Document";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { renderScene } from "../renderer/renderScene";
import { App } from "./App";
import { ElectronAPI } from "./ElectronAPI";
import { RecoverySnapshot } from "./ProjectSession";

jest.mock("../renderer/renderScene", () => ({ renderScene: jest.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createEditor() {
    let menu!: (command: string) => void;
    let open!: (payload: { filePath: string; content: string }) => void;
    let saveAs!: (filePath: string) => void;
    const confirmDiscard = jest.fn(() => false);
    const saveFile = jest.fn(async (_path: string, _content: string, _source?: string | null) => true);
    const requestSaveAs = jest.fn(async () => true);
    const writeRecovery = jest.fn(async (_snapshot: RecoverySnapshot | null) => {});
    const api: Partial<ElectronAPI> = {
        onMenuCommand: fn => { menu = fn; return () => {}; },
        onFileOpened: fn => { open = fn; return () => {}; },
        onRequestSave: fn => { saveAs = fn; return () => {}; },
        readRecovery: async () => null, reportProjectOpened: jest.fn(),
        confirmDiscard, saveFile, requestSaveAs, writeRecovery
    };
    window.electronAPI = api as ElectronAPI;
    jest.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const command = (name: string) => act(async () => { menu(name); });
    const click = (title: string) => act(async () => {
        host.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!.click();
    });
    const mouse = (type: "mousedown" | "mousemove" | "mouseup", at: number) => {
        const canvas = jest.mocked(renderScene).mock.calls[0][0];
        const target = type === "mousedown" ? canvas : window;
        target.dispatchEvent(new MouseEvent(type, { clientX: at, clientY: at, buttons: type === "mouseup" ? 0 : 1 }));
    };
    return {
        root, host, command, click, mouse, confirmDiscard, saveFile, requestSaveAs, writeRecovery,
        open: (payload: { filePath: string; content: string }) => open(payload),
        saveAs: (path: string) => saveAs(path)
    };
}

let editor: ReturnType<typeof createEditor>;
beforeEach(async () => {
    jest.mocked(renderScene).mockClear();
    editor = createEditor();
    await act(async () => { editor.root.render(<App />); });
});
afterEach(async () => {
    await act(async () => { editor.root.unmount(); });
    delete window.electronAPI;
    jest.restoreAllMocks();
    editor.host.remove();
});

test("an exercise cannot discard work during Save or silently reuse the previous file", async () => {
    const { host, command, confirmDiscard, saveFile, requestSaveAs, writeRecovery, open, saveAs } = editor;
    const exercise = () => act(async () => {
        Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Bouncing ball")!.click();
    });
    const original = createEmptyDocument();
    original.metadata.project_name = "My project";
    await act(async () => { open({ filePath: "original.vde", content: serializeDocument(original) }); });
    await command("dev.exercises");
    await command("view.timeline");
    await exercise();
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(writeRecovery).not.toHaveBeenCalled();

    let finish!: (ok: boolean) => void;
    saveFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await command("file.save");
    expect(saveFile).toHaveBeenCalledWith("original.vde", expect.any(String), "original.vde");
    const saved = deserializeDocument(saveFile.mock.calls[0][1]);
    expect(saved.metadata.project_name).toBe("My project");
    expect(saved.timeline).toBeDefined();
    await exercise();
    expect(host.textContent).toContain("Wait for the current save to finish.");
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    await act(async () => { finish(true); });

    await command("view.theme");
    confirmDiscard.mockReturnValue(true);
    await exercise();
    expect(confirmDiscard).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[title="Animate workspace"]')?.getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain("Unsaved changes");
    const snapshot = writeRecovery.mock.calls[writeRecovery.mock.calls.length - 1][0]!;
    expect(snapshot.filePath).toBeNull();
    expect(deserializeDocument(snapshot.content).metadata.project_name).toBe("Bouncing ball");
    expect(deserializeDocument(snapshot.savedContent).nodes.size).toBe(0);
    await command("file.save");
    expect(requestSaveAs).toHaveBeenCalledTimes(1);
    expect(saveFile).toHaveBeenCalledTimes(1);
    await act(async () => { saveAs("exercise.vde"); });
    expect(saveFile).toHaveBeenLastCalledWith("exercise.vde", snapshot.content, null);
    expect(writeRecovery).toHaveBeenLastCalledWith(null);
    expect(host.textContent).not.toContain("Unsaved changes");
    await command("file.new");
    expect(confirmDiscard).toHaveBeenCalledTimes(2);
    await command("file.save");
    expect(requestSaveAs).toHaveBeenCalledTimes(2);
});

test.each(["resize", "paint"])("reopening the same project cancels a pending %s gesture", async gesture => {
    const { command, click, mouse, confirmDiscard, saveFile, open, saveAs } = editor;
    await click("Paint workspace");
    await click("Canvas");
    await act(async () => {
        mouse("mousedown", 10);
        mouse("mousemove", 80);
        mouse("mouseup", 80);
        saveAs("sprite.vde");
    });
    const content = saveFile.mock.calls[0][1];
    const before = deserializeDocument(content);
    expect(before.nodes.get(before.rootNodeUuids[0])?.type).toBe("core.raster");
    if (gesture === "paint") await click("Paint");
    const start = gesture === "paint" ? 30 : 80;
    const end = gesture === "paint" ? 60 : 110;
    await act(async () => { mouse("mousedown", start); });
    confirmDiscard.mockReturnValue(true);
    await act(async () => {
        open({ filePath: "sprite.vde", content });
        // Native events can arrive before React has rendered the replacement project.
        mouse("mousemove", end);
        mouse("mouseup", end);
    });
    await command("file.save");
    expect(deserializeDocument(saveFile.mock.calls[1][1])).toEqual(before);

    // A fresh gesture with the same tool still works.
    await command("edit.selectAll");
    await act(async () => {
        mouse("mousedown", start);
        mouse("mousemove", end);
        mouse("mouseup", end);
    });
    await command("file.save");
    expect(deserializeDocument(saveFile.mock.calls[2][1])).not.toEqual(before);
});

test("an image finishing after New cannot insert into the replacement document", async () => {
    const { host, command, click, mouse, saveFile, saveAs } = editor;
    let reader!: FileReader;
    jest.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
        reader = this;
    });
    await click("Choose a shape");
    await act(async () => {
        Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
            .find(button => button.textContent?.endsWith("Image"))!.click();
    });
    const pick = () => act(async () => {
        mouse("mousedown", 20);
        mouse("mousemove", 80);
        mouse("mouseup", 80);
        const input = document.querySelector<HTMLInputElement>('input[accept="image/*"]')!;
        Object.defineProperty(input, "files", { value: [new File(["pixels"], "sprite.png")] });
        input.dispatchEvent(new Event("change"));
    });
    const finish = () => act(async () => {
        Object.defineProperty(reader, "result", { value: "data:image/png;base64,AAAA" });
        reader.dispatchEvent(new Event("load"));
    });
    await pick();
    await command("file.new");
    await finish();
    await act(async () => { saveAs("replacement.vde"); });
    expect(deserializeDocument(saveFile.mock.calls[0][1]).nodes.size).toBe(0);

    await pick();
    await finish();
    await command("file.save");
    expect(deserializeDocument(saveFile.mock.calls[1][1]).nodes.size).toBe(1);
});
