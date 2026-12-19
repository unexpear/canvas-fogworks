/** @jest-environment jsdom */
/** @module ProjectSwitch.test @description Project switches protect work and discard old gestures in the mounted editor. */
import React, { act } from "react";
import { TextDecoder } from "node:util";
import { createRoot } from "react-dom/client";
import { createEmptyDocument } from "../core/document/Document";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { renderScene } from "../renderer/renderScene";
import { App } from "./App";
import { ElectronAPI } from "./ElectronAPI";
import { RecoverySnapshot } from "./ProjectSession";

if (!globalThis.TextDecoder) Object.assign(globalThis, { TextDecoder });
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

async function drawerButton(text: string) {
    const button = Array.from(editor.host.querySelectorAll("button")).find(b => b.textContent === text);
    if (!button) throw new Error(`Missing drawer button ${text}`);
    await act(async () => { button.click(); });
}

test("a folder image finishing after reopening the same path leaves the reopened document untouched", async () => {
    let complete!: (data: string) => void;
    Object.assign(window.electronAPI!, {
        pickFolder: async () => "art",
        readAssetFolder: async () => [{ name: "star.png", path: "art/star.png", relative: "star.png" }],
        readImageDataUrl: () => new Promise<string>(resolve => { complete = resolve; })
    });
    const project = { filePath: "one.vde", content: serializeDocument(createEmptyDocument()) };
    await act(async () => { editor.open(project); });
    await editor.command("dev.folders");
    await drawerButton("Assets");
    await drawerButton("Choose an asset folder…");
    await drawerButton("star.png");
    await act(async () => { editor.open(project); complete("data:image/png;base64,AAAA"); });
    await editor.command("file.save");
    expect(deserializeDocument(editor.saveFile.mock.calls[0][1]).nodes.size).toBe(0);
});

test("a pending export folder picker cannot write the next project to disk", async () => {
    let complete!: (folder: string) => void;
    const writeIntoFolder = jest.fn(async () => "art/design.svg");
    Object.assign(window.electronAPI!, {
        pickFolder: () => new Promise<string>(resolve => { complete = resolve; }), writeIntoFolder
    });
    await editor.command("dev.folders");
    await drawerButton("Export");
    await drawerButton("Export SVG to a folder…");
    await editor.command("file.new");
    await act(async () => { complete("art"); });
    expect(writeIntoFolder).not.toHaveBeenCalled();
});

test.each(["reopen", "Save As"])("an HDR source resolved after %s cannot add a stale environment", async change => {
    let complete!: (path: string) => void;
    Object.assign(window.electronAPI!, {
        pickFolder: async () => "art",
        readEnvironmentFolder: async () => [{ name: "sky.hdr", path: "art/sky.hdr", bytes: 64, relative: "sky.hdr" }],
        readEnvironmentFile: async () => Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"),
            Buffer.from([128, 64, 32, 129])]).toString("base64"),
        projectEnvironmentSource: () => new Promise<string>(resolve => { complete = resolve; })
    });
    const project = { filePath: "sky.vde", content: serializeDocument(createEmptyDocument()) };
    await act(async () => { editor.open(project); });
    await editor.command("dev.folders");
    await drawerButton("Import");
    await drawerButton("Find Radiance HDR files…");
    await act(async () => {
        const select = editor.host.querySelector<HTMLSelectElement>('[data-environment-3d-list="1"]')!;
        select.value = "art/sky.hdr";
        select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    if (change === "reopen") await act(async () => { editor.open(project); });
    else await act(async () => { editor.saveAs("other/sky.vde"); });
    await act(async () => { complete("art/sky.hdr"); });
    if (change === "Save As") expect(editor.host.textContent).toContain("The project moved during import");
    await editor.command("file.save");
    const [path, content] = editor.saveFile.mock.calls[editor.saveFile.mock.calls.length - 1];
    expect(path).toBe(change === "reopen" ? "sky.vde" : "other/sky.vde");
    expect(deserializeDocument(content).nodes.size).toBe(0);
});

test("Logic is available from an empty project and its editor commands never delete the scene object", async () => {
    const { host, saveAs, saveFile, command } = editor;
    const button = async (selector:string) => act(async () => {
        const control = host.querySelector<HTMLButtonElement>(selector);
        if (!control) throw new Error("Missing control " + selector);
        control.click();
    });
    await button('[aria-label="Open Logic editor"]');
    await drawerButton("Add a square");
    await button('[data-logic-preset="interact"]');
    await button('[data-logic-node="check"] button');
    const trial = () => button('[aria-label="Test event"]');
    await trial();
    expect(host.querySelector("[data-logic-result]")?.textContent).toContain("uses = 1");
    await trial(); await trial();
    expect(host.querySelector("[data-logic-result]")?.textContent).toContain("uses = 3 · Win");
    expect(host.querySelector('[data-logic-node="win"].visited')).not.toBeNull();
    await command("edit.delete");
    expect(host.querySelector('[data-logic-node="check"]')).toBeNull();
    expect(host.querySelector('[data-logic-node="interact"]')).not.toBeNull();
    expect(host.querySelector("[data-logic-result]")).toBeNull();
    await command("edit.undo");
    expect(host.querySelector('[data-logic-node="check"]')).not.toBeNull();
    await button('dialog [aria-label="Save project"]');
    expect(editor.requestSaveAs).toHaveBeenCalledTimes(1);
    await act(async () => { saveAs("logic.vde"); });
    const content = saveFile.mock.calls[0][1];
    const saved = deserializeDocument(content);
    expect(saved.nodes.size).toBe(1);
    expect(saved.nodes.get(saved.rootNodeUuids[0])?.entity?.behavior?.nodes).toHaveLength(5);
    await act(async () => { editor.open({filePath:"logic.vde",content}); });
    expect(host.querySelector("dialog.lg-editor")).toBeNull();
    await button('[aria-label="Open Logic editor"]');
    expect(host.querySelectorAll("[data-logic-node]")).toHaveLength(5);
    await trial();
    expect(host.querySelector("[data-logic-result]")?.textContent).toContain("uses = 1");
    await drawerButton("Done");
    expect(host.querySelector("dialog.lg-editor")).toBeNull();
});

test("the inspector opens Logic on the selection and a rejected cycle keeps the previous graph", async () => {
    const { host, click, mouse } = editor;
    await click("Paint workspace");
    await click("Canvas");
    await act(async () => { mouse("mousedown",10);mouse("mousemove",80);mouse("mouseup",80); });
    await drawerButton("Add logic");
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-logic-preset="interact"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-output="check.onTrue"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-input="count"]')!.click(); });
    expect(host.querySelector('dialog [role="alert"]')?.textContent).toContain("cycles");
    await act(async () => { editor.saveAs("cycle.vde"); });
    const saved = deserializeDocument(editor.saveFile.mock.calls[0][1]);
    expect(saved.nodes.get(saved.rootNodeUuids[0])?.entity?.behavior?.nodes.find(n=>n.id==="check")).toMatchObject({onTrue:"win"});
});
