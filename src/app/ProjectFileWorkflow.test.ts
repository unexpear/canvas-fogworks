/**
 * @module ProjectFileWorkflow.test
 * @description Pins project-open atomicity, editor reset, Save-As routing and cleanup.
 */

import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { createEmptyDocument } from "../core/document/Document";
import { serializeDocument } from "../core/document/Serializer";
import { fullMask } from "../core/paint/Selection";
import { createEditorState } from "../editor/EditorState";
import { ElectronAPI } from "./ElectronAPI";
import { applyOpenedProject, bindProjectFileWorkflow, ProjectFileTarget } from "./ProjectFileWorkflow";

function makeTarget(): ProjectFileTarget {
    return {
        dispatcher: new ActionDispatcher(createEmptyDocument()),
        editorState: createEditorState(),
        currentFilePath: { current: null },
        refresh: jest.fn(),
        saveTo: jest.fn(),
        reportError: jest.fn()
    };
}

test("a valid project is adopted and resets file-specific editor state", () => {
    const target = makeTarget();
    target.afterOpen = jest.fn();
    target.editorState.selectedNodeIds = ["stale-selection"];
    target.editorState.frame = 99;
    const opened = createEmptyDocument();
    opened.metadata.project_name = "Opened project";
    opened.timeline = { frames: 6, fps: 24 };
    opened.frame = 4;

    expect(applyOpenedProject({ filePath: "C:\\work\\opened.vde", content: serializeDocument(opened) }, target))
        .toEqual({ ok: true });
    expect(target.dispatcher.getDocument().metadata.project_name).toBe("Opened project");
    expect(target.currentFilePath.current).toBe("C:\\work\\opened.vde");
    expect(target.editorState.selectedNodeIds).toEqual([]);
    expect(target.editorState.frame).toBe(4);
    expect(target.refresh).toHaveBeenCalledTimes(1);
    expect(target.afterOpen).toHaveBeenCalledWith({
        filePath: "C:\\work\\opened.vde", content: serializeDocument(opened)
    });
});

test("a malformed project changes no live document, path or editor state", () => {
    const target = makeTarget();
    target.afterOpen = jest.fn();
    const before = target.dispatcher.getDocument();
    target.currentFilePath.current = "C:\\work\\safe.vde";
    target.editorState.selectedNodeIds = ["keep-me"];
    target.editorState.frame = 3;

    expect(applyOpenedProject({ filePath: "C:\\work\\broken.vde", content: "{" }, target).ok).toBe(false);
    expect(target.dispatcher.getDocument()).toBe(before);
    expect(target.currentFilePath.current).toBe("C:\\work\\safe.vde");
    expect(target.editorState.selectedNodeIds).toEqual(["keep-me"]);
    expect(target.editorState.frame).toBe(3);
    expect(target.refresh).not.toHaveBeenCalled();
    expect(target.reportError).toHaveBeenCalledTimes(1);
    expect(target.afterOpen).not.toHaveBeenCalled();
});

test("project switches clear old node references and playback while preserving tool preferences", () => {
    const target = makeTarget();
    const state = target.editorState;
    state.activeTool = "paint";
    state.onion = 2;
    state.pixelSelection = { nodeId: "sprite", mask: fullMask(2, 2) };
    state.meshPoint = { nodeId: "sprite", index: 1 };
    state.hoveredNodeId = "sprite";
    state.pendingGeometry = new Map([["sprite", { x: 8 }]]);
    state.playingTimeline = true;
    state.playing = true;
    state.controlled = "sprite";
    state.frame = 10;
    state.playReturnViewport = { x: 5, y: 6, zoom: 2 };
    const payload = { filePath: "second.vde", content: serializeDocument(createEmptyDocument()) };

    target.beforeOpen = () => false;
    expect(applyOpenedProject(payload, target).ok).toBe(false);
    expect(state.pixelSelection?.nodeId).toBe("sprite");
    expect(state.playing).toBe(true);
    target.beforeOpen = () => true;
    expect(applyOpenedProject(payload, target).ok).toBe(true);
    expect(target.editorState).toBe(state);
    expect(state).toEqual({ ...createEditorState(), activeTool: "paint", onion: 2, playingTimeline: false });
});

test("an unsaved-change cancellation preserves the current project and does not run afterOpen", () => {
    const target = makeTarget(); target.beforeOpen = () => false; target.afterOpen = jest.fn();
    const before = target.dispatcher.getDocument(); target.currentFilePath.current = "safe.vde";
    expect(applyOpenedProject({ filePath: "new.vde", content: serializeDocument(createEmptyDocument()) }, target).ok).toBe(false);
    expect(target.dispatcher.getDocument()).toBe(before); expect(target.currentFilePath.current).toBe("safe.vde");
    expect(target.afterOpen).not.toHaveBeenCalled();
});

test("binding reports open results, routes Save As, and disposes both subscriptions", () => {
    const target = makeTarget();
    let open: ((payload: { filePath: string; content: string }) => void) | undefined;
    let save: ((filePath: string) => void) | undefined;
    const disposeOpen = jest.fn(), disposeSave = jest.fn();
    const api = {
        onFileOpened: (callback: typeof open) => { open = callback; return disposeOpen; },
        onRequestSave: (callback: typeof save) => { save = callback; return disposeSave; },
        reportProjectOpened: jest.fn()
    } as unknown as ElectronAPI;

    const dispose = bindProjectFileWorkflow(api, target);
    open?.({ filePath: "C:\\work\\ok.vde", content: serializeDocument(createEmptyDocument()) });
    expect(api.reportProjectOpened).toHaveBeenCalledWith("C:\\work\\ok.vde", true, undefined);
    save?.("C:\\work\\save-as.vde");
    expect(target.currentFilePath.current).toBe("C:\\work\\ok.vde");
    expect(target.saveTo).toHaveBeenCalledWith("C:\\work\\save-as.vde");

    dispose();
    expect(disposeOpen).toHaveBeenCalledTimes(1);
    expect(disposeSave).toHaveBeenCalledTimes(1);
});
