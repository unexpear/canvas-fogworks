/**
 * @module ProjectFileWorkflow
 * @description Testable renderer seam for opening a project and adopting a Save/Save-As path.
 */

import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { ProjectDocument } from "../core/document/Document";
import { deserializeDocument } from "../core/document/Serializer";
import { createEditorState, EditorState, frameOnLoad } from "../editor/EditorState";
import { ElectronAPI } from "./ElectronAPI";

export interface OpenProjectPayload { filePath: string; content: string }

export interface ProjectFileTarget {
    dispatcher: ActionDispatcher;
    editorState: EditorState;
    currentFilePath: { current: string | null };
    refresh: () => void;
    saveTo: (filePath: string) => void;
    reportError?: (message: string, error: unknown) => void;
    afterOpen?: (payload: OpenProjectPayload) => void;
    beforeOpen?: () => boolean;
}

export type OpenProjectResult = { ok: true } | { ok: false; error: Error };

/** Install an approved project. Tools hold the editor object by reference across file changes. */
export function installProjectDocument(
    target: Pick<ProjectFileTarget, "dispatcher" | "editorState" | "currentFilePath">,
    opened: ProjectDocument, filePath: string | null
): void {
    target.dispatcher.loadDocument(opened);
    target.currentFilePath.current = filePath;
    const { activeTool, onion } = target.editorState;
    Object.assign(target.editorState, createEditorState(), { activeTool, onion, playingTimeline: false });
    target.editorState.frame = frameOnLoad(opened);
}

/** Apply only after full deserialization, so a malformed file cannot disturb live work. */
export function applyOpenedProject(payload: OpenProjectPayload, target: ProjectFileTarget): OpenProjectResult {
    try {
        const opened = deserializeDocument(payload.content);
        if (target.beforeOpen && !target.beforeOpen()) return { ok: false, error: new Error("Open cancelled.") };
        installProjectDocument(target, opened, payload.filePath);
        target.refresh();
        target.afterOpen?.(payload);
        return { ok: true };
    } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        target.reportError?.(`Failed to open ${payload.filePath}`, error);
        return { ok: false, error };
    }
}

/** Bind project-file events and return one disposer for React effect cleanup. */
export function bindProjectFileWorkflow(api: ElectronAPI, target: ProjectFileTarget): () => void {
    const disposeOpen = api.onFileOpened(payload => {
        const result = applyOpenedProject(payload, target);
        api.reportProjectOpened(payload.filePath, result.ok,
            result.ok ? undefined : result.error.message);
    });
    const disposeSave = api.onRequestSave(filePath => {
        target.saveTo(filePath);
    });
    return () => { disposeOpen(); disposeSave(); };
}
