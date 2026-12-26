/** @module SceneTransferButtons @description Browser file picker and download controls for reusable .vde scenes. */
import React, { useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { MAX_PROJECT_CHARS } from "../core/document/projectSize";
import type { ExternalSceneControls } from "./ExternalScenes";
import { exportPrefabScene, ImportSceneAction } from "./SceneTransfer";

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
    const prefabs = dispatcher.getDocument().prefabs ?? [];
    const source = prefabs.find(p => p.id === prefabId)?.source;
    const status = prefabId && source ? externalScenes?.status(prefabId) : undefined;

    async function changeLink(action: "link" | "sync" | "relink" | "unlink") {
        const active = () => !!picker.current && isProjectCurrent() && selected.current === prefabId;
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
            } else if (prefabId) {
                externalScenes.unlink(prefabId);
                onMessage("File unlinked. The prefab and its instances remain in your project.");
            }
        } catch (error) {
            if (active()) onMessage(error instanceof Error ? error.message : "Could not update the scene link.", true);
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
            if (!picker.current || !isProjectCurrent()) return;
            const action = new ImportSceneAction(dispatcher.getDocument(), content);
            if (!dispatcher.dispatchAction(action).success) throw new Error(action.error ?? "Could not import scene.");
            onImported(action.prefabId);
            onMessage("Scene added to the prefab library." + (action.hasRelativeAssets ? " " + sourceHint : ""));
        } catch (error) {
            if (picker.current && isProjectCurrent()) onMessage(error instanceof Error ? error.message : "Could not read scene.", true);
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
        <button type="button" style={button} disabled={busy} onClick={() => picker.current?.click()}
            title={"Import a single-root .vde into the prefab library. " + sourceHint}>
            Import .vde
        </button>
        <button type="button" style={{ ...button, opacity: prefabId ? 1 : 0.5 }} disabled={!prefabId || busy} onClick={exportScene}
            title={"Download the selected prefab as a .vde scene. " + sourceHint}>Export .vde</button>
        {externalScenes?.available && <button type="button" style={button} disabled={busy || !externalScenes.link}
            onClick={() => void changeLink("link")} title={externalScenes.link ?
                "Sync a single-root scene in this project folder, including edits to its children." :
                "Save your project and stop Play before linking a file."}>Link .vde…</button>}
    </div>
    {externalScenes && prefabs.some(p => p.source) && <div className="cl-row" style={{ flexBasis: "100%" }} aria-busy={busy}>
        {externalScenes.available && <label className="cl-row">
            <input type="checkbox" checked={externalScenes.automatic} disabled={busy}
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
            <button type="button" style={button} disabled={busy || !externalScenes.sync}
                title="Refresh properties and child structure in every placement. Resolve conflicting overrides before retrying."
                onClick={() => void changeLink("sync")}>Sync now</button>
            <button type="button" style={button} disabled={busy || !externalScenes.link}
                onClick={() => void changeLink("relink")} title="Choose a replacement file with the same root ID. Keep IDs for nodes you want to update in place.">
                Relink…
            </button>
            <button type="button" style={button} disabled={busy} onClick={() => void changeLink("unlink")}
                title="Keep the current prefab and its instances without a file link.">Unlink</button>
        </>}
    </div>}
    </>;
}
