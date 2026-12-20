/** @module SceneTransferButtons @description Browser file picker and download controls for reusable .vde scenes. */
import React, { useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { MAX_PROJECT_CHARS } from "../core/document/projectSize";
import { exportPrefabScene, ImportSceneAction } from "./SceneTransfer";

interface SceneTransferProps {
    dispatcher: ActionDispatcher;
    prefabId: string | null;
    isProjectCurrent: () => boolean;
    onImported: (id: string) => void;
    onMessage: (message: string, error?: boolean) => void;
}

const sourceHint = "Keep 3D files at the same relative paths beside the destination project or relink them in Assets.";
const button: React.CSSProperties = {
    whiteSpace: "nowrap", border: "1px solid #363650", borderRadius: 4, padding: "6px 9px",
    color: "#dcdce8", background: "#1c1c33", fontSize: 11
};

export function SceneTransferButtons({ dispatcher, prefabId, isProjectCurrent, onImported, onMessage }: SceneTransferProps) {
    const picker = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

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

    return <div style={{ display: "flex", gap: 5 }}>
        <input ref={picker} hidden type="file" accept=".vde" aria-label="Scene file" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void importScene(file);
        }} />
        <button type="button" style={button} disabled={busy} onClick={() => picker.current?.click()}
            title={"Import a single-root .vde into the prefab library. " + sourceHint}>
            {busy ? "Reading…" : "Import .vde"}
        </button>
        <button type="button" style={{ ...button, opacity: prefabId ? 1 : 0.5 }} disabled={!prefabId || busy} onClick={exportScene}
            title={"Download the selected prefab as a .vde scene. " + sourceHint}>Export .vde</button>
    </div>;
}
