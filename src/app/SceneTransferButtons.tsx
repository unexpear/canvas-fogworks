/** @module SceneTransferButtons @description Browser file picker and download controls for reusable .vde scenes. */
import React, { useEffect, useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import type { ConflictChoices } from "../core/actions/ConflictReview";
import { MAX_PROJECT_CHARS } from "../core/document/projectSize";
import { ConflictPanel } from "./ConflictPanel";
import type { ExternalSceneControls } from "./ExternalScenes";
import { exportPrefabScene, ImportSceneAction, SceneConflict } from "./SceneTransfer";

interface SceneTransferProps {
    dispatcher: ActionDispatcher;
    prefabId: string | null;
    isProjectCurrent: () => boolean;
    externalScenes?: ExternalSceneControls;
    onImported: (id: string) => void;
    onMessage: (message: string, error?: boolean) => void;
}

const sourceHint = "Keep 3D files at the same relative paths beside the destination project or relink them in Assets.";
const button: React.CSSProperties = {
    whiteSpace: "nowrap", border: "1px solid #363650", borderRadius: 4, padding: "6px 9px",
    color: "#dcdce8", background: "#1c1c33", fontSize: 11
};

export function SceneTransferButtons({ dispatcher, prefabId, isProjectCurrent, externalScenes, onImported, onMessage }: SceneTransferProps) {
    const picker = useRef<HTMLInputElement>(null);
    const selected = useRef(prefabId);
    selected.current = prefabId;
    const [busy, setBusy] = useState(false);
    const [review, setReview] = useState<{ issue: SceneConflict; label: string; choices?: ConflictChoices; key: number }>();
    const serial = useRef(0);
    const checkpoint = dispatcher.getHistoryCheckpoint();
    useEffect(() => setReview(undefined), [prefabId, checkpoint]);
    const active = () => !!picker.current && isProjectCurrent() && selected.current === prefabId;
    const locked = busy || !!review;
    const prefabs = dispatcher.getDocument().prefabs ?? [];
    const source = prefabs.find(p => p.id === prefabId)?.source;
    const status = prefabId && source ? externalScenes?.status(prefabId) : undefined;

    function failed(error: unknown, label: string, choices?: ConflictChoices) {
        if (!active()) return;
        if (error instanceof SceneConflict) {
            setReview({ issue: error, label, choices, key: ++serial.current });
            onMessage(choices ? error.message : "", !!choices);
        } else {
            setReview(undefined);
            onMessage(error instanceof Error ? error.message : "Could not update this scene.", true);
        }
    }

    async function resolve(choices: ConflictChoices) {
        if (!review || busy || !active()) return;
        setBusy(true);
        try {
            const id = await review.issue.resolve(choices);
            if (!active()) return;
            setReview(undefined);
            onImported(id);
            onMessage("Scene conflicts resolved. Undo restores the previous snapshot.");
        } catch (error) { failed(error, review.label, choices); }
        finally { if (picker.current) setBusy(false); }
    }

    async function changeLink(action: "link" | "sync" | "relink" | "unlink" | "keep") {
        if (!externalScenes || busy || !active()) return;
        setBusy(true);
        try {
            if (action === "link" || action === "relink") {
                const id = await externalScenes.link?.(active, action === "relink" ? prefabId! : undefined);
                if (!id || !picker.current || !isProjectCurrent()) return;
                onImported(id);
                onMessage("Scene linked. Source files are read-only.");
            } else if (action === "sync" && prefabId) {
                await externalScenes.sync?.(prefabId, active);
                if (active()) onMessage("Scene synced. Local overrides were preserved.");
            } else if (action === "keep" && prefabId) {
                await externalScenes.keep?.(prefabId, active);
                if (active()) {
                    setReview(undefined);
                    onMessage("Snapshot kept. Auto-sync skips this file revision for the session. Sync now checks it again.");
                }
            } else if (prefabId) {
                externalScenes.unlink(prefabId);
                onMessage("File unlinked. The prefab and its instances remain in your project.");
            }
        } catch (error) {
            failed(error, action === "sync" ? "Apply and sync" : "Apply and link");
        } finally {
            if (picker.current) setBusy(false);
        }
    }

    async function importScene(file: File) {
        setBusy(true);
        try {
            if (!/\.vde$/i.test(file.name)) throw new Error("Choose a .vde scene file.");
            // Bound the read before allocating a string. UTF-8 can use three bytes per UTF-16 unit.
            if (!file.size || file.size > MAX_PROJECT_CHARS * 3) throw new Error("The scene is empty or exceeds the project size limit.");
            const content = await file.text();
            if (!active()) return;
            let relative = false;
            const apply = async (choices: ConflictChoices): Promise<string> => {
                if (!active() || checkpoint !== dispatcher.getHistoryCheckpoint()) {
                    throw new Error("The project changed. Choose the scene again.");
                }
                const action = new ImportSceneAction(dispatcher.getDocument(), content, undefined, choices);
                if (!dispatcher.dispatchAction(action).success) {
                    const message = action.error ?? "Could not import scene.";
                    if (action.conflicts.length) throw new SceneConflict(message, action.conflicts, apply);
                    throw new Error(message);
                }
                relative = action.hasRelativeAssets;
                return action.prefabId;
            };
            const id = await apply({});
            if (!active()) return;
            onImported(id);
            onMessage("Scene added to the prefab library." + (relative ? " " + sourceHint : ""));
        } catch (error) {
            failed(error, "Apply and import");
        } finally {
            if (picker.current) setBusy(false);
        }
    }

    function exportScene() {
        if (!prefabId || !isProjectCurrent()) return;
        try {
            const doc = dispatcher.getDocument();
            const content = exportPrefabScene(doc, prefabId);
            const prefab = doc.prefabs!.find(item => item.id === prefabId)!;
            const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
            try {
                const link = document.createElement("a");
                link.href = url;
                link.download = (prefab.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "Scene") + ".vde";
                link.click();
            } finally {
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
            const usesFiles = prefab.nodes.some(node => node.spatial3d?.renderable || node.spatial3d?.environment);
            onMessage("Scene download requested." + (usesFiles ? " " + sourceHint : ""));
        } catch (error) {
            onMessage(error instanceof Error ? error.message : "Could not export scene.", true);
        }
    }

    return <>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
        <input ref={picker} hidden type="file" accept=".vde" aria-label="Scene file" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void importScene(file);
        }} />
        <button type="button" style={button} disabled={locked} onClick={() => picker.current?.click()}
            title={"Import a single-root .vde into the prefab library. " + sourceHint}>
            Import .vde
        </button>
        <button type="button" style={{ ...button, opacity: prefabId ? 1 : 0.5 }} disabled={!prefabId || busy} onClick={exportScene}
            title={"Download the selected prefab as a .vde scene. " + sourceHint}>Export .vde</button>
        {externalScenes?.available && <button type="button" style={button} disabled={locked || !externalScenes.link}
            onClick={() => void changeLink("link")} title={externalScenes.link ?
                "Sync a single-root scene in this project folder, including edits to its children." :
                "Save your project and stop Play before linking a file."}>Link .vde…</button>}
    </div>
    {externalScenes && prefabs.some(p => p.source) && <div className="cl-row" style={{ flexBasis: "100%" }} aria-busy={busy}>
        {externalScenes.available && <label className="cl-row">
            <input type="checkbox" checked={externalScenes.automatic} disabled={locked}
                onChange={e => externalScenes.setAutomatic(e.target.checked)} />
            Auto-sync scenes
        </label>}
        {source && <>
            <small style={{ flex: "1 1 160px", overflowWrap: "anywhere" }}>
                <strong>{source.path}</strong> · <span role={status?.error ? "alert" : "status"}
                    style={{ color: status?.error ? "#ffb19e" : undefined }}>
                    {!externalScenes.sync ? "Sync requires a saved project in the desktop editor with Play stopped." :
                        status?.message ?? (externalScenes.automatic ? "Checking…" : "Auto-sync paused")}
                </span>
            </small>
            <button type="button" style={button} disabled={locked || !externalScenes.sync}
                title="Refresh properties and child structure in every placement. Conflicts require review."
                onClick={() => void changeLink("sync")}>{status?.conflicts ? "Review conflicts" : "Sync now"}</button>
            {status?.canKeep && externalScenes.keep && <button type="button" style={button} disabled={locked}
                title="Skip this file revision for the current session. Keep the link for future updates."
                onClick={() => void changeLink("keep")}>Keep snapshot</button>}
            <button type="button" style={button} disabled={locked || !externalScenes.link}
                onClick={() => void changeLink("relink")} title="Choose a replacement file with the same root ID. Keep IDs for nodes you want to update in place.">
                Relink…
            </button>
            <button type="button" style={button} disabled={locked} onClick={() => void changeLink("unlink")}
                title="Keep the current prefab and its instances without a file link.">Unlink</button>
        </>}
    </div>}
    {review && <ConflictPanel key={review.key} title="Scene conflicts" rows={review.issue.rows}
        initialChoices={review.choices} applyLabel={review.label} busy={busy} onApply={resolve}
        onCancel={() => { setReview(undefined); onMessage("Review cancelled. Project unchanged."); }} />}
    </>;
}
